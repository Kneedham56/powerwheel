/**
 * The Teemo bot (Kyle's merged rules, levers.teemo): the pure parts, kept apart from scripts/bots.ts's I/O.
 *
 * Teemo trades Kyle's own list and the week's call from the live Sunday prep report (`prep_reports`, kind sunday:
 * `data.kyle` and `data.week_call`), the real things the backtest's stand-ins (top-250 dollar volume for $20B, the IV
 * term ratio for earnings) stood in for. The Sunday ranking turns that list into Teemo's candidates with
 * skynet/teemo.ts teemoFromKyle (the code the backtests run) over the ranking's daily bars, and saves them in
 * `skynet_weeks.data.teemo`. Wednesday reads the call redone on Tuesday's close from the Wednesday prep report
 * (`week_call_check.now`), else Sunday's.
 */
import type { CandidateRow } from "../src/lib/prep";
import type { KyleReport } from "../src/lib/kyle-picks";
import type { ShortOption } from "../src/lib/race";
import { FUNDS, type Bar } from "../src/lib/rules";
import type { WeekCall, WeekCallCheck, WeekCallLevel } from "../src/lib/week-call";
import { teemoFromKyle, type TeemoCandidate } from "../skynet/teemo";
import { ETFS, type Ruleset } from "../skynet/rulesets";

/** A bot running Kyle's merged rules. */
export const isTeemo = (rs: Ruleset) => !!rs.levers?.teemo;

/** What the Sunday ranking saves for Teemo (skynet_weeks.data.teemo). Market data only. */
export interface TeemoWeek {
  /** the week's call from Friday's close (the Sunday prep report's), null when the report had none */
  call: WeekCallLevel | null;
  call_as_of: string | null;
  kyle_version: string | null;
  candidates: TeemoCandidate[];
  /** Kyle's names left out: funds, no daily bars, or in the never-sell zone */
  dropped: string[];
}

/** The parts of the Sunday prep report Teemo reads. */
export interface PrepSunday {
  kyle?: KyleReport | null;
  week_call?: WeekCall | null;
  candidates?: CandidateRow[] | null;
}

/** Teemo's week from the Sunday prep report and the ranking's bars. */
export function teemoWeek(prep: PrepSunday | null, bars: Record<string, Bar[]>): TeemoWeek {
  const kyle = prep?.kyle ?? null;
  // no funds, as in the backtests (their Kyle list skips ETFs) and every other bot
  const stock = (x: { symbol: string }) => !ETFS.includes(x.symbol) && !(x.symbol in FUNDS);
  const candidates = kyle ? teemoFromKyle({ picks: kyle.picks.filter(stock), more: kyle.more.filter(stock) }, bars, prep?.candidates ?? []) : [];
  const kept = new Set(candidates.map((c) => c.symbol));
  return {
    call: prep?.week_call?.level ?? null,
    call_as_of: prep?.week_call?.as_of ?? null,
    kyle_version: kyle?.version ?? null,
    candidates,
    dropped: kyle ? [...kyle.picks, ...kyle.more].map((x) => x.symbol).filter((s) => !kept.has(s)) : [],
  };
}

/** Kyle's names on the Sunday prep report (the ranking fetches their bars). */
export const kyleNames = (prep: PrepSunday | null) => (prep?.kyle ? [...prep.kyle.picks, ...prep.kyle.more].map((x) => x.symbol) : []);

/** Wednesday's call: Tuesday's close from the Wednesday prep report, else Sunday's. */
export function wednesdayCall(check: WeekCallCheck | null | undefined, sunday: WeekCallLevel | null): { level: WeekCallLevel | null; from: string } {
  if (check?.now?.level) return { level: check.now.level, from: `Tuesday's close (${check.now.as_of})` };
  return { level: sunday, from: "Sunday's (no Wednesday prep report)" };
}

/**
 * The quotes a put roll needs (Wednesday's management and Friday's decide rule): the next weekly expiry after the put's,
 * every strike from 15% under it up to it. The engine rolls to the lowest strike there that nets a credit.
 */
export const rollWindow = (o: Pick<ShortOption, "symbol" | "strike" | "expiration">) => ({
  symbol: o.symbol,
  open: { strike: o.strike, expiry: o.expiration },
  next: { expiry_after: o.expiration, min_strike: +(o.strike * 0.85).toFixed(2), max_strike: o.strike, note: "the next weekly expiry after it, every put strike in the window" },
});
