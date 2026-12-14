/**
 * levers.teemo: Kyle's merged ruleset (FINAL 2026.12.13, data/kyle-style/RULES-MERGED.md, local) as one Skynet
 * ruleset, Teemo. Everything here is what the merged rules add on top of levers that already exist (Kyle's list from
 * levers.kyle, the Friday decide rule, maxRolls, shareStop):
 *
 *  - The week's call (src/lib/week-call.ts, called as it is: no forked thresholds) from the close before each run sets
 *    the pay target and the exposure ceiling. Monday deploys `deploy` (two thirds) of the ceiling; the rest is room
 *    for defense. Red weeks sell quality names only (CORE is quality in the backtest: there's no CORE list in the past),
 *    mega red quality only at 0.2%.
 *  - The strike: the furthest-out strike that pays the target, |delta| ≤ 0.20 (0.25 on a top-tier setup), about one
 *    expected move out or more (≥ 0.85 of one, the "about" kyle-picks.ts uses; closer only on a top-tier setup),
 *    never in the danger zone just under the 20-day low. A name that can't pay drops one tier (1% → 0.8% → 0.6%), else
 *    it's skipped.
 *  - The never-sell zone is a hard no (Kyle's list only flags it).
 *  - Management (every check day): buy back at 80% captured. A put whose stock closed under its strike or its floor:
 *    quality names keep it if the name still qualifies and the account is under the call's ceiling (the assignment
 *    choice), else roll once down and out for a credit (delta under 0.35), else close; every other name closes that
 *    day. The crash switch (the call at mega red, or 3+ puts under their floors the same day) sends every put to
 *    close-that-day until the call is back to neutral or better.
 *  - Shares: non-quality ("speculative") lots are sold on the first green close, and after a week regardless; quality
 *    lots hold with covered calls at or above cost (the ruleset's coverage), the 10% backstop (levers.shareStop) and the
 *    two-Sunday downtrend sale.
 *
 * Variants: `fixed` (the call pinned to one level), `placebo` (each week's Monday and Wednesday calls swapped with
 * another week's, chosen by a hash of the date: the same mix of calls at the wrong times), `daily` (the management
 * checks on every trading day, not only Wednesday and Friday).
 *
 * Pure functions only.
 */
import type { CandidateRow } from "../src/lib/prep";
import { accountValue, exposure, r2, spreadOf, type Lot, type QuoteBook, type RaceState, type Trade } from "../src/lib/race";
import { daysTo, midOf, techAt as liveTechAt, inNeverSellZone as liveNeverSell, type Bar, type OptionQuote } from "../src/lib/rules";
import type { KyleReport } from "../src/lib/kyle-picks";
import { WEEK_CALL, weekCall, type WeekCallLevel } from "../src/lib/week-call";
import { kyleReport, blankCandidate, type KyleSundayIn } from "./kyle";
import { realMarket } from "./logic";
import type { Ruleset } from "./rulesets";

export interface TeemoLevers {
  /** the exposure ceiling at each call (shares at market + short put strikes × 100, ÷ the account) */
  ceilings?: Partial<Record<WeekCallLevel, number>>;
  /** Monday sells up to this share of the ceiling (2/3: "keep about a third of the room for red days and defense") */
  deploy?: number;
  /** pin the call (variant C: "neutral") */
  fixed?: WeekCallLevel;
  /** variant D: every week trades another week's calls (Monday and Wednesday together), a hash-of-the-date shuffle */
  placebo?: boolean;
  /** variant E: run the management checks every trading day */
  daily?: boolean;
}

export const TEEMO_DEFAULTS = {
  ceilings: { mega_green: 1.5, green: 1.5, neutral: 1.25, red: 1.0, mega_red: 0.5 } as Record<WeekCallLevel, number>,
  deploy: 2 / 3,
  /** Kyle's list's tiers, for the one-step fallback (kyle-picks.ts KYLE.roc) */
  ladder: [0.01, 0.008, 0.006],
  maxDelta: 0.2,
  setupDelta: 0.25,
  /** "never 0.35 or more, including on redeploys and rolls" */
  rollDelta: 0.35,
  /** "about one expected move out or more": the cushion kyle-picks.ts accepts as one when a quote has no delta */
  minCushionEm: 0.85,
  takeProfit: 0.8,
  crashFloors: 3,
} as const;

