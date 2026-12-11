/**
 * Kyle's picks: a second weekly put list in the Sunday prep, built for how Kyle wins (names that move, sold far out
 * for real premium), beside the prep's top picks and never instead of them.
 *
 * The question it answers, per name: which strike still pays Kyle's target return on collateral (premium ÷ strike,
 * per week), and how far out is that strike in expected moves? The further out a name can be sold while still
 * paying 0.8%, the better. A name that can only pay near the money (low-IV defensives) drops off by itself.
 *
 * Thresholds live here with their own version tag; they are not the live rules (docs/RULES.md, src/lib/rules.ts),
 * which this file only borrows indicator math from. The rules in words: data/kyle-style/RULES-KYLE.md (local) and
 * docs/PREP.md ("Kyle's picks").
 *
 * Pure (no database, no network, no Next.js). Public by design: market and watchlist data only.
 */
import {
  FUNDS,
  daysTo,
  dayLabel,
  earningsBefore,
  expectedMove,
  inNeverSellZone,
  midOf,
  realMarket,
  techAt,
  weeklyPremium,
  type Bar,
  type OptionQuote,
  type Tech,
} from "./rules";

export const KYLE_VERSION = "KYLE-2026.12.11.2";

export const KYLE = {
  /** weekly return on collateral (premium ÷ strike) by tier */
  roc: { top: 0.01, base: 0.008, safe: 0.006 },
  /** the most delta a strike may carry: 0.20 normally, 0.25 on a top-tier setup or as a stretch, 0.30 on a boring name */
  maxDelta: { base: 0.2, top: 0.25, stretch: 0.25, boring: 0.3 },
  /** boring: a quality name whose 30-day IV is at most this; it may sell its 0.6% strike up to delta 0.30 */
  boringMaxIv: 0.3,
  /** names: CORE watchlist (any size), or $20B+ stocks; "quality" = CORE or $100B+ */
  coreList: "CORE",
  minMarketCap: 20e9,
  qualityMarketCap: 100e9,
  /** top-tier setup: a quality name 25%+ off its 20-day high, or chips (SMH) under their 50-day */
  flushOffHigh20: 0.25,
  smhMa: 50,
  /** danger zone under the floor (lowest low of 20 sessions): strikes within this many ATRs under it are skipped */
  atrBelowFloor: 1,
  top: { count: 5, maxPerTheme: 2 },
  /** the whole ranked list, top 5 included */
  listMax: 30,
  /** which names get extra option quotes on Sunday, and over what strike window */
  // (flat-IV estimates: real put skew pays more out of the money, so the window reaches 2+ expected moves down)
  plan: { limit: 45, maxEarnings: 6, maxBoring: 8, maxEstDelta: 0.35, highRoc: 0.0125, lowRoc: 0.003, moves: 2, earningsMoves: 3 },
} as const;

export const KYLE_CAVEAT =
  "In Skynet's 2018 to 2025 backtests a fixed 1%-a-week target lost to the distance-based strike on all 11 stock lists: higher-paying names carry more risk, not more edge. That's why this list ranks by cushion in expected moves, caps delta and keeps to CORE and $20B+ names instead of chasing premium.";

// ---------------------------------------------------------------------------
// inputs and shapes
// ---------------------------------------------------------------------------

export interface KyleMeta {
  name?: string;
  sector?: string;
  marketCap?: number | null;
  iv?: number | null;
  ivRank?: number | null;
  earnings?: string | null;
}

export interface KyleInputs {
  runDate: string;
  expiry: string;
  bars: Record<string, Bar[]>;
  meta: Record<string, KyleMeta>;
  watchlist: { symbol: string; list?: string }[];
  scanSymbols: string[];
  earnings: { symbol: string; date: string; timing: string | null; reported: boolean }[];
  quotes: Record<string, OptionQuote[]>;
  /** the live top picks, so the report can say why each one is or isn't on this list */
  livePicks?: string[];
  /** each name's trend and group read from the watchlist table, shown beside the strike */
  trends?: Record<string, { stage: string; group_quadrant: string | null }>;
}

