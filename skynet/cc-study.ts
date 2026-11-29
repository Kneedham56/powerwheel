/**
 * Covered-call study: can calls sold on shares you never let go make money on their own?
 *
 * Holds a fixed block of shares (default TSLA, 1,500 shares in today's terms, i.e. 100 shares before the 2020 and 2022
 * splits) and runs one covered-call rule over it, day by day, from the EOD option chains. The shares are never sold
 * and never assigned: a call that is in the money on its expiry day (or deep enough in the money to risk early
 * exercise) is bought back or rolled. The result is the calls' own P&L ("the overlay"): what the calls added to, or
 * took from, simply holding the shares.
 *
 *   npm run skynet -- cc-study [--symbol TSLA] [--shares 1500] [--from 2018-01-02] [--to 2025-12-31]
 *                              [--grid main] [--only <rule id>] [--trades] [--out <name>]
 *
 * Everything is in today's share terms (prices and strikes divided by the split factor), so 15 contracts of 100
 * shares all the way through. Fills: sell at mid − ¼ spread, buy at mid + ¼ spread, $0.03 a contract a leg.
 * Writes data/skynet/cc/<out>.json. Research only: it doesn't touch rules.ts, prep or the race.
 */
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DuckDBInstance } from "@duckdb/node-api";
import { DATA_DIR, PARQUET } from "./feed";

const argv = process.argv.slice(3);
const opt = (k: string, d?: string) => {
  const i = argv.indexOf(`--${k}`);
  return i >= 0 ? argv[i + 1] : d;
};
const flag = (k: string) => argv.includes(`--${k}`);
/** share of the spread given up on each fill: 0.25 = mid − ¼ spread when selling (the Skynet default) */
const FILL = Number(opt("fill", "0.25"));
const P = (...parts: string[]) => join(PARQUET, ...parts).replace(/\\/g, "/");

// ---------- data ----------

type Q = { e: number; k: number; bid: number; ask: number; delta: number; iv: number }; // e = expiry day index into `days`
type Day = {
  d: string;
  spot: number; // today's-share terms
  high: number;
  low: number;
  chain: Q[]; // calls, adjusted, sorted by e then k
  by?: Map<string, Q>;
  wk: string; // the Monday of the week
};

async function load(sym: string, from: string, to: string, maxDte: number) {
  const db = await DuckDBInstance.create(":memory:");
  const c = await db.connect();
  const bars = (
    await c.runAndReadAll(
      `SELECT strftime(r.date,'%Y-%m-%d') d, r.close raw, s.close adj, s.high hi, s.low lo
         FROM read_parquet('${P("stock_bars", `${sym}.parquet`)}') r
         JOIN read_parquet('${P("stock_bars", `${sym}.parquet`)}') s ON s.date = r.date AND s.adjustment = 'split'
        WHERE r.adjustment = 'raw' ORDER BY r.date`,
    )
  ).getRowObjectsJson() as { d: string; raw: number; adj: number; hi: number; lo: number }[];
  // the bars' split series is in today's terms: factor = raw ÷ split-adjusted
  // rounded: the ratio carries float noise, and contracts are matched day to day by their adjusted strike
  const factor = new Map(bars.map((b) => [b.d, Math.round((Number(b.raw) / Number(b.adj)) * 100) / 100]));
  const barOf = new Map(bars.map((b) => [b.d, b]));
  const rows = (
    await c.runAndReadAll(
      `SELECT strftime(date,'%Y-%m-%d') d, strftime(expiration,'%Y-%m-%d') e, strike k, bid, ask, delta, implied_vol iv, underlying_price u
         FROM read_parquet('${P("option_greeks_eod", `${sym}.parquet`)}')
        WHERE "right" = 'CALL' AND date >= DATE '${from}' - INTERVAL 400 DAY AND date <= DATE '${to}'
          AND expiration >= date AND expiration <= date + INTERVAL ${maxDte} DAY
        ORDER BY date, expiration, strike`,
    )
  ).getRows() as unknown as [string, string, number, number, number, number, number, number][];
  const dayIdx = new Map<string, number>();
  const days: Day[] = [];
  const expiries: string[] = [];
  for (const r of rows) {
    const [d] = r;
    if (!dayIdx.has(d)) {
      const f = factor.get(d);
      const b = barOf.get(d);
      const u = Number(r[7]);
      const fac = f ?? 1;
      dayIdx.set(d, days.length);
      days.push({ d, spot: b ? Number(b.raw) / fac : u / fac, high: b ? Number(b.hi) : u / fac, low: b ? Number(b.lo) : u / fac, chain: [], wk: mondayOf(d) });
      if (!f) console.warn(`  no bar for ${d}; using the chain's stock price`);
    }
  }
  // expiry days are mapped to an index on the trading calendar (the expiry itself is a trading day for these weeklies)
  for (const r of rows) {
    const day = days[dayIdx.get(r[0])!];
    const fac = factor.get(r[0]) ?? 1;
    const bid = Number(r[3]) / fac;
    const ask = Number(r[4]) / fac;
    if (!(ask > 0)) continue;
    let ei = dayIdx.get(r[1]);
    if (ei === undefined) {
      // expiry not (yet) a trading day in the data (beyond `to`, or a holiday): keep it as a synthetic index past the end
      let x = expiries.indexOf(r[1]);
      if (x < 0) x = expiries.push(r[1]) - 1;
      ei = 1e6 + x;
    }
    day.chain.push({ e: ei, k: Number(r[2]) / fac, bid, ask, delta: Number(r[5]), iv: Number(r[6]) });
  }
  await c.closeSync?.();
  return { days, expiries, dayIdx };
}