export const teemoOf = (rs: Ruleset): TeemoLevers | undefined => rs.levers?.teemo;

/** The engine state Teemo adds: the crash switch, the latest call, and which names were quality when sold. */
export interface TeemoState {
  crash: boolean;
  level: WeekCallLevel;
  quality: Record<string, boolean>;
}
export const teemoState = (s: RaceState): TeemoState => ((s as RaceState & { teemo?: TeemoState }).teemo ??= { crash: false, level: "neutral", quality: {} });

// ---------------------------------------------------------------------------
// the week's call
// ---------------------------------------------------------------------------

/** The week's call from bars through the close before a run (SPY, HYG) and the VIX's last close. */
export function callFrom(spy: Bar[] | undefined, hyg: Bar[] | undefined, vix: number | null): WeekCallLevel | null {
  if (!spy?.length) return null;
  const bars: Record<string, Bar[]> = { SPY: spy };
  if (hyg?.length) bars.HYG = hyg;
  const v = vix === null ? null : [{ date: spy.at(-1)!.date, open: vix, high: vix, low: vix, close: vix }];
  return weekCall(bars, v)?.level ?? null;
}

/** The call a Teemo run trades on a run day: pinned, shuffled (placebo) or real. */
export function teemoLevel(rs: Ruleset, g?: { call?: WeekCallLevel | null; callPlacebo?: WeekCallLevel | null }): WeekCallLevel {
  const T = teemoOf(rs)!;
  return T.fixed ?? (T.placebo ? g?.callPlacebo : g?.call) ?? "neutral";
}

export function teemoCeiling(rs: Ruleset, level: WeekCallLevel) {
  return teemoOf(rs)?.ceilings?.[level] ?? TEEMO_DEFAULTS.ceilings[level];
}

/** Monday's exposure target: the share of the call's ceiling Monday deploys. */
export function teemoMondayTarget(rs: Ruleset, level: WeekCallLevel) {
  return teemoCeiling(rs, level) * (teemoOf(rs)?.deploy ?? TEEMO_DEFAULTS.deploy);
}

/** The pay target for a name at a call, and the one tier it may drop to (null: none). */
export function teemoTargets(level: WeekCallLevel, quality: boolean): number[] {
  const L = WEEK_CALL.levels;
  const t = level === "mega_green" ? (quality ? L.mega_green.roc : L.green.roc) : L[level].roc;
  const down = TEEMO_DEFAULTS.ladder.find((x) => x < t - 1e-9);
  return level === "mega_red" || down === undefined ? [t] : [t, down];
}

/** Red weeks: quality (and CORE) only; mega red: quality only. */
export const teemoAllowed = (level: WeekCallLevel, quality: boolean) => quality || (level !== "red" && level !== "mega_red");

/** The crash switch: on at mega red, off once the call is neutral or better. */
export function teemoUpdateCall(s: RaceState, level: WeekCallLevel) {
  const T = teemoState(s);
  T.level = level;
  if (level === "mega_red") T.crash = true;
  else if (level === "neutral" || level === "green" || level === "mega_green") T.crash = false;
}

// ---------------------------------------------------------------------------
// Sunday: Kyle's list, with the merged rules' hard nos
// ---------------------------------------------------------------------------

/** Extra fields a Teemo candidate carries (on the CandidateRow object). */
export interface TeemoInfo {
  quality: boolean;
  setup: boolean;
  floor: number | null;
  atr: number | null;
}
export type TeemoCandidate = CandidateRow & { teemo: TeemoInfo };

/**
 * Kyle's list (levers.kyle's stand-ins for market cap and earnings), in its order, minus names in the never-sell zone.
 * Each row keeps the report's features and adds quality, the top-tier setup and the floor/ATR for the danger zone.
 */