/** top 1%+, base 0.8% (delta ≤ 0.20), stretch 0.8% at delta 0.20–0.25, safe 0.6%, boring 0.6% on a low-IV big name at delta ≤ 0.30 */
export type KyleTier = "top" | "base" | "stretch" | "safe" | "boring";

export interface KyleLevel {
  target: number; // the weekly return the strike had to pay
  strike: number;
  expiry: string;
  mid: number;
  roc: number; // what it pays a week (mid ÷ strike, per week)
  otm: number; // how far under the price (0.08 = 8% out of the money)
  delta: number | null; // as a positive number
  cushion_em: number | null; // distance to the strike in expected moves
  cushion_atr: number | null; // ... and in average daily ranges
  open_interest: number | null;
}

export interface KyleRow {
  rank: number | null; // 1-5 the top picks, 6+ the rest of the ranked list (null in reports before KYLE-2026.12.11.2)
  symbol: string;
  name: string;
  theme: string;
  source: "Watchlist" | "Scan";
  list: string;
  quality: boolean;
  /** a quality name with a 30-day IV of 30% or less (added KYLE-2026.12.11.2) */
  boring?: boolean;
  /** the watchlist table's trend and group read, copied in by the prep (added KYLE-2026.12.11.2) */
  stage?: string | null;
  group_quadrant?: string | null;
  last: number;
  exp_move: number | null;
  iv: number | null;
  iv_rank: number | null;
  off_high20: number | null;
  setup: string | null; // why it's a top-tier setup, when it is
  earnings: string | null; // "Thu Dec 17 after close" when it reports before expiry
  tier: KyleTier;
  level: KyleLevel; // the strike to sell at this row's tier
  levels: Partial<Record<KyleTier, KyleLevel>>;
  flags: string[];
}

export interface KyleDropped {
  symbol: string;
  reason: string;
  live_pick?: boolean;
  /** why, as a tag: not a Kyle name, no data, not quoted, the paying strike is too close, or nothing pays (added 2026-12-11) */
  kind?: "out" | "history" | "unquoted" | "close" | "nopay" | "past";
  /** what 0.8% would take: the quoted strike (too close), or an estimate from the 30-day IV (strike null) */
  need?: { strike: number | null; target: number; otm: number; delta: number | null; cushion_em: number | null; estimated: boolean };
}

export interface KyleReport {
  version: string;
  expiry: string;
  smh_under_50: boolean | null;
  picks: KyleRow[];
  more: KyleRow[]; // the rest of the ranked list, 6 to 30: theme cap, stretch, safe weeks and boring names
  dropped: KyleDropped[];
  checked: number; // names with quotes that were tested
  caveat: string;
}

// ---------------------------------------------------------------------------
// option math (Black-Scholes, no rates): estimates when a quote has no delta, and the Sunday quote plan
// ---------------------------------------------------------------------------

function ncdf(x: number) {
  // Abramowitz & Stegun 7.1.26
  const t = 1 / (1 + 0.3275911 * (Math.abs(x) / Math.SQRT2));
  const y = 1 - ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-(x * x) / 2);
  return x >= 0 ? (1 + y) / 2 : (1 - y) / 2;
}

function d1(S: number, K: number, vol: number, years: number) {
  return (Math.log(S / K) + 0.5 * vol * vol * years) / (vol * Math.sqrt(years));
}

export function bsPut(S: number, K: number, vol: number, years: number) {
  const a = d1(S, K, vol, years);
  const b = a - vol * Math.sqrt(years);
  return K * ncdf(-b) - S * ncdf(-a);
}

/** Put delta as a positive number. */
export function bsPutDelta(S: number, K: number, vol: number, years: number) {
  return ncdf(-d1(S, K, vol, years));
}

/** The strike whose put pays `roc` of the strike over the period, or null when even at the money it doesn't. */
export function strikeForRoc(S: number, vol: number, years: number, roc: number) {
  if (!(vol > 0) || !(years > 0)) return null;
  if (bsPut(S, S, vol, years) / S < roc) return null;
  let lo = S * 0.2;
  let hi = S;
  for (let i = 0; i < 60; i++) {
    const mid = (lo + hi) / 2;
    if (bsPut(S, mid, vol, years) / mid >= roc) hi = mid;
    else lo = mid;
  }
  return hi;
}