// ---------- indicators (split-adjusted, today's terms, as of each close) ----------

function indicators(days: Day[]) {
  const n = days.length;
  const close = days.map((d) => d.spot);
  const sma = (len: number) =>
    close.map((_, i) => (i + 1 < len ? NaN : close.slice(i + 1 - len, i + 1).reduce((a, b) => a + b, 0) / len));
  const sma20 = sma(20);
  const sma50 = sma(50);
  const sd20 = close.map((_, i) => {
    if (i < 19) return NaN;
    const w = close.slice(i - 19, i + 1);
    const m = sma20[i];
    return Math.sqrt(w.reduce((a, b) => a + (b - m) ** 2, 0) / 20);
  });
  const tr = days.map((d, i) => (i === 0 ? d.high - d.low : Math.max(d.high - d.low, Math.abs(d.high - close[i - 1]), Math.abs(d.low - close[i - 1]))));
  const atr14 = tr.map((_, i) => (i < 14 ? NaN : tr.slice(i - 13, i + 1).reduce((a, b) => a + b, 0) / 14));
  const rsi = new Array(n).fill(NaN);
  let ag = 0, al = 0;
  for (let i = 1; i < n; i++) {
    const ch = close[i] - close[i - 1];
    const g = Math.max(ch, 0), l = Math.max(-ch, 0);
    if (i <= 14) {
      ag += g / 14; al += l / 14;
      if (i === 14) rsi[i] = 100 - 100 / (1 + ag / (al || 1e-9));
    } else {
      ag = (ag * 13 + g) / 14; al = (al * 13 + l) / 14;
      rsi[i] = 100 - 100 / (1 + ag / (al || 1e-9));
    }
  }
  // ~30-day ATM IV and its rank over the past year; front-week ÷ next-week ATM IV (earnings weeks)
  const atmIv = (d: Day, i: number, lo: number, hi: number) => {
    const qs = d.chain.filter((q) => q.e < 1e6 && q.e - i >= lo && q.e - i <= hi && q.iv > 0);
    if (!qs.length) return NaN;
    const best = qs.reduce((a, b) => (Math.abs(b.k - d.spot) < Math.abs(a.k - d.spot) ? b : a));
    return best.iv;
  };
  const iv30 = days.map((d, i) => atmIv(d, i, 15, 30));
  const ivRank = iv30.map((v, i) => {
    const w = iv30.slice(Math.max(0, i - 251), i + 1).filter(Number.isFinite);
    if (!Number.isFinite(v) || w.length < 120) return NaN;
    const lo = Math.min(...w), hi = Math.max(...w);
    return hi > lo ? (v - lo) / (hi - lo) : 0.5;
  });
  const term = days.map((d, i) => {
    const exps = [...new Set(d.chain.filter((q) => q.e > i && q.e < 1e6).map((q) => q.e))].sort((a, b) => a - b);
    if (exps.length < 2) return NaN;
    const near = (e: number) => {
      const qs = d.chain.filter((q) => q.e === e && q.iv > 0);
      if (!qs.length) return NaN;
      return qs.reduce((a, b) => (Math.abs(b.k - d.spot) < Math.abs(a.k - d.spot) ? b : a)).iv;
    };
    return near(exps[0]) / near(exps[1]);
  });
  return { sma20, sma50, sd20, atr14, rsi, ivRank, term };
}