export function teemoCandidates(rs: Ruleset, inp: KyleSundayIn, report: CandidateRow[]): TeemoCandidate[] {
  return teemoFromKyle(kyleReport(rs.levers!.kyle!, inp), inp.bars, report);
}

/**
 * The same from a Kyle list already built (the backtest's stand-in list, or the live Sunday prep report's `kyle`, which
 * the paper bot reads): its picks then the rest, in order, minus names with no bars or in the never-sell zone.
 */
export function teemoFromKyle(r: Pick<KyleReport, "picks" | "more">, allBars: Record<string, Bar[]>, report: CandidateRow[]): TeemoCandidate[] {
  const by = new Map(report.map((c) => [c.symbol, c]));
  const out: TeemoCandidate[] = [];
  for (const x of [...r.picks, ...r.more]) {
    const bars = allBars[x.symbol];
    const t = bars && bars.length > 20 ? liveTechAt(bars) : null;
    if (!t || liveNeverSell(t)) continue;
    const c = by.get(x.symbol);
    out.push({
      ...(c ?? blankCandidate(x.symbol, x.last)),
      theme: x.theme,
      last: x.last,
      exp_move: x.exp_move ?? c?.exp_move ?? null,
      iv: c?.iv ?? x.iv,
      eligible: true,
      target_strike: x.level.strike,
      score: 1000 - out.length,
      put_call: `Kyle ${x.tier}${x.quality ? " · quality" : ""}`,
      teemo: { quality: x.quality, setup: !!x.setup, floor: t.floor, atr: t.atr },
    });
  }
  return out;
}

export const teemoInfo = (c: CandidateRow): TeemoInfo | undefined => (c as Partial<TeemoCandidate>).teemo;

// ---------------------------------------------------------------------------
// Monday: the strike
// ---------------------------------------------------------------------------

function weekly(q: OptionQuote, from: string) {
  const mid = midOf(q);
  return mid === null || !q.strike ? null : mid / q.strike / Math.max(1, Math.ceil(daysTo(from, q.expiry) / 7));
}

/**
 * The furthest-out strike paying the target: under the price, a real market, outside the danger zone (within 1 ATR
 * under the floor), |delta| within the cap (0.25 on a top-tier setup, else 0.20; with no delta, ≥ 0.85 expected moves
 * out), and about one expected move out unless it's a top-tier setup. One tier down if the target can't be paid.
 */
export function teemoPick(rs: Ruleset, c: CandidateRow, book: OptionQuote[], date: string, expiry: string, px: number, level: WeekCallLevel): { q: OptionQuote; target: number } | { q: null; why: string } {
  const info = teemoInfo(c)!;
  const D = TEEMO_DEFAULTS;
  const cap = info.setup ? D.setupDelta : D.maxDelta;
  // the list's expected move runs from Sunday to expiry; Monday's strike has a day less (moves scale with √time)
  const em = c.exp_move === null ? null : c.exp_move * Math.sqrt(Math.max(1, daysTo(date, expiry)) / Math.max(1, daysTo(date, expiry) + 1));
  const cushion = (k: number) => (em ? (px - k) / em : null);
  const danger = (k: number) => info.floor !== null && info.atr !== null && k <= info.floor && k > info.floor - info.atr;
  const ok = book.filter((q) => {
    if (q.expiry > expiry || q.strike >= px || !realMarket(rs.rules, q) || danger(q.strike)) return false;
    const cu = cushion(q.strike);
    if (q.delta !== null ? Math.abs(q.delta) > cap + 1e-9 : (cu ?? 0) < D.minCushionEm) return false;
    return info.setup || cu === null || cu >= D.minCushionEm - 1e-9;
  });
  const targets = teemoTargets(level, info.quality);
  for (const t of targets) {
    const paying = ok.filter((q) => (weekly(q, date) ?? 0) >= t - 1e-12).sort((a, b) => a.strike - b.strike);
    if (paying.length) return { q: paying[0], target: t };
  }
  return { q: null, why: `no strike under ${r2(px)} with |delta| ≤ ${cap}, about one expected move out and outside the danger zone pays ${targets.map((t) => `${+(t * 100).toFixed(2)}%`).join(" or ")}` };
}