// ---------------------------------------------------------------------------
// the universe
// ---------------------------------------------------------------------------

interface Name {
  symbol: string;
  source: "Watchlist" | "Scan";
  list: string;
  quality: boolean;
  theme: string;
  name: string;
}

/** CORE watchlist names (any size) and $20B+ stocks from the watchlist and the scan. No sector funds; no small spec names. */
function universe(inp: KyleInputs) {
  const names: Name[] = [];
  const out: KyleDropped[] = [];
  const seen = new Set<string>();
  const add = (symbol: string, source: Name["source"], list: string) => {
    if (seen.has(symbol)) return;
    seen.add(symbol);
    const m = inp.meta[symbol] ?? {};
    const core = list === KYLE.coreList;
    const cap = m.marketCap ?? null;
    if (FUNDS[symbol] && !core) return out.push({ symbol, kind: "out", reason: "A sector fund, not a CORE name." });
    if (!core && source === "Watchlist" && (cap ?? 0) < KYLE.minMarketCap) return out.push({ symbol, kind: "out", reason: "Under $20B and not on CORE: no new puts on small speculative names." });
    if (!core && source === "Scan" && cap !== null && cap < KYLE.minMarketCap) return out.push({ symbol, kind: "out", reason: "Under $20B." });
    names.push({ symbol, source, list, quality: core || (cap ?? 0) >= KYLE.qualityMarketCap, theme: FUNDS[symbol]?.theme ?? m.sector ?? "Other", name: FUNDS[symbol]?.name ?? m.name ?? symbol });
  };
  for (const w of inp.watchlist) add(w.symbol, "Watchlist", w.list ?? "");
  for (const s of inp.scanSymbols) add(s, "Scan", "");
  return { names, out };
}

function earningsMap(inp: KyleInputs) {
  const earn = new Map<string, { date: string; timing: string | null }>();
  for (const e of inp.earnings) {
    if (e.reported || e.date < inp.runDate) continue;
    const cur = earn.get(e.symbol);
    if (!cur || e.date < cur.date) earn.set(e.symbol, { date: e.date, timing: e.timing });
  }
  return (symbol: string) => {
    const m = inp.meta[symbol];
    return earn.get(symbol) ?? (m?.earnings && m.earnings >= inp.runDate ? { date: m.earnings, timing: null } : null);
  };
}

const timingWords = (t: string | null) => (t === "pm" ? " after close" : t === "am" ? " before open" : "");

function high20(bars: Bar[]) {
  const w = bars.slice(-20);
  return w.length ? Math.max(...w.map((b) => b.high)) : null;
}

function smhUnder50(bars: Record<string, Bar[]>) {
  const b = bars.SMH;
  if (!b || b.length < KYLE.smhMa) return null;
  const ma = b.slice(-KYLE.smhMa).reduce((a, x) => a + x.close, 0) / KYLE.smhMa;
  return b[b.length - 1].close < ma;
}

/** Strikes within 1 ATR under the floor are where everyone's stops sit (live rules section 5): skipped. */
function inDangerZone(strike: number, t: Tech) {
  if (t.floor === null || t.atr === null) return false;
  return strike <= t.floor && strike > t.floor - KYLE.atrBelowFloor * t.atr;
}

const pct = (n: number, d = 1) => `${(n * 100).toFixed(d)}%`;
const r2 = (n: number) => Math.round(n * 100) / 100;
const r4 = (n: number) => Math.round(n * 10000) / 10000;

// ---------------------------------------------------------------------------
// one name
// ---------------------------------------------------------------------------

interface Ctx {
  runDate: string;
  t: Tech;
  em: number | null;
  vol: number | null; // 30-day IV, or realised volatility
  years: number;
}

function deltaOf(q: OptionQuote, c: Ctx) {
  if (q.delta !== null && Number.isFinite(q.delta)) return Math.abs(q.delta);
  const vol = q.iv ?? c.vol;
  return vol ? bsPutDelta(c.t.last, q.strike, vol, c.years) : null;
}