// ---------- rules ----------

export type Rule = {
  id: string;
  /** "weekly": sell on the week's first day for that week's last expiry; a number: target days out. */
  dte: "weekly" | number;
  delta: number;
  /** when to sell a new call */
  gate: "always" | "stretched" | "upweek" | "ivhigh" | "downtrend" | "coin";
  skipEarnings: boolean;
  /** buy back at this share of the credit captured (0.5 = 50% profit); 0 = hold to expiry */
  tp: number;
  /** buy back if the call costs this many times its credit (cut it); 0 = never */
  stop: number;
  /** what to do with a call that would be assigned */
  defend: "buyback" | "roll" | "rollup";
  /** roll / buy back early when delta reaches this (0 = only on the expiry day) */
  early: number;
  maxRollDays: number;
  /** for dte rules: close (or roll) at this many days left */
  closeAt: number;
  /** share of the 15 contracts written */
  cover: number;
  /** placebo gate: seed of the coin flip, and how often it says sell */
  seed: number;
  coinP: number;
};

const DEF: Rule = { id: "", dte: "weekly", delta: 0.15, gate: "always", skipEarnings: false, tp: 0, stop: 0, defend: "roll", early: 0, maxRollDays: 63, closeAt: 0, cover: 1, seed: 1, coinP: 0.5 };

type Trade = { open: string; close: string; e: string; k: number; qty: number; credit: number; debit: number; how: string };

type Out = {
  rule: Rule;
  /** pnl: the calls' P&L, $; yld: the same as a share of the shares' value each day, summed (time-weighted, %/yr);
   *  shares: the shares' own move, $; daysOpen / days: how much of the year a call was on */
  years: Record<string, { pnl: number; yld: number; shares: number; shareRet: number; startValue: number; trades: number; buybacks: number; rolls: number; days: number; daysOpen: number }>;
  total: number;
  worstDD: number; // worst dip of the cumulative overlay (marked to market), $
  maxLiability: number; // largest open call value, $
  missingQuotes: number; // days a held call had no quote (marked at its last value)
  weekly: { d: string; overlay: number; shares: number }[];
  trades?: Trade[];
  openAtEnd: { k: number; e: string; mark: number } | null;
};

// ---------- the simulator ----------