// ---------------------------------------------------------------------------
// management (Wednesday, and every day with `daily`)
// ---------------------------------------------------------------------------

export interface TeemoLedger {
  id(prefix: string): string;
  add(action: Trade["action"], t: Partial<Trade>): Trade;
}

/** Would the stock still make Sunday's list? (engine.ts stillQualifies) */
export type Qualifies = (bars: Bar[] | undefined, close: number) => boolean;

const usd = (n: number) => `$${Math.round(n).toLocaleString("en-US")}`;
const pct = (n: number, d = 0) => `${(n * 100).toFixed(d)}%`;

/** The next weekly expiry after `exp` in a book (a roll's "out"). */
export function nextExpiry(book: OptionQuote[], exp: string): string | null {
  const es = [...new Set(book.map((q) => q.expiry).filter((e) => e > exp && daysTo(exp, e) <= 10))].sort();
  return es[0] ?? null;
}

/**
 * The management check on one day, for every open put: take profit at 80%; under the strike or the floor (as of the
 * close before the check), quality names keep it when they still qualify and the account is under the ceiling, else
 * roll once down and out for a credit, else close; other names (and everything once the crash switch is on) close.
 * Fills at the day's quotes: mid ± the fill share of the spread (or intrinsic + $0.05 with no quote).
 */
