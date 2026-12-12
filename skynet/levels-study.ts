/**
 * Round 12: do chart "confluence" levels have an edge? Three tests over the 676-name live universe + SPY/QQQ/SMH,
 * each against a placebo, on random 80% slices of the names and year by year.
 *
 *   npm run skynet -- levels-study [--perms 10] [--from 2018-01-01] [--to 2026-11-18] [--out levels] [--symbols A,B]
 *
 *  1. Bounce: every Friday, the zones (skynet/levels.ts) as of that close. A zone touched in the next week "holds" if
 *     no close goes more than 1 ATR through it within 10 days; also the stock's return 5 and 20 days after the touch.
 *  2. Strike: Monday's ~0.16-delta put expiring that week, split into strikes just under a support zone (the zone's
 *     bottom within 1 ATR above the strike) vs strikes with no zone within 1 ATR. Compared inside name × IV-quintile
 *     strata (delta is matched by the pick): assignment rate, loss when assigned, net P&L, all as % of the strike.
 *  3. Limit buy: a resting buy order for 20 days at a 50%/61.8% Fib retracement that sits within 1 ATR of the 200-day
 *     or 200-week MA (and, for comparison, at a Fib with no MA near, and at an MA with no Fib near). Fill rate and the
 *     return 5, 20 and 60 days after the fill.
 * Placebo: every real zone (or order level) gets `perms` stand-ins on the same name and day, at a distance from the
 * close (in ATRs, and with the zone's width) taken from another real zone of the same side and score, shuffled. So the
 * placebo has the same count and the same distances; only the location is random.
 *
 * Writes data/skynet/levels/<out>.json. Research only: nothing in production reads it.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DuckDBInstance } from "@duckdb/node-api";
import { DATA_DIR, PARQUET } from "./feed";
import { LevelBook, type Series } from "./levels";

const argv = process.argv.slice(3);
const opt = (k: string, d?: string) => {
  const i = argv.indexOf(`--${k}`);
  return i >= 0 ? argv[i + 1] : d;
};
const P = (...parts: string[]) => join(PARQUET, ...parts).replace(/\\/g, "/");
const C = (...parts: string[]) => join(DATA_DIR, "cache", ...parts).replace(/\\/g, "/");

const Y0 = 2018;
const NY = 9; // 2018..2026
const TRAIN = [2018, 2019, 2020, 2021, 2022, 2023, 2024, 2025];
const TEST = [2026];
const HOLD_DAYS = 10;
const TOUCH_DAYS = 5;
const MAX_D = 8; // zones up to 8 ATRs from the close are kept
const ORDER_DAYS = 20;
const NB = 4; // score buckets 1, 2, 3, 4+

function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function shuffle<T>(a: T[], r: () => number) {
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(r() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

interface Ser {
  sym: number;
  s: Series;
  book: LevelBook;
  idx: Map<string, number>;
}

// ---------------------------------------------------------------------------------------------------------------
// accumulators: flat Float64Arrays indexed by (arm, sym, year, ...) with F fields
// ---------------------------------------------------------------------------------------------------------------
class Acc {
  a: Float64Array;
  constructor(
    readonly dims: number[],
    readonly F: number,
  ) {
    this.a = new Float64Array(dims.reduce((x, y) => x * y, 1) * F);
  }
  at(ix: number[]) {
    let o = 0;
    for (let i = 0; i < ix.length; i++) o = o * this.dims[i] + ix[i];
    return o * this.F;
  }
  add(ix: number[], vals: number[]) {
    const o = this.at(ix);
    for (let f = 0; f < vals.length; f++) this.a[o + f] += vals[f];
  }
  /** Sum the fields over every index where each dimension's predicate passes. */
  sum(pred: ((i: number) => boolean)[]) {
    const out = new Array(this.F).fill(0);
    const rec = (d: number, o: number) => {
      if (d === this.dims.length) {
        for (let f = 0; f < this.F; f++) out[f] += this.a[o * this.F + f];
        return;
      }
      for (let i = 0; i < this.dims[d]; i++) if (pred[d](i)) rec(d + 1, o * this.dims[d] + i);
    };
    rec(0, 0);
    return out;
  }
}