function simulate(data: Awaited<ReturnType<typeof load>>, ind: ReturnType<typeof indicators>, rule: Rule, from: string, to: string, shares: number, keepTrades: boolean): Out {
  const { days, expiries } = data;
  const eDate = (e: number) => (e >= 1e6 ? expiries[e - 1e6] : days[e].d);
  const fee = 0.03;
  const lots = shares / 100;
  const qty = Math.round(lots * rule.cover * 1000) / 1000;
  const sellFill = (q: Q) => q.bid + (0.5 - FILL) * (q.ask - q.bid);
  const buyFill = (q: Q) => q.ask - (0.5 - FILL) * (q.ask - q.bid);
  const find = (day: Day, e: number, k: number) => (day.by ??= new Map(day.chain.map((q) => [`${q.e}|${q.k.toFixed(4)}`, q]))).get(`${e}|${k.toFixed(4)}`);

  let cash = 0;
  type Pos = { e: number; k: number; credit: number; open: string; last: number; chainCredit: number };
  let pos = null as Pos | null;
  const held = () => pos as Pos | null; // read through a function so TS doesn't narrow across the closures
  const years: Out["years"] = {};
  const weekly: Out["weekly"] = [];
  const trades: Trade[] = [];
  let peak = 0, worstDD = 0, maxLiab = 0, missing = 0;
  let rngState = 12345 + rule.seed * 7919;
  const rand = () => ((rngState = (rngState * 1103515245 + 12345) % 2147483648) / 2147483648);

  const i0 = days.findIndex((d) => d.d >= from);
  let i1 = days.length - 1;
  while (i1 > 0 && days[i1].d > to) i1--;
  if (i0 < 0) throw new Error("no days in range");
  const Y = (i: number) => days[i].d.slice(0, 4);
  const yr = (i: number) => (years[Y(i)] ??= { pnl: 0, yld: 0, shares: 0, shareRet: 0, startValue: days[i].spot * shares, trades: 0, buybacks: 0, rolls: 0, days: 0, daysOpen: 0 });
  let prevMtm = 0;

  const weekStart = (i: number) => i === 0 || days[i].wk !== days[i - 1].wk;
  const lastDayOfWeek = (i: number) => {
    let j = i;
    while (j + 1 < days.length && !weekStart(j + 1)) j++;
    return j;
  };

  const markOf = (i: number) => {
    if (!pos) return 0;
    const q = find(days[i], pos.e, pos.k);
    if (q) pos.last = (q.bid + q.ask) / 2;
    else {
      missing++;
      pos.last = Math.max(pos.last, days[i].spot - pos.k); // no quote: carry, at least intrinsic
    }
    return pos.last;
  };

  const close = (i: number, price: number, how: string) => {
    const p = pos!;
    cash -= price * 100 * qty + fee * qty;
    if (keepTrades) trades.push({ open: p.open, close: days[i].d, e: eDate(p.e), k: r2(p.k), qty, credit: r2(p.credit), debit: r2(price), how });
    if (how === "buyback" || how === "stop") yr(i).buybacks++;
    pos = null;
  };
  const open = (i: number, q: Q, chainCredit = 0) => {
    const px = sellFill(q);
    cash += px * 100 * qty - fee * qty;
    pos = { e: q.e, k: q.k, credit: px, open: days[i].d, last: (q.bid + q.ask) / 2, chainCredit: chainCredit + px };
    yr(i).trades++;
  };

  /** The call to sell today for this rule, or null. */
  const choose = (i: number, minK = 0, minE = i + 1, maxE = Infinity): Q | null => {
    const day = days[i];
    let pool = day.chain.filter((q) => q.e >= minE && q.e <= maxE && q.k >= minK && q.bid > 0 && q.k > day.spot);
    if (!pool.length) return null;
    let target: number;
    if (rule.dte === "weekly") {
      target = Math.min(...pool.map((q) => q.e));
    } else {
      const want = i + Math.round((rule.dte as number) * 252 / 365);
      const es = [...new Set(pool.map((q) => q.e))];
      target = es.reduce((a, b) => (Math.abs(b - want) < Math.abs(a - want) ? b : a));
    }
    pool = pool.filter((q) => q.e === target && Number.isFinite(q.delta));
    if (!pool.length) return null;
    return pool.reduce((a, b) => (Math.abs(b.delta - rule.delta) < Math.abs(a.delta - rule.delta) ? b : a));
  };

  const gateOk = (i: number) => {
    if (rule.skipEarnings && ind.term[i] > 1.05) return false;
    switch (rule.gate) {
      case "always": return true;
      case "stretched": return ind.rsi[i] > 70 || days[i].spot > ind.sma20[i] + 2 * ind.sd20[i] || days[i].spot > ind.sma20[i] + 2 * ind.atr14[i];
      case "upweek": {
        // last week closed up: last week's final close above the week before's
        const a = i - 1;
        let b = a;
        while (b > 0 && days[b].wk === days[a].wk) b--;
        return a > 0 && days[a].spot > days[b].spot;
      }
      case "ivhigh": return ind.ivRank[i] >= 0.5;
      case "downtrend": return days[i].spot < ind.sma50[i];
      case "coin": return rand() < rule.coinP;
    }
  };

  /** Defend a call that is in trouble on day i: roll or buy back. */
  const defend = (i: number, why: string) => {
    const p = pos!;
    const day = days[i];
    const q = find(day, p.e, p.k);
    const cost = q ? buyFill(q) : Math.max(day.spot - p.k + 0.02, p.e <= i ? 0 : p.last);
    if (rule.defend === "buyback") {
      close(i, cost, "buyback");
      return;
    }
    const maxE = i + Math.round(rule.maxRollDays * 252 / 365);
    const cands = day.chain.filter((c) => c.e > p.e && c.e <= maxE && c.k >= (rule.defend === "roll" ? p.k : 0) && c.bid > 0 && c.k > day.spot * 0.5);
    let next: Q | null = null;
    if (rule.defend === "roll") {
      // the highest strike that still rolls for a net credit; nearest expiry on ties
      const ok = cands.filter((c) => sellFill(c) >= cost);
      if (ok.length) next = ok.reduce((a, b) => (b.k > a.k || (b.k === a.k && b.e < a.e) ? b : a));
    } else {
      // rollup: the next expiry at the rule's delta, whatever it costs
      const e = Math.min(...cands.map((c) => c.e));
      const pool = cands.filter((c) => c.e === e && c.k > day.spot);
      if (pool.length) next = pool.reduce((a, b) => (Math.abs(b.delta - rule.delta) < Math.abs(a.delta - rule.delta) ? b : a));
    }
    const chain = p.chainCredit - cost;
    close(i, cost, next ? `roll (${why})` : "buyback");
    if (next) {
      open(i, next, chain);
      yr(i).rolls++;
      yr(i).trades--; // a roll isn't a new trade
    }
  };

  let lastShares = days[i0].spot;
  for (let i = i0; i <= i1; i++) {
    const day = days[i];
    yr(i);
    // 1. manage the open call
    const p = held();
    if (p) {
      const q = find(day, p.e, p.k);
      const expiring = p.e <= i;
      const itm = day.spot > p.k;
      const extrinsic = q ? (q.bid + q.ask) / 2 - Math.max(day.spot - p.k, 0) : 1;
      if (expiring) {
        if (itm) defend(i, "expiry");
        else {
          if (keepTrades) trades.push({ open: p.open, close: day.d, e: eDate(p.e), k: r2(p.k), qty, credit: r2(p.credit), debit: 0, how: "expired" });
          pos = null;
        }
      } else if (itm && extrinsic < 0.05) {
        defend(i, "early-exercise risk");
      } else if (rule.early > 0 && q && q.delta >= rule.early) {
        defend(i, `delta ${rule.early}`);
      } else if (rule.stop > 0 && q && buyFill(q) >= rule.stop * p.credit) {
        close(i, buyFill(q), "stop");
      } else if (rule.tp > 0 && q && buyFill(q) <= (1 - rule.tp) * p.credit) {
        close(i, buyFill(q), "take profit");
      } else if (typeof rule.dte === "number" && rule.closeAt > 0 && p.e < 1e6 && p.e - i <= Math.round(rule.closeAt * 252 / 365)) {
        if (itm || (q && q.delta > 0.5)) defend(i, `${rule.closeAt} days left`);
        else close(i, q ? buyFill(q) : Math.max(p.last, day.spot - p.k, 0.01), `${rule.closeAt} days left`);
      }
    }
    // 2. sell a new call, on the week's first trading day only (Kyle's Monday)
    if (!held() && i < i1) {
      if (weekStart(i) && gateOk(i)) {
        const q = rule.dte === "weekly" ? choose(i, 0, i + 1, lastDayOfWeek(i)) : choose(i);
        if (q && sellFill(q) >= 0.05) open(i, q);
      }
    }
    // 3. mark
    const liab = held() ? markOf(i) * 100 * qty : 0;
    maxLiab = Math.max(maxLiab, liab);
    const mtm = cash - liab;
    const y = yr(i);
    y.pnl += mtm - prevMtm;
    y.yld += ((mtm - prevMtm) / (lastShares * shares)) * 100;
    y.shares += (day.spot - lastShares) * shares;
    y.shareRet += Math.log(day.spot / lastShares) * 100;
    y.days++;
    if (held()) y.daysOpen++;
    lastShares = day.spot;
    prevMtm = mtm;
    peak = Math.max(peak, mtm);
    worstDD = Math.min(worstDD, mtm - peak);
    if (i === i1 || weekStart(i + 1)) weekly.push({ d: day.d, overlay: r2(mtm), shares: r2((day.spot - days[i0].spot) * shares) });
  }
  return {
    rule,
    years,
    total: r2(prevMtm),
    worstDD: r2(worstDD),
    maxLiability: r2(maxLiab),
    missingQuotes: missing,
    weekly,
    trades: keepTrades ? trades : undefined,
    openAtEnd: ((x) => (x ? { k: r2(x.k), e: eDate(x.e), mark: r2(x.last) } : null))(held()),
  };
}