function levelFrom(q: OptionQuote, target: number, c: Ctx): KyleLevel {
  const gap = c.t.last - q.strike;
  return {
    target,
    strike: q.strike,
    expiry: q.expiry,
    mid: midOf(q)!,
    roc: r4(weeklyPremium(q, c.runDate)!),
    otm: r4(gap / c.t.last),
    delta: (() => {
      const d = deltaOf(q, c);
      return d === null ? null : r4(d);
    })(),
    cushion_em: c.em ? r2(gap / c.em) : null,
    cushion_atr: c.t.atr ? r2(gap / c.t.atr) : null,
    open_interest: q.openInterest,
  };
}

/**
 * The furthest-out strike that still pays `target` a week, with a real market, out of the money and outside the
 * danger zone under the floor. `ok` says whether its delta is within the cap.
 */
function search(qs: OptionQuote[], target: number, cap: number, c: Ctx) {
  const paying = qs.filter((q) => q.strike < c.t.last && realMarket(q) && !inDangerZone(q.strike, c.t) && (weeklyPremium(q, c.runDate) ?? 0) >= target);
  if (!paying.length) return null;
  const q = paying.reduce((a, b) => (b.strike < a.strike ? b : a));
  const level = levelFrom(q, target, c);
  return { level, ok: level.delta !== null ? level.delta <= cap + 1e-9 : (level.cushion_em ?? 0) >= 0.85 };
}

/** What 0.8% would take by the 30-day IV (no skew, so real puts usually pay a little more out of the money). */
function estimate(c: Ctx): KyleDropped["need"] | undefined {
  if (!c.vol) return undefined;
  const k = strikeForRoc(c.t.last, c.vol, c.years, KYLE.roc.base);
  if (k === null) return undefined;
  return { strike: null, target: KYLE.roc.base, otm: r4(1 - k / c.t.last), delta: r4(bsPutDelta(c.t.last, k, c.vol, c.years)), cushion_em: c.em ? r2((c.t.last - k) / c.em) : null, estimated: true };
}

const needOf = (l: KyleLevel): KyleDropped["need"] => ({ strike: l.strike, target: l.target, otm: l.otm, delta: l.delta, cushion_em: l.cushion_em, estimated: false });

/** Plain-words estimate from the 30-day IV, for names whose quotes can't say. */
function estimateWords(c: Ctx) {
  if (!c.vol) return null;
  const k = strikeForRoc(c.t.last, c.vol, c.years, KYLE.roc.base);
  if (k === null) return `even an at-the-money put pays under ${pct(KYLE.roc.base)} at its ${pct(c.vol, 0)} IV`;
  return `by its ${pct(c.vol, 0)} IV, ${pct(KYLE.roc.base)} needs a strike about ${pct(1 - k / c.t.last)} out (delta about ${bsPutDelta(c.t.last, k, c.vol, c.years).toFixed(2)})`;
}

// ---------------------------------------------------------------------------
// the list
// ---------------------------------------------------------------------------