export async function levelsStudyCmd() {
  const PERMS = Number(opt("perms", "10"));
  const FROM = opt("from", "2018-01-01")!;
  const TO = opt("to", "2026-11-18")!;
  const OUT = opt("out", "levels")!;
  const t0 = Date.now();
  const lap = (m: string) => console.log(`[${((Date.now() - t0) / 1000).toFixed(0)}s] ${m}`);

  let syms: string[] = opt("symbols")?.split(",") ?? [...new Set([...(JSON.parse(readFileSync("scripts/bots-universe.json", "utf8")) as string[]), "SPY", "QQQ", "SMH"])];
  syms = syms.filter((s) => existsSync(P("stock_bars", `${s}.parquet`)));
  const NS = syms.length;
  lap(`${NS} symbols`);

  // ------------------------------------------------------------------ bars
  const db = await DuckDBInstance.create(":memory:");
  const con = await db.connect();
  const sers: Ser[] = [];
  for (let si = 0; si < NS; si++) {
    const rows = (
      await con.runAndReadAll(
        `SELECT strftime(s.date,'%Y-%m-%d') d, s.segment g, s.open o, s.high h, s.low l, s.close c, r.close rc
           FROM read_parquet('${P("stock_bars", `${syms[si]}.parquet`)}') s
           JOIN read_parquet('${P("stock_bars", `${syms[si]}.parquet`)}') r ON r.date = s.date AND r.adjustment = 'raw'
          WHERE s.adjustment = 'split' AND s.close > 0 AND s.high >= s.low ORDER BY s.date`,
      )
    ).getRows() as unknown as [string, number, number, number, number, number, number][];
    const bySeg = new Map<number, typeof rows>();
    for (const r of rows) {
      const g = Number(r[1]);
      if (!bySeg.has(g)) bySeg.set(g, []);
      bySeg.get(g)!.push(r);
    }
    for (const rs of bySeg.values()) {
      if (rs.length < 300) continue;
      const s: Series = { date: [], open: [], high: [], low: [], close: [], raw: [] };
      for (const r of rs) {
        s.date.push(r[0]);
        s.open.push(Number(r[2]));
        s.high.push(Number(r[3]));
        s.low.push(Number(r[4]));
        s.close.push(Number(r[5]));
        s.raw.push(Number(r[6]));
      }
      sers.push({ sym: si, s, book: new LevelBook(s), idx: new Map(s.date.map((d, i) => [d, i])) });
    }
  }
  lap(`${sers.length} series loaded`);

  // ------------------------------------------------------------------ zones (real) + limit-buy events (real)
  // zone records, columnar
  const Z = { ser: [] as number[], t: [] as number[], side: [] as number[], d: [] as number[], w: [] as number[], b: [] as number[] };
  const zoneRange = new Map<number, [number, number]>(); // key ser*1e5 + t -> [start, end)
  // limit-buy events
  const E = { ser: [] as number[], t: [] as number[], arm: [] as number[], d: [] as number[] };
  const ARMS = ["confluence", "fibOnly", "maOnly"];
  let checked = false;
  for (let k = 0; k < sers.length; k++) {
    const { s, book } = sers[k];
    const lastEvt = [-1e9, -1e9, -1e9];
    for (let t = 252; t < book.n; t++) {
      if (!book.weekEnd[t]) continue;
      const d = s.date[t];
      if (d < FROM || d > TO) continue;
      const c = s.close[t];
      const atr = book.atr(t);
      if (!(atr > 0) || s.raw[t] < 5) continue;
      const zs = book.zones(t);
      const start = Z.ser.length;
      for (const z of zs) {
        const side = z.hi < c ? 0 : z.lo > c ? 1 : -1;
        if (side < 0) continue;
        const dist = side === 0 ? (c - z.hi) / atr : (z.lo - c) / atr;
        if (dist <= 0.25 || dist > MAX_D) continue;
        Z.ser.push(k);
        Z.t.push(t);
        Z.side.push(side);
        Z.d.push(dist);
        Z.w.push((z.hi - z.lo) / atr);
        Z.b.push(Math.min(z.score, NB) - 1);
      }
      zoneRange.set(k * 1e5 + t, [start, Z.ser.length]);
      if (!checked && syms[sers[k].sym] === "SPY" && d >= "2020-03-20") {
        checked = true;
        console.log(`  sanity SPY ${d} close ${c.toFixed(2)} atr ${atr.toFixed(2)}: ${zs.map((z) => `${z.mid.toFixed(0)}(${z.score})`).join(" ")}`);
      }
      // limit-buy candidates
      const sw = book.fibSwing(t);
      if (sw && sw.up) {
        const r = sw.hi - sw.lo;
        const fibs = [sw.hi - 0.5 * r, sw.hi - 0.618 * r];
        const mas = [book.sma(t, 200), book.weeklySma(t, 200)].filter((x) => x > 0);
        const ok = (L: number) => L <= c - atr && L >= 0.6 * c;
        const cand: number[][] = [[], [], []];
        for (const f of fibs) for (const m of mas) if (Math.abs(f - m) <= atr) cand[0].push(Math.max(f, m));
        for (const f of fibs) if (!mas.some((m) => Math.abs(f - m) <= atr)) cand[1].push(f);
        for (const m of mas) if (!fibs.some((f) => Math.abs(f - m) <= atr)) cand[2].push(m);
        for (let a = 0; a < 3; a++) {
          const L = Math.max(...cand[a].filter(ok));
          if (!Number.isFinite(L) || t - lastEvt[a] < ORDER_DAYS) continue;
          lastEvt[a] = t;
          E.ser.push(k);
          E.t.push(t);
          E.arm.push(a);
          E.d.push((c - L) / atr);
        }
      }
    }
    if (k % 100 === 0) lap(`zones: series ${k}/${sers.length}, ${Z.ser.length} zones, ${E.ser.length} orders`);
  }
  const NZ = Z.ser.length;
  lap(`${NZ} zones, ${E.ser.length} limit orders`);

  // ------------------------------------------------------------------ placebo donors: shuffle within (side, bucket)
  const zDonor: Int32Array[] = [];
  {
    const groups = new Map<number, number[]>();
    for (let i = 0; i < NZ; i++) {
      const g = Z.side[i] * NB + Z.b[i];
      if (!groups.has(g)) groups.set(g, []);
      groups.get(g)!.push(i);
    }
    for (let p = 0; p < PERMS; p++) {
      const r = rng(1200 + p);
      const don = new Int32Array(NZ);
      for (const ids of groups.values()) {
        const sh = shuffle([...ids], r);
        ids.forEach((id, j) => (don[id] = sh[j]));
      }
      zDonor.push(don);
    }
  }
  const eDonor: Int32Array[] = [];
  {
    const groups = new Map<number, number[]>();
    for (let i = 0; i < E.ser.length; i++) {
      if (!groups.has(E.arm[i])) groups.set(E.arm[i], []);
      groups.get(E.arm[i])!.push(i);
    }
    for (let p = 0; p < PERMS; p++) {
      const r = rng(5200 + p);
      const don = new Int32Array(E.ser.length);
      for (const ids of groups.values()) {
        const sh = shuffle([...ids], r);
        ids.forEach((id, j) => (don[id] = sh[j]));
      }
      eDonor.push(don);
    }
  }
  const yearOf = (k: number, t: number) => Number(sers[k].s.date[t].slice(0, 4)) - Y0;
  /** zone bounds (split-adjusted) for record i with distance/width from record `src` */
  const bounds = (i: number, src: number) => {
    const k = Z.ser[i];
    const t = Z.t[i];
    const { s, book } = sers[k];
    const c = s.close[t];
    const atr = book.atr(t);
    if (Z.side[i] === 0) {
      const hi = c - Z.d[src] * atr;
      return { lo: hi - Z.w[src] * atr, hi };
    }
    const lo = c + Z.d[src] * atr;
    return { lo, hi: lo + Z.w[src] * atr };
  };

  const zLo = new Float64Array(NZ);
  const zHi = new Float64Array(NZ);
  for (let i = 0; i < NZ; i++) {
    const b = bounds(i, i);
    zLo[i] = b.lo;
    zHi[i] = b.hi;
  }

  // ------------------------------------------------------------------ test 1: bounce
  // fields: zones, touched, holdN, holds, r5n, r5s, r20n, r20s
  const bounce = new Acc([PERMS + 1, 2, NS, NY, 2, NB], 8); // arm, clean(1 = placebo not overlapping a real zone), sym, year, side, bucket
  const evalTouch = (k: number, t: number, side: number, lo: number, hi: number) => {
    const { s, book } = sers[k];
    const atr = book.atr(t);
    const n = book.n;
    for (let i = t + 1; i <= Math.min(t + TOUCH_DAYS, n - 1); i++) {
      const hit = side === 0 ? s.low[i] <= hi : s.high[i] >= lo;
      if (!hit) continue;
      const entry = side === 0 ? Math.min(s.open[i], hi) : Math.max(s.open[i], lo);
      let holdN = 0;
      let hold = 0;
      if (i + HOLD_DAYS - 1 <= n - 1) {
        holdN = 1;
        hold = 1;
        for (let j = i; j < i + HOLD_DAYS; j++)
          if (side === 0 ? s.close[j] < lo - atr : s.close[j] > hi + atr) {
            hold = 0;
            break;
          }
      }
      const r5 = i + 5 < n ? s.close[i + 5] / entry - 1 : NaN;
      const r20 = i + 20 < n ? s.close[i + 20] / entry - 1 : NaN;
      return [1, 1, holdN, hold, Number.isFinite(r5) ? 1 : 0, Number.isFinite(r5) ? r5 : 0, Number.isFinite(r20) ? 1 : 0, Number.isFinite(r20) ? r20 : 0];
    }
    return [1, 0, 0, 0, 0, 0, 0, 0];
  };
  for (let i = 0; i < NZ; i++) {
    const k = Z.ser[i];
    const t = Z.t[i];
    const y = yearOf(k, t);
    if (y < 0 || y >= NY) continue;
    const sym = sers[k].sym;
    const { lo, hi } = bounds(i, i);
    const v = evalTouch(k, t, Z.side[i], lo, hi);
    bounce.add([0, 0, sym, y, Z.side[i], Z.b[i]], v);
    bounce.add([0, 1, sym, y, Z.side[i], Z.b[i]], v);
    const [rs, re] = zoneRange.get(k * 1e5 + t)!;
    for (let p = 0; p < PERMS; p++) {
      const b = bounds(i, zDonor[p][i]);
      const pv = evalTouch(k, t, Z.side[i], b.lo, b.hi);
      bounce.add([p + 1, 0, sym, y, Z.side[i], Z.b[i]], pv);
      let overlap = false;
      const pad = 0.25 * sers[k].book.atr(t);
      for (let j = rs; j < re && !overlap; j++) if (b.lo <= zHi[j] + pad && b.hi >= zLo[j] - pad) overlap = true;
      if (!overlap) bounce.add([p + 1, 1, sym, y, Z.side[i], Z.b[i]], pv);
    }
  }
  lap("bounce test done");

  // ------------------------------------------------------------------ test 2: strike
  // groups: 0 none near, 1 under a score-1 zone, 2 under score 2, 3 under score 3+
  // fields: n, assigned, lossSum (assigned only), pnlSum, premSum, deltaSum, ivSum
  const NQ = 5;
  const strike = new Acc([PERMS + 1, NS, NQ, NY, 4], 7);
  let puts = 0;
  const serOf = new Map<number, number[]>();
  sers.forEach((x, k) => {
    if (!serOf.has(x.sym)) serOf.set(x.sym, []);
    serOf.get(x.sym)!.push(k);
  });
  for (let si = 0; si < NS; si++) {
    const f = C("chains", `${syms[si]}.parquet`);
    if (!existsSync(f) || !serOf.has(si)) continue;
    const rows = (
      await con.runAndReadAll(
        `SELECT strftime(d,'%Y-%m-%d') d, strftime(e,'%Y-%m-%d') e, strike, bid, ask, delta, iv FROM read_parquet('${f}')
          WHERE "right" = 'PUT' AND date_trunc('week', e) = date_trunc('week', d) AND delta BETWEEN -0.21 AND -0.11
            AND bid > 0 AND ask > bid AND iv > 0 AND d >= DATE '${FROM}' AND d <= DATE '${TO}'`,
      )
    ).getRows() as unknown as [string, string, number, number, number, number, number][];
    // per day: the latest expiry in the week, then the put nearest −0.16
    const best = new Map<string, { e: string; k: number; bid: number; ask: number; delta: number; iv: number }>();
    const lastE = new Map<string, string>();
    for (const r of rows) if (!lastE.has(r[0]) || r[1] > lastE.get(r[0])!) lastE.set(r[0], r[1]);
    for (const r of rows) {
      if (r[1] !== lastE.get(r[0])) continue;
      const q = { e: r[1], k: Number(r[2]), bid: Number(r[3]), ask: Number(r[4]), delta: Number(r[5]), iv: Number(r[6]) };
      const b = best.get(r[0]);
      if (!b || Math.abs(q.delta + 0.16) < Math.abs(b.delta + 0.16)) best.set(r[0], q);
    }
    type Rec = { k: number; t: number; en: number; ex: number; K: number; prem: number; delta: number; iv: number };
    const recs: Rec[] = [];
    for (const [d, q] of best) {
      for (const k of serOf.get(si)!) {
        const { s, idx, book } = sers[k];
        const en = idx.get(d);
        if (en === undefined || en < 1) continue;
        const t = en - 1;
        if (!book.weekEnd[t] || !zoneRange.has(k * 1e5 + t)) continue; // entry = first bar of the week
        let ex = idx.get(q.e);
        if (ex === undefined) {
          ex = en;
          while (ex + 1 < book.n && s.date[ex + 1] <= q.e) ex++;
        }
        if (ex < en || s.date[ex] > q.e || q.e > s.date[book.n - 1]) continue;
        const kEn = s.raw[en] / s.close[en];
        recs.push({ k, t, en, ex, K: q.k / kEn, prem: (q.bid + (q.ask - q.bid) / 4) / kEn, delta: q.delta, iv: q.iv });
      }
    }
    if (!recs.length) continue;
    const ivs = recs.map((r) => r.iv).sort((a, b) => a - b);
    const qOf = (iv: number) => {
      let j = 0;
      while (j < NQ - 1 && iv > ivs[Math.floor(((j + 1) * ivs.length) / NQ) - 1]) j++;
      return j;
    };
    for (const r of recs) {
      const y = yearOf(r.k, r.t);
      if (y < 0 || y >= NY) continue;
      const { s, book } = sers[r.k];
      const atr = book.atr(r.t);
      const S = s.close[r.ex];
      const lossPs = Math.max(0, r.K - S);
      const vals = [1, S < r.K ? 1 : 0, S < r.K ? lossPs / r.K : 0, (r.prem - lossPs) / r.K, r.prem / r.K, r.delta, r.iv];
      const q = qOf(r.iv);
      const [rs, re] = zoneRange.get(r.k * 1e5 + r.t)!;
      for (let p = 0; p <= PERMS; p++) {
        let under = 0;
        let near = false;
        for (let j = rs; j < re; j++) {
          const z = p === 0 ? { lo: zLo[j], hi: zHi[j] } : bounds(j, zDonor[p - 1][j]);
          const sc = Z.b[j] + 1;
          if (Z.side[j] === 0 && z.lo >= r.K && z.lo - r.K <= atr) under = Math.max(under, sc);
          const gap = r.K < z.lo ? z.lo - r.K : r.K > z.hi ? r.K - z.hi : 0;
          if (gap <= atr) near = true;
        }
        const g = under ? Math.min(under, 3) : near ? -1 : 0;
        if (g >= 0) strike.add([p, si, q, y, g], vals);
      }
      puts++;
    }
  }
  lap(`strike test done: ${puts} puts`);

  // ------------------------------------------------------------------ test 3: limit buy
  // fields: orders, fills, r5n, r5s, r20n, r20s, r60n, r60s, holdN, holds
  const limit = new Acc([PERMS + 1, NS, NY, 3], 10);
  const evalOrder = (k: number, t: number, L: number) => {
    const { s, book } = sers[k];
    const atr = book.atr(t);
    const n = book.n;
    for (let i = t + 1; i <= Math.min(t + ORDER_DAYS, n - 1); i++) {
      if (s.low[i] > L) continue;
      const fill = Math.min(s.open[i], L);
      const r = (h: number) => (i + h < n ? s.close[i + h] / fill - 1 : NaN);
      const out = [1, 1];
      for (const h of [5, 20, 60]) {
        const x = r(h);
        out.push(Number.isFinite(x) ? 1 : 0, Number.isFinite(x) ? x : 0);
      }
      if (i + HOLD_DAYS - 1 <= n - 1) {
        let hold = 1;
        for (let j = i; j < i + HOLD_DAYS; j++) if (s.close[j] < L - atr) hold = 0;
        out.push(1, hold);
      } else out.push(0, 0);
      return out;
    }
    return [1, 0, 0, 0, 0, 0, 0, 0, 0, 0];
  };
  for (let i = 0; i < E.ser.length; i++) {
    const k = E.ser[i];
    const t = E.t[i];
    const y = yearOf(k, t);
    if (y < 0 || y >= NY) continue;
    const { s, book } = sers[k];
    const atr = book.atr(t);
    const sym = sers[k].sym;
    limit.add([0, sym, y, E.arm[i]], evalOrder(k, t, s.close[t] - E.d[i] * atr));
    for (let p = 0; p < PERMS; p++) limit.add([p + 1, sym, y, E.arm[i]], evalOrder(k, t, s.close[t] - E.d[eDonor[p][i]] * atr));
  }
  lap("limit-buy test done");

  // ------------------------------------------------------------------ summaries
  const slices: Set<number>[] = [];
  for (let j = 0; j < 10; j++) slices.push(new Set(shuffle([...Array(NS).keys()], rng(12000 + j)).slice(0, Math.round(NS * 0.8))));
  const all = () => true;
  const yrs = (ys: number[]) => (y: number) => ys.includes(y + Y0);
  const inSet = (s?: Set<number>) => (s ? (i: number) => s.has(i) : all);
  const pct = (x: number) => Math.round(x * 10000) / 100;
  const mean = (a: number[]) => a.reduce((x, y) => x + y, 0) / a.length;
  const qtl = (a: number[], q: number) => {
    const b = [...a].sort((x, y) => x - y);
    return b[Math.min(b.length - 1, Math.max(0, Math.round(q * (b.length - 1))))];
  };

  // bounce
  const bStats = (v: number[]) => ({ zones: v[0], touched: v[1], touchRate: v[1] / v[0], hold: v[3] / v[2], r5: v[5] / v[4], r20: v[7] / v[6] });
  const bounceCell = (side: number, buckets: number[], years: number[], symSet?: Set<number>, clean = 0) => {
    const get = (arm: number) =>
      bStats(bounce.sum([(a) => a === arm, (c) => c === clean, inSet(symSet), yrs(years), (s) => s === side, (b) => buckets.includes(b)]));
    const real = get(0);
    const pl = Array.from({ length: PERMS }, (_, p) => get(p + 1));
    const m = (k: keyof ReturnType<typeof bStats>) => mean(pl.map((x) => x[k]));
    return {
      n: real.touched,
      touchRate: pct(real.touchRate),
      touchRatePlacebo: pct(m("touchRate")),
      hold: pct(real.hold),
      holdPlacebo: pct(m("hold")),
      holdDiff: pct(real.hold - m("hold")),
      holdPlaceboRange: [pct(qtl(pl.map((x) => x.hold), 0)), pct(qtl(pl.map((x) => x.hold), 1))],
      r5: pct(real.r5),
      r5Placebo: pct(m("r5")),
      r20: pct(real.r20),
      r20Placebo: pct(m("r20")),
      r20Diff: pct(real.r20 - m("r20")),
    };
  };
  const BK = [[0], [1], [2], [3], [0, 1, 2, 3], [1, 2, 3], [2, 3]];
  const BKN = ["1", "2", "3", "4+", "all", "2+", "3+"];
  const bounceOut: Record<string, unknown> = {};
  for (const [side, sn] of [
    [0, "support"],
    [1, "resistance"],
  ] as const) {
    const o: Record<string, unknown> = {};
    for (const [per, ys] of [
      ["train", TRAIN],
      ["test2026", TEST],
    ] as const) {
      o[per] = Object.fromEntries(BK.map((b, j) => [BKN[j], bounceCell(side, b, ys)]));
      o[`${per}Clean`] = Object.fromEntries(BK.map((b, j) => [BKN[j], bounceCell(side, b, ys, undefined, 1)]));
    }
    o.years = Object.fromEntries([...TRAIN, ...TEST].map((y) => [y, { all: bounceCell(side, [0, 1, 2, 3], [y]), "3+": bounceCell(side, [2, 3], [y]) }]));
    o.slices = slices.map((sl) => ({ all: bounceCell(side, [0, 1, 2, 3], TRAIN, sl), "3+": bounceCell(side, [2, 3], TRAIN, sl) }));
    bounceOut[sn] = o;
  }

  // strike: matched (name × IV quintile) differences vs "none near"
  const getS = (arm: number, si: number, q: number, years: number[], groups: number[]) => {
    const out = new Array(7).fill(0);
    for (const yy of years)
      for (const g of groups) {
        const o = strike.at([arm, si, q, yy - Y0, g]);
        for (let f = 0; f < 7; f++) out[f] += strike.a[o + f];
      }
    return out;
  };
  const strikeCell = (groups: number[], years: number[], arm: number, symSet?: Set<number>) => {
    let w = 0;
    let wA = 0;
    const acc = { assign: 0, loss: 0, pnl: 0, prem: 0, delta: 0, iv: 0 };
    const accL = { loss: 0 };
    const tot = { nA: 0, nB: 0 };
    const rawA = new Array(7).fill(0);
    const rawB = new Array(7).fill(0);
    for (let si = 0; si < NS; si++) {
      if (symSet && !symSet.has(si)) continue;
      for (let q = 0; q < NQ; q++) {
        const A = getS(arm, si, q, years, groups);
        const B = getS(arm, si, q, years, [0]);
        for (let f = 0; f < 7; f++) {
          rawA[f] += A[f];
          rawB[f] += B[f];
        }
        if (!A[0] || !B[0]) continue;
        tot.nA += A[0];
        tot.nB += B[0];
        const ww = (A[0] * B[0]) / (A[0] + B[0]);
        w += ww;
        acc.assign += ww * (A[1] / A[0] - B[1] / B[0]);
        acc.pnl += ww * (A[3] / A[0] - B[3] / B[0]);
        acc.prem += ww * (A[4] / A[0] - B[4] / B[0]);
        acc.delta += ww * (A[5] / A[0] - B[5] / B[0]);
        acc.iv += ww * (A[6] / A[0] - B[6] / B[0]);
        if (A[1] && B[1]) {
          const wl = (A[1] * B[1]) / (A[1] + B[1]);
          wA += wl;
          accL.loss += wl * (A[2] / A[1] - B[2] / B[1]);
        }
      }
    }
    return {
      nUnder: tot.nA,
      nNone: tot.nB,
      assignDiff: acc.assign / w,
      lossWhenAssignedDiff: accL.loss / wA,
      pnlDiff: acc.pnl / w,
      premDiff: acc.prem / w,
      deltaDiff: acc.delta / w,
      ivDiff: acc.iv / w,
      under: { n: rawA[0], assign: rawA[1] / rawA[0], lossWhenAssigned: rawA[2] / rawA[1], pnl: rawA[3] / rawA[0], prem: rawA[4] / rawA[0] },
      none: { n: rawB[0], assign: rawB[1] / rawB[0], lossWhenAssigned: rawB[2] / rawB[1], pnl: rawB[3] / rawB[0], prem: rawB[4] / rawB[0] },
    };
  };
  const strikeCmp = (groups: number[], years: number[], symSet?: Set<number>) => {
    const real = strikeCell(groups, years, 0, symSet);
    const pl = Array.from({ length: PERMS }, (_, p) => strikeCell(groups, years, p + 1, symSet));
    const f = (k: "assignDiff" | "lossWhenAssignedDiff" | "pnlDiff" | "premDiff") => ({
      real: pct(real[k]),
      placebo: pct(mean(pl.map((x) => x[k]))),
      placeboRange: [pct(qtl(pl.map((x) => x[k]), 0)), pct(qtl(pl.map((x) => x[k]), 1))],
    });
    return {
      nUnder: real.nUnder,
      nNone: real.nNone,
      assign: f("assignDiff"),
      lossWhenAssigned: f("lossWhenAssignedDiff"),
      pnl: f("pnlDiff"),
      prem: f("premDiff"),
      deltaDiff: Math.round(real.deltaDiff * 1e4) / 1e4,
      ivDiff: pct(real.ivDiff),
      rawUnder: { ...real.under, assign: pct(real.under.assign), lossWhenAssigned: pct(real.under.lossWhenAssigned), pnl: pct(real.under.pnl), prem: pct(real.under.prem) },
      rawNone: { ...real.none, assign: pct(real.none.assign), lossWhenAssigned: pct(real.none.lossWhenAssigned), pnl: pct(real.none.pnl), prem: pct(real.none.prem) },
    };
  };
  const SG = { any: [1, 2, 3], score1: [1], score2: [2], "score3+": [3], "score2+": [2, 3] };
  const strikeOut = {
    train: Object.fromEntries(Object.entries(SG).map(([k, g]) => [k, strikeCmp(g, TRAIN)])),
    test2026: Object.fromEntries(Object.entries(SG).map(([k, g]) => [k, strikeCmp(g, TEST)])),
    years: Object.fromEntries([...TRAIN, ...TEST].map((y) => [y, { any: strikeCmp([1, 2, 3], [y]), "score2+": strikeCmp([2, 3], [y]) }])),
    slices: slices.map((sl) => ({ any: strikeCmp([1, 2, 3], TRAIN, sl), "score2+": strikeCmp([2, 3], TRAIN, sl) })),
  };
  lap("strike summary done");

  // limit buy
  const lStats = (v: number[]) => ({ orders: v[0], fills: v[1], fillRate: v[1] / v[0], r5: v[3] / v[2], r20: v[5] / v[4], r60: v[7] / v[6], hold: v[9] / v[8] });
  const limitCell = (arm: number, years: number[], symSet?: Set<number>) => {
    const get = (a: number) => lStats(limit.sum([(x) => x === a, inSet(symSet), yrs(years), (x) => x === arm]));
    const real = get(0);
    const pl = Array.from({ length: PERMS }, (_, p) => get(p + 1));
    const m = (k: keyof ReturnType<typeof lStats>) => mean(pl.map((x) => x[k]));
    return {
      orders: real.orders,
      fills: real.fills,
      fillRate: pct(real.fillRate),
      fillRatePlacebo: pct(m("fillRate")),
      hold: pct(real.hold),
      holdPlacebo: pct(m("hold")),
      r5: pct(real.r5),
      r5Placebo: pct(m("r5")),
      r20: pct(real.r20),
      r20Placebo: pct(m("r20")),
      r60: pct(real.r60),
      r60Placebo: pct(m("r60")),
      r60Diff: pct(real.r60 - m("r60")),
      r60PlaceboRange: [pct(qtl(pl.map((x) => x.r60), 0)), pct(qtl(pl.map((x) => x.r60), 1))],
    };
  };
  const limitOut = Object.fromEntries(
    ARMS.map((a, ai) => [
      a,
      {
        train: limitCell(ai, TRAIN),
        test2026: limitCell(ai, TEST),
        years: Object.fromEntries([...TRAIN, ...TEST].map((y) => [y, limitCell(ai, [y])])),
        slices: slices.map((sl) => limitCell(ai, TRAIN, sl)),
      },
    ]),
  );

  const out = {
    built: new Date().toISOString(),
    args: { PERMS, FROM, TO, symbols: NS, series: sers.length, zones: NZ, orders: E.ser.length, puts, HOLD_DAYS, TOUCH_DAYS, ORDER_DAYS },
    bounce: bounceOut,
    strike: strikeOut,
    limit: limitOut,
  };
  const dir = join(DATA_DIR, "skynet", "levels");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${OUT}.json`), JSON.stringify(out, null, 1));
  lap(`wrote data/skynet/levels/${OUT}.json`);

  // console digest
  const sb = bounceOut.support as Record<string, Record<string, ReturnType<typeof bounceCell>>>;
  console.log("\nBOUNCE (support, train 2018–25): score | touches | hold real vs placebo | 20d return real vs placebo");
  for (const b of BKN) {
    const x = sb.train[b];
    console.log(`  ${b.padEnd(4)} ${String(x.n).padStart(8)}  hold ${x.hold} vs ${x.holdPlacebo} (${x.holdDiff >= 0 ? "+" : ""}${x.holdDiff})  r20 ${x.r20} vs ${x.r20Placebo}`);
  }
  console.log("\nSTRIKE (train): under-zone minus none-near, matched by name × IV quintile; real vs placebo");
  for (const [k, x] of Object.entries(strikeOut.train))
    console.log(`  ${k.padEnd(8)} n ${x.nUnder}/${x.nNone}  assign ${x.assign.real} vs ${x.assign.placebo}  loss|asg ${x.lossWhenAssigned.real} vs ${x.lossWhenAssigned.placebo}  pnl ${x.pnl.real} vs ${x.pnl.placebo}`);
  console.log("\nLIMIT BUY (train): orders | fill rate | 60d return real vs placebo");
  for (const [a, x] of Object.entries(limitOut))
    console.log(`  ${a.padEnd(11)} ${x.train.orders}  fill ${x.train.fillRate} vs ${x.train.fillRatePlacebo}  r20 ${x.train.r20} vs ${x.train.r20Placebo}  r60 ${x.train.r60} vs ${x.train.r60Placebo}`);
}