const r2 = (n: number) => Math.round(n * 100) / 100;
function mondayOf(d: string) {
  const t = new Date(`${d}T12:00:00Z`);
  t.setUTCDate(t.getUTCDate() - ((t.getUTCDay() + 6) % 7));
  return t.toISOString().slice(0, 10);
}

// ---------- grids ----------

function grid(name: string): Rule[] {
  const rules: Rule[] = [];
  const add = (r: Partial<Rule>) => {
    const full = { ...DEF, ...r };
    full.id = ruleId(full);
    rules.push(full);
  };
  if (name === "main") {
    for (const delta of [0.05, 0.1, 0.15, 0.2, 0.3])
      for (const defend of ["buyback", "roll", "rollup"] as const)
        for (const gate of ["always", "stretched", "upweek", "ivhigh", "downtrend", "coin"] as const)
          for (const tp of [0, 0.5])
            for (const skipEarnings of [false, true]) add({ dte: "weekly", delta, defend, gate, tp, skipEarnings });
    // a few early-defense and stop variants on the plain weekly rule
    for (const delta of [0.05, 0.1, 0.15, 0.2, 0.3]) {
      add({ delta, early: 0.5 });
      add({ delta, early: 0.5, defend: "buyback" });
      add({ delta, stop: 3, defend: "buyback" });
      add({ delta, stop: 2, defend: "buyback" });
    }
    // monthly-ish calls
    for (const dte of [30, 45])
      for (const delta of [0.1, 0.15, 0.2, 0.3])
        for (const tp of [0, 0.5])
          for (const defend of ["buyback", "roll"] as const)
            for (const gate of ["always", "stretched", "ivhigh", "downtrend"] as const) add({ dte, delta, tp, defend, gate, closeAt: 21, maxRollDays: 100 });
  }
  if (name === "placebo") {
    // the coin-flip gate, many seeds, on the weekly families the real gates are judged against
    for (const delta of [0.1, 0.2, 0.3])
      for (const defend of ["roll", "rollup"] as const)
        for (const skipEarnings of [false, true])
          for (const coinP of [0.15, 0.3, 0.5])
            for (let seed = 1; seed <= 40; seed++) add({ delta, defend, gate: "coin", seed, coinP, skipEarnings });
  }
  return rules;
}

