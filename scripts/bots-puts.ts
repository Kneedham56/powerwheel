/**
 * The put bots (Seraphine): the pure parts, kept apart from scripts/bots.ts's I/O so they can be tested on Skynet's
 * history. A put bot is a frozen Skynet ruleset with the wheel on (Seraphine: Shen + Azir's puts in earnings weeks).
 *
 * Each Sunday the ranking saves this week's earnings names with their daily bars (PutWeek). Monday builds Skynet's
 * Sunday report (skynet/logic.ts buildCandidates, the code the backtests run) over those names and Monday's put quotes,
 * sells puts through skynet/engine.ts, and saves the report for Wednesday.
 */
import type { CandidateRow } from "../src/lib/prep";
import type { Lot, QuoteBook, RaceState } from "../src/lib/race";
import { FUNDS, daysTo, type Bar, type OptionQuote } from "../src/lib/rules";
import { CORE, noOptions } from "../skynet/engine";
import { HOLD } from "../skynet/hold";
import { buildCandidates, type CandidateMeta } from "../skynet/logic";
import { ETFS, type Ruleset } from "../skynet/rulesets";

/**
 * The put bots' Sunday list: the stocks that report earnings this week (the backtests' event-week test, front-week IV
 * over 1.05x next week's, is a stand-in for this) and the daily bars Skynet's report needs for them, for the names the
 * put bots already hold, and for SPY and the sector funds (the rotation quadrants). Monday saves the report it builds
 * in `candidates` (by playbook) for Wednesday.
 */
export interface PutWeek {
  events: { symbol: string; date: string; timing: string | null }[];
  bars: Record<string, Bar[]>;
  candidates?: Record<string, CandidateRow[]>;
}

/** A bot that sells puts (the wheel is on). The share-and-call bots don't. */
export const sellsPuts = (rs: Ruleset) => !noOptions(rs);

/** Shares the wheel owns (assigned from a put), not the share book's. */
export const wheelLot = (l: Lot) => l.theme !== HOLD && l.theme !== CORE;

/** How far below the price the put quotes reach (the report picks the strike from the expected move). */
export const PUT_FLOOR = 0.75;

const addDays = (d: string, n: number) => {
  const x = new Date(`${d}T12:00:00Z`);
  x.setUTCDate(x.getUTCDate() + n);
  return x.toISOString().slice(0, 10);
};

/**
 * Reports while a put sold Monday afternoon is open: after Monday's open and before Friday's close (a Monday-morning
 * report has already happened; a Friday after-close report lands after the puts expire). Unknown timing counts.
 */
export const putEvent = (e: { date: string; timing: string | null }, monday: string, friday: string) =>
  e.date >= monday && e.date <= friday && !(e.date === monday && e.timing === "am") && !(e.date === friday && e.timing === "pm");

/** The names a put bot already has in play (assigned shares and open puts): the report needs them too. */
export function wheelNames(s: RaceState) {
  return [...new Set([...s.lots.filter(wheelLot).map((l) => l.symbol), ...s.options.filter((o) => o.type === "put").map((o) => o.symbol)])];
}

/** The at-the-money IV about 30 days out (the backtests' meta.iv), from the put quotes. */
export function iv30(rows: OptionQuote[] | undefined, spot: number | undefined, date: string) {
  if (!rows?.length || !spot) return null;
  const exps = [...new Set(rows.filter((q) => q.iv).map((q) => q.expiry))];
  if (!exps.length) return null;
  const gap = (e: string) => Math.abs(daysTo(date, e) - 30);
  const e = exps.reduce((a, b) => (gap(b) < gap(a) ? b : a));
  if (gap(e) > 12) return null;
  const xs = rows.filter((q) => q.expiry === e && q.iv);
  return xs.reduce((a, b) => (Math.abs(b.strike - spot) < Math.abs(a.strike - spot) ? b : a)).iv ?? null;
}

/**
 * Skynet's Sunday report over this week's earnings names and the names the bot holds, with the bot's own report
 * levers. The event test is the calendar: term is 2 for a name that reports this week and 1 otherwise, so a `term`
 * filter keeps only the event names. `sectors` = symbol → theme (the backtests' sectors.json).
 */
export function putCandidates(
  rs: Ruleset,
  P: PutWeek | undefined,
  dv: Record<string, number>,
  minDv: number,
  weekOf: string,
  puts: QuoteBook,
  sectors: Record<string, string>,
  spots: Record<string, number>,
  held: string[],
  date: string,
): CandidateRow[] {
  if (!P) return [];
  const ev = new Set(P.events.map((e) => e.symbol));
  const syms = [...new Set([...ev, ...held])].filter((s) => P.bars[s]?.length && !ETFS.includes(s) && !(s in FUNDS));
  const meta: Record<string, CandidateMeta> = {};
  for (const s of syms) meta[s] = { sector: sectors[s], bigEnough: (dv[s] ?? 0) >= minDv, iv: iv30(puts[s], spots[s], date), ivRank: null, weeklies: true, termRatio: ev.has(s) ? 2 : 1 };
  const runDate = addDays(weekOf, -1); // the report is Sunday's (Friday's closes), as in the backtests
  const keep = new Set(syms);
  return buildCandidates(rs.rules, { runDate, bars: P.bars, meta, watchlist: [], scanSymbols: syms, quotes: puts }, rs.levers?.prep).candidates.filter((c) => keep.has(c.symbol));
}

/** What Monday's plan asks to quote for one put name. */
export const putWindow = (symbol: string, price: number, expiry: string) => ({
  symbol,
  close: price,
  this_week: { expiry, min_strike: +(price * PUT_FLOOR).toFixed(2), max_strike: +price.toFixed(2), note: "every put strike in the window (or the 20 highest)" },
  iv_30d: { expiry_near: addDays(expiry, 26), strike_near: price, note: "the at-the-money put on the expiry nearest 30 days out (its IV sets the expected move)" },
});
