/**
 * levers.kyle: Kyle's picks (src/lib/kyle-picks.ts, the second list on /prep) as the Sunday list a ruleset trades.
 *
 * The list is built by the live code itself (kylePlan picks up to 45 names to quote, buildKyle tiers and ranks them),
 * on Skynet's history. What the backtest can't know is filled in with stand-ins, the same way for every week:
 *  - market cap (there's no history of it): a stock passes the $20B test when it passes the backtest's size test
 *    (20-day dollar volume ≥ the run's minDollarVolume), trades at $10 or more and is in the week's top `sizeTop`
 *    (250) stocks by dollar volume; it counts as "quality" ($100B+) in the top `qualityTop` (100). The price floor
 *    keeps out the heavily traded penny names; busy mid-cap speculative names can still pass. There's no CORE
 *    watchlist in the past, so no name gets in on CORE alone.
 *  - earnings: a name whose front-week IV ÷ next week's is at least `earningsTerm` (the event-week stand-in) reports
 *    on the Thursday before expiry.
 *  - ETFs: none (Kyle's universe is stocks; sector funds are out unless on CORE).
 *
 * Each ranked row becomes a candidate whose target strike is the strike the list shows. On Monday the engine sells
 * the highest strike at or under it with a real market (the same rule as every other ruleset), and the Wednesday
 * redeploy reads the same targets. Everything else (sizing, caps, take profit, shares) is the ruleset's own.
 *
 * `placebo`: the same paying names, top 30 picked in a random order (a hash of name and date) instead of by tier and
 * cushion. It asks whether the ranking adds anything over "any name that pays".
 */
import { FUNDS, type Bar, type OptionQuote } from "../src/lib/rules";
import { buildKyle, kylePlan, type KyleInputs, type KyleMeta } from "../src/lib/kyle-picks";
import type { CandidateRow } from "../src/lib/prep";
import { hashRand, type CandidateMeta } from "./logic";
import { ETFS, type Ruleset } from "./rulesets";

export interface KyleLevers {
  /** the $20B test: among stocks passing the run's size test at this price or more (default $10), the week's top N by 20-day dollar volume (default 250) */
  sizeTop?: number;
  minPrice?: number;
  /** stocks in the week's top N by 20-day dollar volume count as $100B+ ("quality") */
  qualityTop?: number;
  /** front-week IV ÷ next week's at or above this = an earnings week (default 1.05) */
  earningsTerm?: number;
  /** random order among the paying names instead of Kyle's ranking */
  placebo?: boolean;
  /** the most names traded from the list (default: all ranked, up to 30) */
  maxNames?: number;
}

export interface KyleSundayIn {
  runDate: string;
  expiry: string;
  bars: Record<string, Bar[]>;
  meta: Record<string, CandidateMeta>;
  stocks: string[];
  quotes: Record<string, OptionQuote[]>;
}

const ETF_SET = new Set(ETFS);
const addDays = (d: string, n: number) => new Date(Date.parse(`${d}T12:00:00Z`) + n * 864e5).toISOString().slice(0, 10);

/** Kyle's list for one Sunday, from Skynet's inputs (see the stand-ins above). */
export function kyleReport(K: KyleLevers, inp: KyleSundayIn) {
  const stocks = inp.stocks.filter((s) => !FUNDS[s] && !ETF_SET.has(s) && inp.bars[s]);
  const byDv = stocks
    .filter((s) => inp.meta[s]?.bigEnough && inp.meta[s]?.dollarVolume && inp.bars[s].at(-1)!.close >= (K.minPrice ?? 10))
    .sort((a, b) => inp.meta[b].dollarVolume! - inp.meta[a].dollarVolume!);
  const big = new Set(byDv.slice(0, K.sizeTop ?? 250));
  const top = new Set(byDv.slice(0, K.qualityTop ?? 100));
  const meta: Record<string, KyleMeta> = {};
  for (const s of stocks) {
    const m = inp.meta[s] ?? {};
    meta[s] = { sector: m.sector, marketCap: top.has(s) ? 1e12 : big.has(s) ? 20e9 : 0, iv: m.iv ?? null, ivRank: m.ivRank ?? null };
  }
  const thursday = addDays(inp.expiry, -1);
  const earnings = stocks.filter((s) => (inp.meta[s]?.termRatio ?? 0) >= (K.earningsTerm ?? 1.05)).map((s) => ({ symbol: s, date: thursday, timing: null, reported: false }));
  const base: Omit<KyleInputs, "quotes"> = { runDate: inp.runDate, expiry: inp.expiry, bars: inp.bars, meta, watchlist: [], scanSymbols: stocks, earnings };
  const plan = kylePlan(base);
  const quotes = Object.fromEntries(plan.filter((p) => inp.quotes[p.symbol]?.length).map((p) => [p.symbol, inp.quotes[p.symbol]]));
  return buildKyle({ ...base, quotes });
}

export const blankCandidate = (symbol: string, last: number): CandidateRow => ({
  symbol,
  name: symbol,
  source: "Scan",
  list: "",
  theme: "Other",
  group: null,
  group_quadrant: null,
  last,
  week: null,
  stage: "Leader",
  stage_rank: 0,
  put_call: "",
  pref: 0,
  rs4: null,
  rs13: null,
  vs50: null,
  vs200: null,
  pct_b: null,
  rsi: null,
  iv: null,
  iv_rank: null,
  exp_move: null,
  floor: null,
  target_strike: null,
  to_target: null,
  eligible: true,
  score: null,
  parts: null,
  flags: [],
});

/**
 * The candidates a levers.kyle ruleset trades, in Kyle's order: each one the report's own row for the name (stage,
 * theme, features) with the strike from Kyle's list as its target and a score that keeps the list's order.
 */
export function kyleCandidates(rs: Ruleset, inp: KyleSundayIn, report: CandidateRow[]): CandidateRow[] {
  const K = rs.levers!.kyle!;
  const r = kyleReport(K, inp);
  const by = new Map(report.map((c) => [c.symbol, c]));
  let list: { symbol: string; strike: number; tier: string; theme: string; last: number | null; em: number | null; iv: number | null }[];
  const rows = [...r.picks, ...r.more].map((x) => ({ symbol: x.symbol, strike: x.level.strike, tier: x.tier, theme: x.theme, last: x.last, em: x.exp_move, iv: x.iv }));
  if (K.placebo) {
    // every paying name (the ranked 30 and the ones ranked past them), in a random order
    const past = r.dropped.filter((d) => d.kind === "past" && d.need?.strike).map((d) => ({ symbol: d.symbol, strike: d.need!.strike!, tier: "placebo", theme: by.get(d.symbol)?.theme ?? inp.meta[d.symbol]?.sector ?? "Other", last: null, em: null, iv: null }));
    list = [...rows, ...past].sort((a, b) => hashRand(a.symbol, `${inp.runDate}|kyle`) - hashRand(b.symbol, `${inp.runDate}|kyle`)).slice(0, 30);
  } else list = rows;
  list = list.slice(0, K.maxNames ?? 30);
  return list.map((x, i) => {
    const c = by.get(x.symbol);
    const last = c?.last ?? x.last ?? inp.bars[x.symbol]?.at(-1)?.close ?? x.strike;
    return {
      ...(c ?? blankCandidate(x.symbol, last)),
      theme: x.theme,
      exp_move: c?.exp_move ?? x.em,
      iv: c?.iv ?? x.iv,
      eligible: true,
      target_strike: x.strike,
      score: 1000 - i,
      put_call: `Kyle ${x.tier}`,
    };
  });
}