export function buildKyle(inp: KyleInputs): KyleReport {
  const years = daysTo(inp.runDate, inp.expiry) / 365;
  const days = daysTo(inp.runDate, inp.expiry);
  const smh = smhUnder50(inp.bars);
  const { names, out } = universe(inp);
  const earnOf = earningsMap(inp);
  const rows: KyleRow[] = [];
  const dropped: KyleDropped[] = [...out];
  let checked = 0;

  for (const n of names) {
    const bars = inp.bars[n.symbol];
    const t = bars && bars.length > 20 ? techAt(bars) : null;
    if (!t) {
      dropped.push({ symbol: n.symbol, kind: "history", reason: "Not enough price history." });
      continue;
    }
    const m = inp.meta[n.symbol] ?? {};
    const vol = m.iv ?? t.realizedVol;
    const c: Ctx = { runDate: inp.runDate, t, em: expectedMove(t, m.iv ?? null, days), vol, years };
    const all = inp.quotes[n.symbol] ?? [];
    const qs = all.filter((q) => q.expiry === inp.expiry || all.every((x) => x.expiry !== inp.expiry));
    if (!qs.length) {
      const est = estimateWords(c);
      dropped.push({ symbol: n.symbol, kind: "unquoted", need: estimate(c), reason: `Not quoted this week${est ? `; ${est}` : ""}.` });
      continue;
    }
    checked++;

    const hi = high20(bars);
    const off = hi ? t.last / hi - 1 : null;
    const flush = n.quality && off !== null && off <= -KYLE.flushOffHigh20;
    const setup = !n.quality ? null : flush ? `Flush: ${pct(-off!, 0)} off its 20-day high` : smh ? "Chips (SMH) under their 50-day" : null;

    const boring = n.quality && vol !== null && vol <= KYLE.boringMaxIv;
    const top = setup ? search(qs, KYLE.roc.top, KYLE.maxDelta.top, c) : null;
    const base = search(qs, KYLE.roc.base, KYLE.maxDelta.base, c);
    const safe = search(qs, KYLE.roc.safe, KYLE.maxDelta.base, c);
    const dull = boring ? search(qs, KYLE.roc.safe, KYLE.maxDelta.boring, c) : null;
    const levels: Partial<Record<KyleTier, KyleLevel>> = {};
    if (top?.ok) levels.top = top.level;
    if (base?.ok) levels.base = base.level;
    // a stretch: 0.8% only a little closer than delta 0.20 (AMZN-like weeks)
    else if (base && base.level.delta !== null && base.level.delta <= KYLE.maxDelta.stretch + 1e-9) levels.stretch = base.level;
    if (safe?.ok) levels.safe = safe.level;
    if (dull?.ok && !levels.safe) levels.boring = dull.level;
    const tier: KyleTier | null = levels.top ? "top" : levels.base ? "base" : levels.stretch ? "stretch" : levels.safe ? "safe" : levels.boring ? "boring" : null;

    if (!tier) {
      const why = base
        ? `${pct(KYLE.roc.base)} needs the ${base.level.strike} put, only ${pct(base.level.otm)} out (delta ${base.level.delta?.toFixed(2) ?? "?"}, ${base.level.cushion_em?.toFixed(1) ?? "?"} expected moves): too close for the pay`
        : safe
          ? `${pct(KYLE.roc.safe)} needs the ${safe.level.strike} put, only ${pct(safe.level.otm)} out (delta ${safe.level.delta?.toFixed(2) ?? "?"}): too close for the pay`
          : `no quoted strike with a real market, outside the zone just under the 20-day low, pays ${pct(KYLE.roc.safe)} a week${(() => {
              const e = estimateWords(c);
              return e ? `; ${e}` : "";
            })()}`;
      const near = base ?? safe;
      dropped.push({
        symbol: n.symbol,
        kind: near ? "close" : "nopay",
        need: near ? needOf(near.level) : estimate(c),
        reason: why.charAt(0).toUpperCase() + why.slice(1) + ".",
      });
      continue;
    }

    const e = earnOf(n.symbol);
    const earnings = e && earningsBefore(e, inp.expiry) ? `${dayLabel(e.date)}${timingWords(e.timing)}` : null;
    const level = levels[tier]!;
    const flags: string[] = [];
    if (earnings) flags.push(`Earnings ${earnings}`);
    if (level.expiry !== inp.expiry) flags.push(`No weekly that Friday: ${dayLabel(level.expiry)}`);
    if (inNeverSellZone(t)) flags.push("Below its 200-day on the lower band");
    if (tier === "safe") flags.push(`Safe weeks only: pays under ${pct(KYLE.roc.base)} at delta 0.20`);
    if (tier === "stretch") flags.push(`Stretch: ${pct(KYLE.roc.base)} needs delta ${level.delta?.toFixed(2)}, over 0.20`);
    if (tier === "boring") flags.push(`Boring: closer to the money (delta ${level.delta?.toFixed(2)}), but the stock moves little`);
    rows.push({
      rank: null,
      symbol: n.symbol,
      name: n.name,
      theme: n.theme,
      source: n.source,
      list: n.list,
      quality: n.quality,
      boring,
      stage: inp.trends?.[n.symbol]?.stage ?? null,
      group_quadrant: inp.trends?.[n.symbol]?.group_quadrant ?? null,
      last: t.last,
      exp_move: c.em === null ? null : r2(c.em),
      iv: m.iv ?? null,
      iv_rank: m.ivRank ?? null,
      off_high20: off === null ? null : r4(off),
      setup,
      earnings,
      tier,
      level,
      levels,
      flags,
    });
  }

  // rank: names paying 0.8% at delta 0.20 first, by the cushion (in expected moves) at that strike; then the
  // stretches, the safe-week names and the boring names, each by the cushion at the strike shown
  const group: Record<KyleTier, number> = { top: 4, base: 4, stretch: 3, safe: 2, boring: 1 };
  const key = (r: KyleRow) => group[r.tier] * 100 + ((r.levels.base ?? r.level).cushion_em ?? 0);
  rows.sort((a, b) => key(b) - key(a) || b.level.roc - a.level.roc);
  const picks: KyleRow[] = [];
  const per: Record<string, number> = {};
  for (const r of rows) {
    if ((r.tier !== "top" && r.tier !== "base") || picks.length >= KYLE.top.count) continue;
    if ((per[r.theme] ?? 0) >= KYLE.top.maxPerTheme) continue;
    per[r.theme] = (per[r.theme] ?? 0) + 1;
    picks.push(r);
  }
  picks.forEach((p, i) => (p.rank = i + 1));
  const rest = rows.filter((r) => r.rank === null);
  const more = rest.slice(0, Math.max(0, KYLE.listMax - picks.length));
  more.forEach((r, i) => (r.rank = picks.length + i + 1));
  for (const r of rest.slice(more.length)) dropped.push({ symbol: r.symbol, kind: "past", need: needOf(r.level), reason: `Pays, but ranked past ${KYLE.listMax}.` });

  // why each of the live top picks is or isn't here
  const live = new Set(inp.livePicks ?? []);
  for (const s of live) {
    const d = dropped.find((x) => x.symbol === s);
    if (d) d.live_pick = true;
    else if (!rows.some((r) => r.symbol === s)) dropped.push({ symbol: s, kind: "out", reason: "Not in Kyle's universe (a fund, or no data).", live_pick: true });
  }
  dropped.sort((a, b) => Number(!!b.live_pick) - Number(!!a.live_pick) || a.symbol.localeCompare(b.symbol));

  return { version: KYLE_VERSION, expiry: inp.expiry, smh_under_50: smh, picks, more, dropped, checked, caveat: KYLE_CAVEAT };
}