export function teemoManage(
  rs: Ruleset,
  fees: number,
  s: RaceState,
  L: TeemoLedger,
  date: string,
  quotes: QuoteBook,
  bars: Record<string, Bar[]>,
  spots: Record<string, number>,
  qualifies: Qualifies,
  floorOf: (b: Bar[] | undefined) => number | null,
) {
  const T = teemoState(s);
  const D = TEEMO_DEFAULTS;
  const fill = rs.ai.fillSpreadShare;
  const puts = s.options.filter((y) => y.type === "put");
  // the crash switch's second trigger: 3+ open puts under their floors on the same close
  const under = puts.filter((x) => {
    const b = bars[x.symbol];
    const f = floorOf(b);
    return f !== null && b?.length && b.at(-1)!.close < f;
  });
  if (under.length >= D.crashFloors && !T.crash) {
    T.crash = true;
    L.add("Skipped", { note: `Crash switch on: ${under.length} open puts closed under their floors (${under.map((x) => x.symbol).join(", ")}); every put closes on a break until the call is neutral or better` });
  }
  const rolls = ((s as RaceState & { rolls?: Record<string, number> }).rolls ??= {});
  const v = accountValue(s, spots);
  for (const x of puts) {
    const book = quotes[x.symbol] ?? [];
    const q = book.find((y) => Math.abs(y.strike - x.strike) < 1e-9 && y.expiry === x.expiration);
    const b = bars[x.symbol];
    const prev = b?.at(-1)?.close ?? null;
    const floor = floorOf(b);
    const mid = q ? midOf(q) : null;
    const captured = mid !== null ? 1 - mid / x.price : null;
    const brokeStrike = prev !== null && prev < x.strike;
    const brokeFloor = prev !== null && floor !== null && prev < floor;
    const takeProfit = captured !== null && captured >= D.takeProfit;
    if (!takeProfit && !brokeStrike && !brokeFloor) continue;
    const quality = !!T.quality[x.symbol];
    // the assignment choice: a quality name that still qualifies, under the ceiling, outside a crash: keep it
    if (!takeProfit && quality && !T.crash && qualifies(b, prev!) && exposure(s, spots) <= teemoCeiling(rs, T.level) * v + 1e-6) continue;
    const intrinsic = prev !== null ? Math.max(0, x.strike - prev) : 0;
    const buy = mid !== null && q!.ask !== null ? r2(mid + fill * spreadOf(q!)) : r2(intrinsic + 0.05);
    const cashOut = -buy * 100 * x.contracts - fees * x.contracts;
    const kept = (x.price - buy) * 100 * x.contracts;
    const base = { symbol: x.symbol, type: "put" as const, strike: x.strike, expiration: x.expiration, qty: x.contracts, price: buy, bid: q?.bid ?? null, ask: q?.ask ?? null, cash: cashOut, position_id: x.id };
    const why = brokeFloor ? `closed at ${r2(prev!)}, under its floor (${r2(floor!)})` : `closed at ${r2(prev!)}, under the ${x.strike} strike`;
    // quality, outside a crash, first time: roll down and out for a net credit
    let roll: OptionQuote | undefined;
    if (!takeProfit && quality && !T.crash && (rolls[x.id] ?? 0) < 1) {
      const ne = nextExpiry(book, x.expiration);
      roll = ne
        ? book
            .filter((y) => y.expiry === ne && y.strike <= x.strike + 1e-9 && (y.delta === null || Math.abs(y.delta) < D.rollDelta) && realMarket(rs.rules, y) && midOf(y) !== null && r2(midOf(y)! - fill * spreadOf(y)) - buy >= 0.01)
            .sort((a, b2) => a.strike - b2.strike)[0]
        : undefined;
    }
    s.cash += cashOut;
    s.options = s.options.filter((y) => y.id !== x.id);
    if (!roll) {
      const note = takeProfit
        ? `${pct(captured!)} of the premium captured; kept ${usd(kept)} and freed the collateral`
        : `${why}: ${T.crash ? "crash switch on, closed" : !quality ? "not a quality name, closed that day" : (rolls[x.id] ?? 0) >= 1 ? "already rolled once, closed" : "no roll down and out for a credit, closed"} (${kept >= 0 ? "kept" : "lost"} ${usd(Math.abs(kept))})`;
      delete rolls[x.id];
      L.add("Bought back", { ...base, note });
      continue;
    }
    const px = r2(midOf(roll)! - fill * spreadOf(roll));
    const id = L.id("o");
    rolls[id] = (rolls[x.id] ?? 0) + 1;
    delete rolls[x.id];
    s.options.push({ id, type: "put", symbol: x.symbol, theme: x.theme, strike: roll.strike, expiration: roll.expiry, contracts: x.contracts, price: px, opened: date, week: s.week, setup: `Rolled from ${x.strike}` });
    const cashIn = px * 100 * x.contracts - fees * x.contracts;
    s.cash += cashIn;
    L.add("Bought back", { ...base, note: `${why}: rolled down and out to ${roll.strike} for ${roll.expiry}` });
    L.add("Sold put", { symbol: x.symbol, type: "put", strike: roll.strike, expiration: roll.expiry, qty: x.contracts, price: px, bid: roll.bid, ask: roll.ask, cash: cashIn, position_id: id, note: `Roll from ${x.strike}: net credit ${usd((px - buy) * 100 * x.contracts)}${roll.delta !== null ? `, ${Math.abs(roll.delta).toFixed(2)} delta` : ""}` });
  }
}

/**
 * Speculative (non-quality) assigned shares: sold on the first green close (today's close over the one before), and
 * after a week regardless. `prevClose` is the close before today's.
 */
export function teemoSpecLots(s: RaceState, date: string, today: Record<string, number>, prevClose: (l: Lot) => number | null, sell: (l: Lot, price: number, why: string) => void) {
  const T = teemoState(s);
  for (const l of [...s.lots]) {
    if (T.quality[l.symbol] !== false || l.opened >= date) continue;
    const px = today[l.symbol];
    if (px === undefined) continue;
    const p = prevClose(l);
    const week = daysTo(l.opened, date) >= 7;
    if ((p !== null && px > p) || week) sell(l, px, week && !(p !== null && px > p) ? "Speculative name: a week since assignment, sold" : `Speculative name: first green close (${r2(px)} over ${r2(p!)}), sold`);
  }
}
