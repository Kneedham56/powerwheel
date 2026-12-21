/**
 * The US stock market's holiday calendar, worked out from the exchange's own rules (no list to refresh each year).
 *
 * Weekly options expire on the week's last trading day: Friday, or Thursday when Friday is a holiday (Good Friday, or
 * Christmas on a Friday). Everything that aims at "this week's expiry" or enters "on Monday" asks here, so a holiday
 * week is still traded. Pure functions on YYYY-MM-DD strings, no imports.
 */

/** Closures the rules can't know in advance (a national day of mourning). Add the date when one is announced. */
const EXTRA_CLOSURES = new Set<string>(["2025-01-09"]);

/** Off = every week ends on Friday, as the frozen backtest code (skynet/logic.ts) assumes. Only the parity check turns it off. */
export const calendar = { holidays: true };

const utc = (date: string) => new Date(`${date}T12:00:00Z`);
const ymd = (d: Date) => d.toISOString().slice(0, 10);
const plus = (date: string, n: number) => {
  const d = utc(date);
  d.setUTCDate(d.getUTCDate() + n);
  return ymd(d);
};
const dow = (date: string) => utc(date).getUTCDay();
const on = (y: number, m: number, d: number) => ymd(new Date(Date.UTC(y, m - 1, d, 12)));

/** The nth `weekday` of a month (n = -1: the last). */
function nth(y: number, m: number, weekday: number, n: number) {
  if (n < 0) {
    const last = ymd(new Date(Date.UTC(y, m, 0, 12)));
    return plus(last, -((dow(last) - weekday + 7) % 7));
  }
  const first = on(y, m, 1);
  return plus(first, ((weekday - dow(first) + 7) % 7) + 7 * (n - 1));
}

/** Easter Sunday (Gregorian). */
function easter(y: number) {
  const a = y % 19;
  const b = Math.floor(y / 100);
  const c = y % 100;
  const h = (19 * a + b - Math.floor(b / 4) - Math.floor((b - Math.floor((b + 8) / 25) + 1) / 3) + 15) % 30;
  const l = (32 + 2 * (b % 4) + 2 * Math.floor(c / 4) - h - (c % 4)) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const x = h + l - 7 * m + 114;
  return on(y, Math.floor(x / 31), (x % 31) + 1);
}

/** A fixed-date holiday: Saturday is observed the Friday before, Sunday the Monday after. */
const observed = (date: string) => (dow(date) === 6 ? plus(date, -1) : dow(date) === 0 ? plus(date, 1) : date);

const cache = new Map<number, Set<string>>();

/** The weekdays the market is closed in a year. */
export function marketHolidays(y: number): Set<string> {
  let s = cache.get(y);
  if (s) return s;
  const newYear = on(y, 1, 1);
  s = new Set([
    // New Year's Day on a Saturday isn't observed: the Friday before is a normal trading day
    ...(dow(newYear) === 6 ? [] : [observed(newYear)]),
    nth(y, 1, 1, 3), // Martin Luther King Jr. Day
    nth(y, 2, 1, 3), // Presidents' Day
    plus(easter(y), -2), // Good Friday
    nth(y, 5, 1, -1), // Memorial Day
    ...(y >= 2022 ? [observed(on(y, 6, 19))] : []), // Juneteenth
    observed(on(y, 7, 4)),
    nth(y, 9, 1, 1), // Labor Day
    nth(y, 11, 4, 4), // Thanksgiving
    observed(on(y, 12, 25)),
  ]);
  cache.set(y, s);
  return s;
}

export function isTradingDay(date: string) {
  const d = dow(date);
  if (d === 0 || d === 6) return false;
  return !calendar.holidays || (!marketHolidays(Number(date.slice(0, 4))).has(date) && !EXTRA_CLOSURES.has(date));
}

/** Monday of a date's calendar week (Sunday belongs to the week before it). */
export const mondayOf = (date: string) => plus(date, -((dow(date) + 6) % 7));

/** The last trading day of a date's week: the day its weekly options expire. */
export function weekExpiry(date: string) {
  let d = plus(mondayOf(date), 4);
  while (!isTradingDay(d)) d = plus(d, -1);
  return d;
}

/** The latest trading day on or before a date. */
export function lastTradingDay(date: string) {
  let d = date;
  while (!isTradingDay(d)) d = plus(d, -1);
  return d;
}

/** This week's expiry, or next week's once this one has passed. */
export function nextExpiry(date: string) {
  const e = weekExpiry(date);
  return e >= date ? e : weekExpiry(plus(date, 7));
}

/** The parts of a paper account's state that say which of its weekly runs are done. */
export interface RunState {
  current: { week: number; opened: string } | null;
  lastRun?: { kind: string; at: string } | null;
}

export interface Due {
  /** "settle first": an older week is still open; settle it with `date`, then enter */
  do: "run" | "skip" | "settle first";
  why: string;
  /** the date to put in the run's manifest */
  date: string;
}

/**
 * What a paper account's weekly runs have to do on `date`. The entry is due on the week's first trading day, and stays due
 * after it if that run was missed; the settlement is due on the week's last trading day, and after it until it's done.
 */
export function dueRuns(s: RunState, date: string): { entry: Due; settle: Due } {
  const week = mondayOf(date);
  const expiry = weekExpiry(date);
  const settled = s.lastRun?.kind === "friday" && mondayOf(s.lastRun.at.slice(0, 10)) === week;
  const openWeek = s.current ? mondayOf(s.current.opened) : null;
  const entry: Due =
    openWeek === week
      ? { do: "skip", why: "this week's entry is done", date }
      : settled
      ? { do: "skip", why: "this week is already settled", date }
      : !isTradingDay(date)
      ? { do: "skip", why: "the market is closed today: the next trading day's run makes the entry", date }
      : openWeek
      ? { do: "settle first", why: `the week of ${openWeek} was never settled`, date: weekExpiry(openWeek) }
      : { do: "run", why: `this week's options expire ${expiry}`, date };
  const settle: Due = settled
    ? { do: "skip", why: "this week is already settled", date: expiry }
    : date < expiry
    ? { do: "skip", why: `the week's last trading day is ${expiry}`, date: expiry }
    : { do: "run", why: `the week's last trading day is ${expiry}`, date: expiry };
  return { entry, settle };
}