export function ruleId(r: Rule) {
  const parts = [r.dte === "weekly" ? "wk" : `${r.dte}d`, `d${r.delta}`, r.defend];
  if (r.gate !== "always") parts.push(r.gate === "coin" ? `coin${r.coinP !== 0.5 ? `p${r.coinP}` : ""}${r.seed !== 1 ? `#${r.seed}` : ""}` : r.gate);
  if (r.skipEarnings) parts.push("no-earn");
  if (r.tp) parts.push(`tp${r.tp * 100}`);
  if (r.stop) parts.push(`stop${r.stop}x`);
  if (r.early) parts.push(`early${r.early}`);
  if (r.closeAt && r.dte !== "weekly") parts.push(`out${r.closeAt}`);
  if (r.cover !== 1) parts.push(`cover${r.cover}`);
  if (r.maxRollDays !== DEF.maxRollDays && r.dte === "weekly") parts.push(`roll${r.maxRollDays}`);
  return parts.join(" ");
}

export function parseRule(id: string): Rule {
  const r: Rule = { ...DEF };
  for (const p of id.split(" ")) {
    if (p === "wk") r.dte = "weekly";
    else if (/^\d+d$/.test(p)) { r.dte = Number(p.slice(0, -1)); r.closeAt = 21; r.maxRollDays = 100; }
    else if (/^d[\d.]+$/.test(p)) r.delta = Number(p.slice(1));
    else if (p === "buyback" || p === "roll" || p === "rollup") r.defend = p;
    else if (["stretched", "upweek", "ivhigh", "downtrend", "coin"].includes(p)) r.gate = p as Rule["gate"];
    else if (/^coin(p[\d.]+)?(#\d+)?$/.test(p)) {
      r.gate = "coin";
      const m = /^coin(?:p([\d.]+))?(?:#(\d+))?$/.exec(p)!;
      if (m[1]) r.coinP = Number(m[1]);
      if (m[2]) r.seed = Number(m[2]);
    }
    else if (p === "no-earn") r.skipEarnings = true;
    else if (p.startsWith("tp")) r.tp = Number(p.slice(2)) / 100;
    else if (p.startsWith("stop")) r.stop = Number(p.slice(4, -1));
    else if (p.startsWith("early")) r.early = Number(p.slice(5));
    else if (p.startsWith("out")) r.closeAt = Number(p.slice(3));
    else if (p.startsWith("cover")) r.cover = Number(p.slice(5));
    else if (p.startsWith("roll") && p !== "rollup") r.maxRollDays = Number(p.slice(4));
  }
  r.id = ruleId(r);
  return r;
}

// ---------- command ----------

export async function ccStudyCmd() {
  const sym = opt("symbol", "TSLA")!;
  const shares = Number(opt("shares", "1500"));
  const from = opt("from", "2018-01-02")!;
  const to = opt("to", "2025-12-31")!;
  const only = argv.flatMap((a, i) => (a === "--only" ? [argv[i + 1]] : []));
  const rules = only.length ? only.map(parseRule) : grid(opt("grid", "main")!);
  const t0 = Date.now();
  const data = await load(sym, from, to, 130);
  const ind = indicators(data.days);
  console.log(`${sym}: ${data.days.length} days loaded in ${((Date.now() - t0) / 1000).toFixed(0)}s; ${rules.length} rules, ${from} to ${to}`);
  const outs = rules.map((r) => simulate(data, ind, r, from, to, shares, flag("trades") || only.length > 0));
  const dir = join(DATA_DIR, "skynet", "cc");
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
  const name = opt("out", `${sym.toLowerCase()}-${from.slice(0, 4)}-${to.slice(0, 4)}`)!;
  writeFileSync(join(dir, `${name}.json`), JSON.stringify({ symbol: sym, shares, from, to, made: new Date().toISOString(), runs: outs }));
  const ys = [...new Set(outs.flatMap((o) => Object.keys(o.years)))].sort();
  const rows = outs
    .map((o) => ({
      id: o.rule.id,
      total: Math.round(o.total),
      ...Object.fromEntries(ys.map((y) => [y, Math.round(o.years[y]?.pnl ?? 0)])),
      upYears: ys.filter((y) => (o.years[y]?.pnl ?? 0) > 0).length,
      worstDD: Math.round(o.worstDD),
      maxLiab: Math.round(o.maxLiability),
      miss: o.missingQuotes,
    }))
    .sort((a, b) => b.total - a.total);
  console.table(rows.slice(0, Number(opt("top", "40"))));
  const shareRow = Object.fromEntries(ys.map((y) => [y, Math.round(outs[0].years[y]?.shares ?? 0)]));
  console.log("shares alone, $ by year:", shareRow);
  console.log(`wrote data/skynet/cc/${name}.json`);
}