// ---------------------------------------------------------------------------
// Sunday: which names to quote, and where
// ---------------------------------------------------------------------------

/**
 * The names worth quoting for Kyle's list, best first, with a strike window for each. Before quotes the cushion at
 * 0.8% is estimated from the 30-day IV (so this is close to ranking by IV); earnings weeks are kept because their
 * weekly options pay more than the 30-day IV says.
 */
export function kylePlan(inp: Omit<KyleInputs, "quotes" | "livePicks">) {
  const years = daysTo(inp.runDate, inp.expiry) / 365;
  const days = daysTo(inp.runDate, inp.expiry);
  const { names } = universe({ ...inp, quotes: {} });
  const earnOf = earningsMap({ ...inp, quotes: {} });
  const P = KYLE.plan;
  const rows: { symbol: string; core: boolean; boring: boolean; last: number; earnings: boolean; est_otm: number | null; est_delta: number | null; max_strike: number; min_strike: number; score: number }[] = [];
  for (const n of names) {
    const bars = inp.bars[n.symbol];
    const t = bars && bars.length > 20 ? techAt(bars) : null;
    if (!t) continue;
    const m = inp.meta[n.symbol] ?? {};
    const vol = m.iv ?? t.realizedVol;
    const em = expectedMove(t, m.iv ?? null, days);
    if (!vol || !em) continue;
    const e = earnOf(n.symbol);
    const earnings = !!e && earningsBefore(e, inp.expiry);
    const k = strikeForRoc(t.last, vol, years, KYLE.roc.base);
    const d = k === null ? null : bsPutDelta(t.last, k, vol, years);
    const boring = n.quality && vol <= KYLE.boringMaxIv;
    // boring names are judged at 0.6% (their tier), the rest at 0.8%
    const kSafe = strikeForRoc(t.last, vol, years, KYLE.roc.safe);
    const dSafe = kSafe === null ? null : bsPutDelta(t.last, kSafe, vol, years);
    if (!earnings && !(boring ? dSafe !== null && dSafe <= P.maxEstDelta : d !== null && d <= P.maxEstDelta)) continue;
    const kHigh = strikeForRoc(t.last, vol, years, P.highRoc) ?? t.last * 0.995;
    const kLow = strikeForRoc(t.last, vol, years, P.lowRoc) ?? t.last - 2 * em;
    rows.push({
      symbol: n.symbol,
      core: n.list === KYLE.coreList,
      boring,
      last: r2(t.last),
      earnings,
      est_otm: k === null ? null : r4(1 - k / t.last),
      est_delta: d === null ? null : r2(d),
      max_strike: r2(Math.min(kHigh, t.last - 0.3 * em)),
      min_strike: r2(Math.min(kLow, t.last - (earnings ? P.earningsMoves : P.moves) * em)),
      score: k === null ? 0 : (t.last - k) / em,
    });
  }
  // CORE names always (Kyle knows them), then up to 6 earnings weeks and 8 boring names, then the best of the rest
  rows.sort((a, b) => b.score - a.score);
  const core = rows.filter((r) => r.core);
  const withEarnings = rows.filter((r) => !r.core && r.earnings).slice(0, P.maxEarnings);
  const dull = rows.filter((r) => !r.core && !r.earnings && r.boring).slice(0, P.maxBoring);
  const rest = rows.filter((r) => !r.core && !r.earnings && !dull.includes(r)).slice(0, Math.max(0, P.limit - core.length - withEarnings.length - dull.length));
  return [...core, ...withEarnings, ...dull, ...rest].sort((a, b) => b.score - a.score).map(({ score: _s, ...r }) => r); // eslint-disable-line @typescript-eslint/no-unused-vars
}

/** Live quotes plus Kyle's extra quotes, one row per strike and expiry (Kyle's quote wins a tie: it's the same market). */
export function mergeQuotes(a: Record<string, OptionQuote[]>, b: Record<string, OptionQuote[]>) {
  const out: Record<string, OptionQuote[]> = {};
  for (const src of [a, b])
    for (const [s, qs] of Object.entries(src)) {
      const m = new Map((out[s] ?? []).map((q) => [`${q.expiry}|${q.strike}`, q]));
      for (const q of qs) m.set(`${q.expiry}|${q.strike}`, q);
      out[s] = [...m.values()].sort((x, y) => x.strike - y.strike);
    }
  return out;
}

// ---------------------------------------------------------------------------
// Wednesday: how Sunday's list is doing
// ---------------------------------------------------------------------------

export interface KyleMidweek {
  symbol: string;
  strike: number;
  tier: KyleTier;
  last: number | null;
  cushion: number | null;
  cushion_em: number | null; // vs Sunday's expected move
  status: "safe" | "close" | "under" | "unknown";
}

export function kyleWednesday(sunday: KyleReport, bars: Record<string, Bar[]>): KyleMidweek[] {
  return sunday.picks.map((p) => {
    const b = bars[p.symbol];
    const last = b?.length ? b[b.length - 1].close : null;
    const t = b?.length ? techAt(b) : null;
    const cushion = last ? 1 - p.level.strike / last : null;
    const status: KyleMidweek["status"] = cushion === null ? "unknown" : cushion < 0 ? "under" : t?.atr && last && last - p.level.strike < t.atr ? "close" : "safe";
    return { symbol: p.symbol, strike: p.level.strike, tier: p.tier, last, cushion, cushion_em: last && p.exp_move ? r2((last - p.level.strike) / p.exp_move) : null, status };
  });
}
