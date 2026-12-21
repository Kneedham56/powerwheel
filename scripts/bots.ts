/**
 * Skynet paper bots (docs/BOTS.md has the routine). Frozen Skynet rulesets trade on paper every week from live
 * Robinhood data, next to the AI-vs-Kyle race and against the same real account. Paper only: nothing here places an
 * order. Each bot is a row in `races` with its ruleset pinned (`playbook`, `ruleset`); the decisions come from
 * skynet/engine.ts, the same code the backtests run.
 *
 *   npm run bots -- init --start 2026-11-30 [--capital <usd> | --capital-matches-opponent] [--opponent Individual] [--opp-baseline <value> | --opp-from-race ai-vs-kyle]
 *   npm run bots -- status
 *   npm run bots -- symbols                             # Sunday: batches of 10 symbols for 14 months of daily bars
 *   npm run bots -- rank <sunday.json> [--dry-run]      # Sunday: features + ranking, saved to skynet_weeks
 *   npm run bots -- plan                                # Monday: what to quote (calls, spots)
 *   npm run bots -- monday <monday.json> [--dry-run]    # Monday: every bot's entry
 *   npm run bots -- wed-plan                            # Wednesday (put bots): what to quote and fetch
 *   npm run bots -- wednesday <wednesday.json> [--dry-run]  # Wednesday: take profit, stops, new puts
 *   npm run bots -- today                               # is the week's entry or settlement due today? (holiday weeks, missed runs)
 *   npm run bots -- friday-plan                         # Friday: the closes to fetch
 *   npm run bots -- friday <friday.json> [--dry-run]    # Friday: settle and score the week
 */
import "./env";
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { createAdminClient, selectAll } from "../src/lib/supabase";
import type { CandidateRow } from "../src/lib/prep";
import { finishWeek, newState, type RaceState, type RunResult, type Trade } from "../src/lib/race";
import { FUNDS, SECTOR_FUND, type Bar, type OptionQuote } from "../src/lib/rules";
import { friday as skyFriday, monday as skyMonday, regimeScale, wednesday as skyWednesday, type Regime } from "../skynet/engine";
import { holdFeatures, type HoldFeatures, type HoldInput } from "../skynet/hold";
import { PUT_FLOOR, putCandidates, putEvent, putWindow, sellsPuts, wheelLot, wheelNames, type PutWeek } from "./bots-puts";
import { longFeatures, type LongMondayInput } from "../skynet/longs";
import { ETFS, getRuleset, type Ruleset } from "../skynet/rulesets";
import { num, parseBars, parseOptions, readAnswer, type Any } from "./answers";
import { isTeemo, kyleNames, rollWindow, teemoWeek, wednesdayCall, type PrepSunday, type TeemoWeek } from "./bots-teemo";
import type { FridayDecideInput } from "../skynet/engine";
import type { WeekCallCheck } from "../src/lib/week-call";
import { midOf } from "../src/lib/rules";
import { dueRuns, isTradingDay, lastTradingDay, weekExpiry } from "../src/lib/market-days";

const db = createAdminClient();
const EO = { fees: 0.03, maxLeverage: 2 };
const MIN_DV = 1e8; // the backtests' size test: 20-day average dollar volume

/** The bots. Every bot skips ETFs (`exclude: ETFS`), as Shen does: a fund isn't a stock pick. */
const BOTS = [
  { key: "shen", name: "Shen (Skynet): picks 0.6x + calls 1%" },
  { key: "varus", name: "Varus (Skynet): picks 0.7x + calls 2.5%" },
  { key: "braum", name: "Braum (Skynet): the picks, shares only" },
  { key: "ashe", name: "Ashe (Skynet): the calls only, 3%" },
  { key: "seraphine", name: "Seraphine (Skynet): Shen + puts in earnings weeks" },
  { key: "teemo", name: "Teemo (Skynet): Kyle's merged rules" },
];


function pinned(key: string): Ruleset {
  const rs = getRuleset(key);
  const L = rs.levers ?? {};
  if (L.hold) L.hold = { ...L.hold, weekliesNow: true, exclude: ETFS };
  // at a real account size, round calls to the nearest contract (rounding down would skip most names)
  if (L.longs?.calls) L.longs = { ...L.longs, calls: { ...L.longs.calls, exclude: ETFS, round: "nearest" } };
  return { ...rs, levers: L };
}

// ---------------------------------------------------------------------------
// dates
// ---------------------------------------------------------------------------

const todayPt = () => new Date().toLocaleDateString("en-CA", { timeZone: "America/Los_Angeles" });
const addDays = (d: string, n: number) => {
  const x = new Date(`${d}T12:00:00Z`);
  x.setUTCDate(x.getUTCDate() + n);
  return x.toISOString().slice(0, 10);
};
/** Monday of a date's week (a Saturday or Sunday belongs to the next week). */
function weekOf(date: string) {
  const d = new Date(`${date}T12:00:00Z`).getUTCDay();
  return d === 0 ? addDays(date, 1) : d === 6 ? addDays(date, 2) : addDays(date, -((d + 6) % 7));
}

// ---------------------------------------------------------------------------
// database
// ---------------------------------------------------------------------------

interface Bot {
  id: string;
  slug: string;
  name: string;
  playbook: string;
  ruleset: Ruleset;
  capital: number;
  starts_on: string;
}

/**
 * The active bots. With `date`, only those that have started by that date's week (a bot created midweek, or ahead of
 * its first Monday, sits out until then); without it, every active bot (the Sunday ranking prepares for all of them).
 */
async function bots(date?: string): Promise<Bot[]> {
  const { data, error } = await db.from("races").select("id, slug, name, playbook, ruleset, capital, starts_on, retired_on").not("playbook", "is", null).is("retired_on", null).order("slug");
  if (error) throw new Error(error.message);
  const all = (data ?? []).map((r) => ({ ...r, capital: Number(r.capital) })) as Bot[];
  if (!date) return all;
  const wk = weekOf(date);
  for (const b of all.filter((x) => x.starts_on > wk)) console.log(`${b.slug}: starts the week of ${b.starts_on}; sits out this run.`);
  return all.filter((b) => b.starts_on <= wk);
}

/** The Sunday prep report's Kyle list, call and candidates for a week (null when there's none). */
async function prepSunday(weekOfDate?: string): Promise<(PrepSunday & { week_of: string }) | null> {
  let q = db.from("prep_reports").select("week_of, kyle:data->kyle, week_call:data->week_call, candidates:data->candidates").eq("kind", "sunday");
  q = weekOfDate ? q.eq("week_of", weekOfDate) : q.order("week_of", { ascending: false }).limit(1);
  const { data, error } = await q.maybeSingle();
  if (error) throw new Error(`prep report: ${error.message}`);
  return (data as (PrepSunday & { week_of: string }) | null) ?? null;
}

/** Tuesday's call from the Wednesday prep report (null when there's none). */
async function prepWednesdayCall(weekOfDate: string): Promise<WeekCallCheck | null> {
  const { data, error } = await db.from("prep_reports").select("check:data->week_call_check").eq("kind", "wednesday").eq("week_of", weekOfDate).maybeSingle();
  if (error) throw new Error(`Wednesday prep report: ${error.message}`);
  return ((data as { check?: WeekCallCheck | null } | null)?.check ?? null) as WeekCallCheck | null;
}

async function loadState(b: Bot) {
  const { data, error } = await db.from("race_state").select("state, version").eq("race_id", b.id).single();
  if (error) throw new Error(`${b.slug} state: ${error.message}`);
  return { state: data.state as RaceState, version: data.version as number };
}

async function loadTrades(b: Bot): Promise<Trade[]> {
  const rows = await selectAll<Any>((a, z) => db.from("race_trades").select("*").eq("race_id", b.id).order("id").range(a, z));
  return rows.map((r) => ({ ...r, strike: num(r.strike), qty: num(r.qty), price: num(r.price), bid: num(r.bid), ask: num(r.ask), cash: num(r.cash) })) as Trade[];
}

async function save(b: Bot, version: number, res: RunResult) {
  const { data, error } = await db.from("race_state").update({ state: res.state, version: version + 1, updated_at: new Date().toISOString() }).eq("race_id", b.id).eq("version", version).select("version");
  if (error) throw new Error(error.message);
  if (!data?.length) throw new Error(`REFUSED: ${b.slug}'s state changed since it was read (another run?). Nothing saved for it.`);
  if (res.trades.length) {
    const { error: e } = await db.from("race_trades").upsert(res.trades.map((t) => ({ ...t, race_id: b.id })), { onConflict: "race_id,id" });
    if (e) throw new Error(`${b.slug} trades: ${e.message}`);
  }
  if (res.week) {
    const row = finishWeek(res.week, await loadTrades(b));
    const { error: e } = await db.from("race_weeks").upsert({ ...row, race_id: b.id }, { onConflict: "race_id,week" });
    if (e) throw new Error(`${b.slug} week: ${e.message}`);
  }
}

/** What the Sunday ranking saves (skynet_weeks.data). Market data only. */
interface Week {
  as_of: string;
  hold: Record<string, HoldFeatures>;
  long: Record<string, Record<string, number | null>>;
  big: string[];
  dv: Record<string, number>;
  spy: number[];
  vix: number | null;
  top: { symbol: string; smooth: number | null; mom12: number | null; price: number }[];
  scanned: number;
  puts?: PutWeek;
  teemo?: TeemoWeek;
}

async function weekFor(date: string): Promise<{ week_of: string; data: Week }> {
  const wk = weekOf(date);
  const { data, error } = await db.from("skynet_weeks").select("week_of, data").eq("week_of", wk).maybeSingle();
  if (error) throw new Error(error.message);
  if (!data) throw new Error(`REFUSED: no Sunday ranking for the week of ${wk} (run the Sunday steps first).`);
  return data as { week_of: string; data: Week };
}

// ---------------------------------------------------------------------------
// files
// ---------------------------------------------------------------------------

function files(manifest: string, list?: string[]) {
  const dir = dirname(resolve(manifest));
  return (list ?? []).map((p) => resolve(dir, p)).filter((p) => existsSync(p));
}
function json<T>(manifest: string, p?: string): T | null {
  if (!p) return null;
  const f = resolve(dirname(resolve(manifest)), p);
  return existsSync(f) ? (JSON.parse(readFileSync(f, "utf8")) as T) : null;
}

// ---------------------------------------------------------------------------
// the put bots (Seraphine)
// ---------------------------------------------------------------------------

type Earn = Map<string, { date: string; timing: string | null }>;

/** get_earnings_calendar answers: symbol → its report date and timing ("am", "pm" or null). */
function readEarnings(fs: string[]): Earn {
  const earn: Earn = new Map();
  for (const f of fs) {
    const a = readAnswer(f) as Any;
    for (const r of (a?.data?.results ?? []) as Any[]) if (r.symbol && r.report?.date) earn.set(String(r.symbol), { date: String(r.report.date), timing: r.report.timing ?? null });
  }
  return earn;
}

/** Each stock's theme (sector), as the latest Sunday prep reports have it: what the backtests' sectors.json holds. */
async function sectors(): Promise<Record<string, string>> {
  const { data, error } = await db.from("prep_reports").select("week_of, candidates:data->candidates").eq("kind", "sunday").order("week_of", { ascending: false }).limit(26);
  if (error) throw new Error(error.message);
  const out: Record<string, string> = {};
  for (const r of (data ?? []) as Any[]) for (const c of (r.candidates ?? []) as Any[]) if (c.symbol && !(c.symbol in out) && !FUNDS[c.symbol] && SECTOR_FUND[c.theme]) out[c.symbol] = c.theme;
  return out;
}

// ---------------------------------------------------------------------------
// Sunday
// ---------------------------------------------------------------------------

/**
 * The universe: every stock (no ETFs) that traded $100M+ a day at some point in 2025 and was still trading at the
 * year's end (676 names, from Skynet's data; scripts/bots-universe.json). The Robinhood scanner can't be used: its
 * preview caps answers at 200 rows and ignored every filter tried. Each Sunday the live bars set the real size test
 * (20-day dollar volume, $100M+). Refresh the list once a year from Skynet's data (data/skynet/live/universe.mjs).
 */
const UNIVERSE: string[] = JSON.parse(readFileSync(resolve(__dirname, "bots-universe.json"), "utf8"));

async function cmdSymbols() {
  // the sector funds too: Seraphine's report reads their rotation quadrants; and Kyle's names from this week's Sunday
  // prep report when a Teemo bot runs (its floors and never-sell check read their bars)
  const teemo = (await bots()).some((b) => isTeemo(b.ruleset)) ? kyleNames(await prepSunday(weekOf(todayPt()))) : [];
  const syms = [...new Set(["SPY", ...UNIVERSE, ...Object.keys(FUNDS), ...teemo])].sort();
  const start = addDays(todayPt(), -430);
  const batches: string[][] = [];
  for (let i = 0; i < syms.length; i += 10) batches.push(syms.slice(i, i + 10));
  console.log(JSON.stringify({ symbols: syms.length, interval: "day", start_time: `${start}T00:00:00Z`, batches }, null, 1));
}

/** Daily bars with volume, from get_equity_historicals answers (parseBars without volume, plus it). */
function barsWithVolume(fs: string[]) {
  const vol: Record<string, Map<string, number>> = {};
  for (const f of fs) {
    const a = readAnswer(f) as Any;
    for (const r of (a?.data?.results ?? a?.results ?? []) as Any[]) {
      if (!r.symbol) continue;
      const m = (vol[r.symbol] ??= new Map());
      for (const b of r.bars ?? []) {
        const v = num(b.volume);
        if (v !== null && !b.interpolated) m.set(String(b.begins_at).slice(0, 10), v);
      }
    }
  }
  return vol;
}

async function cmdRank(path: string, dryRun: boolean) {
  const m = JSON.parse(readFileSync(path, "utf8")) as { run_date?: string; through?: string; daily?: string[]; vix?: string; earnings?: string[] };
  const runDate = m.run_date ?? todayPt();
  const daily = files(path, m.daily);
  let bars = parseBars(daily);
  if (m.through) bars = Object.fromEntries(Object.entries(bars).map(([s, b]) => [s, b.filter((x) => x.date <= m.through!)]));
  const vol = barsWithVolume(daily);
  const vixBars = m.vix ? parseBars(files(path, [m.vix]), true).VIX ?? [] : [];
  const spy = bars.SPY;
  if (!spy?.length) throw new Error("no SPY bars");
  const asOf = spy.at(-1)!.date;
  const rules = getRuleset("shen").rules;
  const vix = vixBars.at(-1)?.close ?? null;
  const hold: Week["hold"] = {};
  const long: Week["long"] = {};
  const dv: Record<string, number> = {};
  const missing = UNIVERSE.filter((s) => !bars[s]);
  for (const sym of UNIVERSE) {
    const b = bars[sym];
    if (!b || b.length < 200 || b.at(-1)!.date < addDays(asOf, -5)) continue; // too short, or stale
    const last20 = b.slice(-20);
    dv[sym] = last20.reduce((a, x) => a + x.close * (vol[sym]?.get(x.date) ?? 0), 0) / last20.length;
    hold[sym] = holdFeatures(sym, b, spy, runDate);
    const f = longFeatures(rules, sym, b, spy, runDate, { iv: null, ivRank: null, termRatio: null }, undefined, vix);
    if (f) long[sym] = f;
  }
  const big = Object.keys(hold).filter((s) => dv[s] >= MIN_DV).sort();
  // the preview ranking: smooth + mom12, stocks only, no ETFs
  const pool = big.filter((s) => !ETFS.includes(s) && !(s in FUNDS) && hold[s].smooth !== null && hold[s].mom12 !== null);
  const rank = (k: "smooth" | "mom12") => new Map([...pool].sort((a, b) => hold[b][k]! - hold[a][k]!).map((s, i) => [s, i]));
  const rs = rank("smooth");
  const rm = rank("mom12");
  const order = [...pool].sort((a, b) => rs.get(a)! + rm.get(a)! - (rs.get(b)! + rm.get(b)!));
  const top = order.slice(0, 30).map((s) => ({ symbol: s, smooth: hold[s].smooth, mom12: hold[s].mom12, price: hold[s].price ?? bars[s].at(-1)!.close }));
  const data: Week = { as_of: asOf, hold, long, big, dv, spy: spy.slice(-260).map((x) => x.close), vix, top, scanned: UNIVERSE.length - missing.length };
  const wk = weekOf(runDate);
  // the put bots' list: this week's earnings names that pass the size test, with their bars (see PutWeek)
  const earnFiles = files(path, m.earnings);
  if (earnFiles.length) {
    const earn = readEarnings(earnFiles);
    const fri = weekExpiry(wk);
    const events = big
      .filter((s) => !ETFS.includes(s) && !(s in FUNDS) && earn.has(s) && putEvent(earn.get(s)!, wk, fri))
      .map((s) => ({ symbol: s, ...earn.get(s)! }));
    const held = new Set<string>();
    for (const b of await bots()) if (sellsPuts(b.ruleset)) for (const s of wheelNames((await loadState(b)).state)) held.add(s);
    const keep = [...new Set(["SPY", ...Object.keys(FUNDS), ...events.map((e) => e.symbol), ...held])].filter((s) => bars[s]?.length);
    data.puts = { events, bars: Object.fromEntries(keep.map((s) => [s, bars[s].slice(-260)])) };
    const nf = Object.keys(FUNDS).filter((s) => bars[s]?.length).length;
    console.log(`Put bots: ${events.length} names report earnings this week: ${events.map((e) => e.symbol).join(", ") || "none"}. Sector funds with bars: ${nf} of ${Object.keys(FUNDS).length}.`);
    if (nf < Object.keys(FUNDS).length) console.log("! some sector funds have no bars (their rotation quadrant is unranked)");
  } else console.log("No earnings calendar given: the put bots sell no puts this week.");
  // Teemo: Kyle's list and the week's call from this week's Sunday prep report (see scripts/bots-teemo.ts)
  if ((await bots()).some((b) => isTeemo(b.ruleset))) {
    const prep = await prepSunday(wk);
    data.teemo = teemoWeek(prep, bars);
    const t = data.teemo;
    if (!prep) console.log(`! Teemo: no Sunday prep report for the week of ${wk}: no puts this week (run the prep first, then rank again).`);
    else {
      console.log(`Teemo: the call is ${t.call ?? "missing (neutral stands in)"}${t.call_as_of ? ` (closes through ${t.call_as_of})` : ""}; ${t.candidates.length} names from Kyle's list (${t.kyle_version ?? "no list"}): ${t.candidates.map((c) => `${c.symbol}${c.teemo.quality ? "*" : ""}`).join(", ") || "none"} (* quality)`);
      if (t.dropped.length) console.log(`  left out (funds, no bars, or in the never-sell zone): ${t.dropped.join(", ")}`);
    }
  }
  console.log(`Week of ${wk} (closes through ${asOf}): ${UNIVERSE.length - missing.length} of ${UNIVERSE.length} names have bars, ${Object.keys(hold).length} with a year of them, ${big.length} pass the $100M/day size test. VIX ${vix ?? "?"}.`);
  if (missing.length > UNIVERSE.length * 0.05) console.log(`! ${missing.length} names have no bars (a batch missing?): ${missing.slice(0, 20).join(", ")}${missing.length > 20 ? " …" : ""}`);
  console.log(`Top 10 by steady up weeks + 12-month momentum: ${top.slice(0, 10).map((t) => t.symbol).join(", ")}`);
  if (dryRun) return console.log("dry run: nothing saved");
  const { error } = await db.from("skynet_weeks").upsert({ week_of: wk, as_of: asOf, data }, { onConflict: "week_of" });
  if (error) throw new Error(error.message);
  console.log("saved");
}

// ---------------------------------------------------------------------------
// Monday
// ---------------------------------------------------------------------------

/** The names a bot could buy calls on this week, in ranking order: the top of the ranking for the call books. */
const CALL_DEPTH = 15;

/** Which of the week's runs are due, so a holiday or a missed run never costs a week. One bot that still needs a run makes it due. */
async function cmdToday(date: string) {
  const each: ({ bot: string } & ReturnType<typeof dueRuns>)[] = [];
  for (const b of await bots(date)) each.push({ bot: b.playbook, ...dueRuns((await loadState(b)).state, date) });
  const pick = (k: "entry" | "settle") => {
    const due = each.find((e) => e[k].do === "settle first") ?? each.find((e) => e[k].do === "run") ?? each[0];
    return due ? { ...due[k], bots: each.filter((e) => e[k].do === due[k].do).map((e) => e.bot) } : null;
  };
  console.log(JSON.stringify({ today: date, trading_day: isTradingDay(date), expiry: weekExpiry(weekOf(date)), entry: pick("entry"), settle: pick("settle") }, null, 2));
}

async function cmdPlan(date: string) {
  const { week_of, data } = await weekFor(date);
  const bs = await bots(date);
  const friday = weekExpiry(week_of); // Thursday when Friday is a holiday
  const nextFriday = weekExpiry(addDays(week_of, 7));
  const held = new Set<string>();
  const covered: { symbol: string; min_strike: number; max_strike: number }[] = [];
  const putNames = new Set<string>();
  for (const b of bs) {
    const { state } = await loadState(b);
    for (const l of state.lots) held.add(l.symbol);
    if (!sellsPuts(b.ruleset)) continue;
    for (const s of wheelNames(state)) putNames.add(s);
    // covered calls on assigned shares (the wheel's), at or above cost
    if (b.ruleset.ai.coveredCall.use)
      for (const l of state.lots.filter(wheelLot)) covered.push({ symbol: l.symbol, min_strike: +Math.max(l.cost, l.mark).toFixed(2), max_strike: +(Math.max(l.cost, l.mark) * 1.2).toFixed(2) });
  }
  for (const e of data.puts?.events ?? []) putNames.add(e.symbol);
  // Teemo's names: Kyle's list from the Sunday prep report (saved by the ranking)
  const teemoNames = bs.some((b) => isTeemo(b.ruleset)) ? (data.teemo?.candidates ?? []) : [];
  for (const c of teemoNames) putNames.add(c.symbol);
  const callNames = data.top.slice(0, CALL_DEPTH);
  const spots = [...new Set([...held, ...putNames, "SPY", ...data.top.map((t) => t.symbol)])].sort();
  const close = (s: string) => data.puts?.bars[s]?.at(-1)?.close ?? teemoNames.find((c) => c.symbol === s)?.last ?? data.top.find((t) => t.symbol === s)?.price ?? null;
  const anyPuts = bs.some((b) => sellsPuts(b.ruleset));
  console.log(JSON.stringify({
    week_of,
    expiry: friday,
    next_expiry: nextFriday,
    spots: { symbols: spots, why: "live prices: the share books buy and mark at these; get_equity_quotes, save {SYM: last_trade_price}" },
    calls: callNames.map((t) => ({ symbol: t.symbol, close: t.price, this_week: { expiry: friday, min_strike: +(t.price * 0.99).toFixed(2), max_strike: +(t.price * 1.15).toFixed(2), note: "every strike in the window, or up to 10 nearest 0.3 delta" }, next_week_atm: { expiry: nextFriday, strike_near: t.price } })),
    ...(anyPuts
      ? {
          puts: [...putNames].sort().filter((s) => close(s) !== null).map((s) => putWindow(s, close(s)!, friday)),
          covered_calls: covered.length ? { expiry: friday, names: covered, note: "call quotes for assigned shares: put them in calls.json with the rest" } : undefined,
          puts_note: data.puts
            ? "Seraphine's names: this week's earnings reports (from Sunday) and what she holds. Save every row in one puts.json, the same shape as calls.json, and list it in monday.json's puts."
            : "No Sunday earnings list this week (Sunday ran without the calendar): Seraphine sells no puts.",
          teemo_note: teemoNames.length
            ? `Teemo's ${teemoNames.length} names (Kyle's list) are in puts too, the same windows. The week's call: ${data.teemo?.call ?? "missing"}.`
            : bs.some((b) => isTeemo(b.ruleset))
            ? "Teemo has no names this week (no Sunday prep report, or Sunday ranked before it): it sells no puts."
            : undefined,
        }
      : {}),
    earnings: "get_earnings_calendar (days 7): names reporting before the calls expire are skipped. Save the answer and list it in monday.json's earnings.",
    note: "expiry is the week's last trading day (Thursday when Friday is a holiday). If a name has no contracts then, use its last expiry this week. Next week's at-the-money call is a fallback event-week test when no calendar is given.",
  }, null, 2));
}

/** This week's ATM call IV ÷ next week's, from the quotes (the event-week test). */
function termRatio(rows: OptionQuote[], spot: number, expiry: string) {
  const atm = (e: string) => {
    const xs = rows.filter((q) => q.expiry === e && q.iv);
    if (!xs.length) return null;
    return xs.reduce((a, b) => (Math.abs(b.strike - spot) < Math.abs(a.strike - spot) ? b : a)).iv ?? null;
  };
  const exps = [...new Set(rows.map((q) => q.expiry))].sort();
  const next = exps.find((e) => e > expiry);
  const a = atm(expiry);
  const b = next ? atm(next) : null;
  return a && b ? a / b : null;
}

async function cmdMonday(path: string, dryRun: boolean) {
  const m = JSON.parse(readFileSync(path, "utf8")) as { date?: string; calls?: string[]; puts?: string[]; spots?: string; earnings?: string[] };
  const date = m.date ?? todayPt();
  const { week_of, data } = await weekFor(date);
  const spots = json<Record<string, number>>(path, m.spots) ?? {};
  const calls = files(path, m.calls).length ? parseOptions(files(path, m.calls), "call") : {};
  const puts = files(path, m.puts).length ? parseOptions(files(path, m.puts), "put") : {};
  if (!isTradingDay(date)) throw new Error(`REFUSED: the market is closed on ${date}. Nothing saved.`);
  const friday = weekExpiry(week_of);
  const expiryOf = (sym: string) => [...new Set((calls[sym] ?? []).map((q) => q.expiry))].sort().filter((e) => e >= date && e <= friday).at(-1);
  const callExpiry = Object.keys(calls).map(expiryOf).filter(Boolean).sort().at(-1) ?? friday;
  // by the week's Monday, so a Tuesday entry (a Monday holiday) keeps the month's and quarter's review
  const monthly = week_of.slice(0, 7) !== addDays(week_of, -7).slice(0, 7);
  const mo = Number(week_of.slice(5, 7));
  // the regime reads closes through Friday (the last close before Monday's run), as in the backtests
  const g: Regime = { spy: data.spy, vix: data.vix, px: spots.SPY ? { SPY: spots.SPY } : {} };
  // The event-week test. The backtests skip a name when this week's ATM IV is over 1.05x next week's (term), a stand-in
  // for "it reports earnings this week". Live, Robinhood's IVs on a Monday don't sit on the same scale as the
  // backtests' vendor IVs on a Friday, so when the earnings calendar is given the bots use it directly: a name that
  // reports between Monday and the call's expiry is skipped (a Monday-morning report has already happened: kept).
  // term is set to 2 (skip) or 1 (keep); the IV ratio is printed beside it.
  const earn = readEarnings(files(path, m.earnings));
  const useCalendar = files(path, m.earnings).length > 0;
  const feats: Record<string, Record<string, number | null>> = {};
  for (const sym of Object.keys(calls)) {
    if (!data.long[sym] || spots[sym] === undefined) continue;
    const exp = expiryOf(sym) ?? callExpiry;
    const ratio = termRatio(calls[sym], spots[sym], exp);
    const e = earn.get(sym);
    const event = !!e && e.date <= exp && (e.date > date || (e.date === date && e.timing !== "am"));
    const term = useCalendar ? (event ? 2 : 1) : ratio;
    feats[sym] = { ...data.long[sym], term };
    console.log(`  ${sym}: ${useCalendar ? (event ? `earnings ${e!.date}${e!.timing ? ` ${e!.timing}` : ""}: skip` : "no earnings this week") : "no calendar given"}; IV ratio ${ratio?.toFixed(2) ?? "?"}`);
  }
  const all = await bots(date);
  const secs = all.some((b) => sellsPuts(b.ruleset) && !isTeemo(b.ruleset)) && data.puts ? await sectors() : {};
  const saved: Record<string, CandidateRow[]> = {};
  for (const b of all) {
    const rs = b.ruleset;
    const { state, version } = await loadState(b);
    if (state.current) {
      console.log(`${b.slug}: REFUSED, week ${state.current.week} is still open (Friday didn't run). Nothing done.`);
      continue;
    }
    // Teemo: Kyle's list and the week's call from Sunday's prep report (scripts/bots-teemo.ts)
    const teemo = isTeemo(rs);
    if (teemo) {
      const t = data.teemo;
      console.log(`\n${b.name}: ${t ? `the call is ${t.call ?? "missing (neutral stands in)"}; ${t.candidates.length} names from Kyle's list` : "no Teemo list in Sunday's ranking: no puts this week"}`);
      if (t?.candidates.length && !Object.keys(puts).length) console.log("  ! no put quotes given");
    }
    // the put bots: Skynet's report over this week's earnings names (see putCandidates)
    const cands = teemo ? (data.teemo?.candidates ?? []) : sellsPuts(rs) ? putCandidates(rs, data.puts, data.dv, MIN_DV, week_of, puts, secs, spots, wheelNames(state), date) : [];
    if (sellsPuts(rs) && !teemo) {
      saved[b.playbook] = cands;
      const ok = cands.filter((c) => c.eligible);
      console.log(`\n${b.name}: ${data.puts ? `${ok.length} put candidates of ${cands.length}: ${ok.map((c) => `${c.symbol} (score ${c.score})`).join(", ") || "none"}` : "no Sunday earnings list: no puts this week"}`);
      for (const c of cands.filter((x) => !x.eligible)) console.log(`  ${c.symbol}: not a pick (${[c.put_call, ...c.flags].join("; ")})`);
      if (data.puts && !Object.keys(puts).length) console.log("  ! no put quotes given");
    }
    const hold: HoldInput | undefined = rs.levers?.hold
      ? {
          feats: data.hold,
          px: spots,
          funds: Object.keys(FUNDS),
          big: data.big.filter((s) => spots[s] !== undefined || state.lots.some((l) => l.symbol === s)),
          weeklies: data.big,
          dv: data.dv,
          stale: [...new Set(state.lots.map((l) => l.symbol))].filter((s) => !data.hold[s] && spots[s] === undefined),
          riskOn: regimeScale(rs, g) >= 1,
          first: state.week === 0,
          reviews: { weekly: true, monthly, quarterly: monthly && mo % 3 === 1, yearly: monthly && mo === 1 },
        } as HoldInput
      : undefined;
    const longs: LongMondayInput | undefined = rs.levers?.longs
      ? { feats, big: Object.keys(feats), funds: Object.keys(FUNDS), expiry: callExpiry, books: (sym, type) => (type === "call" ? (calls[sym] ?? []) : []), spots, riskOn: regimeScale(rs, g) >= 1 }
      : undefined;
    const gb: Regime = teemo ? { ...g, call: data.teemo?.call ?? null } : g;
    const res = skyMonday(rs, EO, state, { date, expiry: callExpiry, candidates: cands, quotes: { puts: sellsPuts(rs) ? puts : {}, calls: sellsPuts(rs) ? calls : {} }, spots, hold, longs }, gb);
    const bought = res.trades.filter((t) => t.action !== "Skipped");
    console.log(`\n${b.name}: ${bought.length} trades`);
    for (const t of bought) console.log(`  ${t.action} ${t.symbol} ${t.type === "shares" ? "" : `${t.strike} ${t.type} ${t.expiration} `}x${t.qty} @ ${t.price}  ${t.note ?? ""}`.trimEnd());
    if (!dryRun) await save(b, version, res);
  }
  // Wednesday reuses Monday's report (the backtests trade one Sunday report all week)
  if (!dryRun && data.puts && Object.keys(saved).length) {
    const { error } = await db.from("skynet_weeks").update({ data: { ...data, puts: { ...data.puts, candidates: { ...data.puts.candidates, ...saved } } } }).eq("week_of", week_of);
    if (error) throw new Error(`saving the put report: ${error.message}`);
  }
  console.log(dryRun ? "\ndry run: nothing saved" : "\nsaved");
}

// ---------------------------------------------------------------------------
// Wednesday (the put bots)
// ---------------------------------------------------------------------------

async function putBots(date: string) {
  return (await bots(date)).filter((b) => sellsPuts(b.ruleset));
}

/** Teemo's floors, trend checks and share stops read about a year of closes (the backtests' 260 bars). */
const TEEMO_BARS_DAYS = 400;

async function cmdWedPlan(date: string) {
  const { week_of, data } = await weekFor(date);
  const open: { symbol: string; strike: number; expiry: string }[] = [];
  const calls: { symbol: string; strike: number; expiry: string }[] = [];
  const quote = new Map<string, number>();
  const bars = new Set<string>();
  const spots = new Set<string>(["SPY"]);
  let expiry = weekExpiry(week_of);
  const rolls: ReturnType<typeof rollWindow>[] = [];
  let teemo = false;
  for (const b of await putBots(date)) {
    const { state } = await loadState(b);
    if (!state.current) continue;
    expiry = state.current.expiry;
    for (const o of state.options) (o.type === "put" ? open : calls).push({ symbol: o.symbol, strike: o.strike, expiry: o.expiration });
    // Teemo rolls a broken quality put down and out: next week's strikes for each open put
    if (isTeemo(b.ruleset)) {
      teemo = true;
      for (const o of state.options.filter((x) => x.type === "put")) rolls.push(rollWindow(o));
      bars.add("SPY");
    }
    for (const l of state.lots) spots.add(l.symbol);
    for (const s of wheelNames(state)) bars.add(s);
    const held = new Set(state.options.filter((o) => o.type === "put").map((o) => o.symbol));
    for (const c of data.puts?.candidates?.[b.playbook] ?? []) if (c.eligible && !held.has(c.symbol)) quote.set(c.symbol, c.last);
  }
  for (const o of open) spots.add(o.symbol);
  for (const s of quote.keys()) spots.add(s);
  console.log(
    JSON.stringify(
      {
        week_of,
        expiry,
        open_puts: { rows: open, why: "re-quote each at its own strike and expiry (take profit at 70%, closes below the floor)" },
        new_puts: [...quote].map(([s, px]) => ({ symbol: s, close: px, this_week: { expiry, min_strike: +(px * PUT_FLOOR).toFixed(2), max_strike: +px.toFixed(2) } })),
        ...(rolls.length ? { roll_puts: { rows: rolls, why: "Teemo: next week's put strikes for each open put (a broken quality put rolls down and out for a credit); add them to puts.json" } } : {}),
        covered_calls: { rows: calls, why: "re-quote each (a stopped-out lot buys its call back first)" },
        daily_bars: {
          symbols: [...bars].sort(),
          interval: "day",
          start_time: `${addDays(date, teemo ? -TEEMO_BARS_DAYS : -45)}T00:00:00Z`,
          why: teemo ? "closes through yesterday: floors, trend checks (a year of them) and share stops; SPY for the trend test" : "closes through yesterday: the floor stop for assigned shares and open puts",
        },
        spots: { symbols: [...spots].sort(), why: "get_equity_quotes, save {SYM: last_trade_price}" },
        note: "Save the puts (open + new) in one puts.json and the calls in calls.json, the same shape as Monday's.",
      },
      null,
      2,
    ),
  );
}

async function cmdWednesday(path: string, dryRun: boolean) {
  const m = JSON.parse(readFileSync(path, "utf8")) as { date?: string; puts?: string[]; calls?: string[]; spots?: string; daily?: string[] };
  const date = m.date ?? todayPt();
  const { week_of, data } = await weekFor(date);
  const spots = json<Record<string, number>>(path, m.spots) ?? {};
  const puts = files(path, m.puts).length ? parseOptions(files(path, m.puts), "put") : {};
  const calls = files(path, m.calls).length ? parseOptions(files(path, m.calls), "call") : {};
  // floors use closes through yesterday, as the race does
  const raw = files(path, m.daily).length ? parseBars(files(path, m.daily)) : {};
  const bars = Object.fromEntries(Object.entries(raw).map(([s, b]) => [s, b.filter((x) => x.date < date)]));
  const g: Regime = { spy: data.spy, vix: data.vix, px: spots.SPY ? { SPY: spots.SPY } : {} };
  const bs = await putBots(date);
  // Teemo: the call redone on Tuesday's close (the Wednesday prep report), else Sunday's
  const wCall = bs.some((b) => isTeemo(b.ruleset)) ? wednesdayCall(await prepWednesdayCall(week_of), data.teemo?.call ?? null) : null;
  for (const b of bs) {
    const { state, version } = await loadState(b);
    if (!state.current) {
      console.log(`${b.slug}: no week open (Monday skipped); nothing to do.`);
      continue;
    }
    if (state.lastRun?.kind === "wednesday" && state.lastRun.week === state.current.week) {
      console.log(`${b.slug}: REFUSED, Wednesday already ran for week ${state.current.week}.`);
      continue;
    }
    const teemo = isTeemo(b.ruleset);
    const cands = teemo ? (data.teemo?.candidates ?? []) : (data.puts?.candidates?.[b.playbook] ?? []);
    const gb: Regime = teemo ? { ...g, call: wCall?.level ?? null } : g;
    if (teemo && !bars.SPY?.length) console.log(`  ! ${b.slug}: no SPY bars given: every trend check fails, so a broken put closes instead of being kept`);
    const res = skyWednesday(b.ruleset, EO, state, { date, candidates: cands, quotes: { puts, calls }, spots, bars, ...(teemo ? { spy: bars.SPY ?? [] } : {}) }, gb);
    const done = res.trades.filter((t) => t.action !== "Skipped");
    console.log(`\n${b.name} (week of ${week_of}): ${done.length} trades${teemo ? `; the call: ${wCall?.level ?? "missing (neutral stands in)"}, from ${wCall?.from}` : ""}`);
    for (const t of done) console.log(`  ${t.action} ${t.symbol} ${t.type === "shares" ? "" : `${t.strike} ${t.type} ${t.expiration} `}x${t.qty} @ ${t.price}  ${t.note ?? ""}`.trimEnd());
    if (!dryRun) await save(b, version, res);
  }
  console.log(dryRun ? "\ndry run: nothing saved" : "\nsaved");
}

// ---------------------------------------------------------------------------
// Friday
// ---------------------------------------------------------------------------

interface LongPos {
  symbol: string;
  expiry: string;
}

/** A bot whose ruleset runs the Friday decide rule (Teemo): it rolls or closes puts in the money instead of taking every assignment. */
const decides = (rs: Ruleset) => !!rs.levers?.fridayDecide;

async function cmdFridayPlan(day: string) {
  const date = lastTradingDay(day); // a holiday Friday settles as Thursday
  const syms = new Set<string>();
  const expiring: ReturnType<typeof rollWindow>[] = [];
  const later: { symbol: string; strike: number; expiry: string }[] = [];
  let decide = false;
  for (const b of await bots(date)) {
    const { state } = await loadState(b);
    for (const l of state.lots) syms.add(l.symbol);
    for (const o of state.options) syms.add(o.symbol);
    for (const p of ((state as RaceState & { longs?: LongPos[] }).longs ?? [])) syms.add(p.symbol);
    if (!decides(b.ruleset)) continue;
    decide = true;
    syms.add("SPY");
    for (const o of state.options.filter((x) => x.type === "put")) {
      if (o.expiration <= date) expiring.push(rollWindow(o));
      else later.push({ symbol: o.symbol, strike: o.strike, expiry: o.expiration });
    }
  }
  // 45 days: the put bots' floor stop on assigned shares needs a month of closes; the decide rule's trend test a year
  console.log(
    JSON.stringify(
      {
        date,
        daily_bars: {
          symbols: [...syms].sort(),
          interval: "day",
          start_time: `${addDays(date, decide ? -TEEMO_BARS_DAYS : -45)}T00:00:00Z`,
          why: "official closes: options settle (puts assigned, calls called away or worth their intrinsic value) and the share books are marked at them",
        },
        ...(expiring.length || later.length
          ? {
              puts: {
                expiring: expiring.length ? { rows: expiring, why: "Teemo's decide rule: for a put whose stock closed under its strike, quote it at its own strike and expiry, and next week's strikes in the window (skip the ones that closed above the strike)" } : undefined,
                open_past_friday: later.length ? { rows: later, why: "Teemo's rolled puts: quote each at its own strike and expiry (the week marks them at mid)" } : undefined,
                note: "save every row in one puts.json (the same shape as Monday's) and list it in friday.json's puts",
              },
            }
          : {}),
        opponent: "the same opponent value as the AI-vs-Kyle race (get_portfolio total_value, pending_deposits, flows)",
      },
      null,
      2,
    ),
  );
}

/** The Friday decide rule's inputs (backtest.ts fridayInputs, from the routine's files): bars through today's close, today's and next week's put quotes. */
function decideInput(date: string, bars: Record<string, Bar[]>, puts: Record<string, OptionQuote[]>): FridayDecideInput {
  const next = [...new Set(Object.values(puts).flat().map((q) => q.expiry))].filter((e) => e > date && e <= addDays(date, 10)).sort()[0] ?? weekExpiry(addDays(date, 7));
  const today: Record<string, OptionQuote[]> = {};
  const nextBook: Record<string, OptionQuote[]> = {};
  for (const [s, rows] of Object.entries(puts)) {
    today[s] = rows.filter((q) => q.expiry <= date);
    nextBook[s] = rows.filter((q) => q.expiry === next);
  }
  return { bars, spy: bars.SPY ?? [], today: { puts: today, calls: {} }, next: { expiry: next, puts: nextBook, calls: {} } };
}

/** Friday's value per share of each option that stays open past today (mid; intrinsic without a quote), as the backtests mark them. */
function marksFor(state: RaceState, date: string, puts: Record<string, OptionQuote[]>, closes: Record<string, number>) {
  const m: Record<string, number> = {};
  for (const x of state.options) {
    if (x.expiration <= date || x.type !== "put") continue;
    const q = puts[x.symbol]?.find((y) => y.expiry === x.expiration && Math.abs(y.strike - x.strike) < 1e-9);
    const mid = q ? midOf(q) : null;
    if (mid !== null) m[x.id] = mid;
    else if (closes[x.symbol] !== undefined) m[x.id] = Math.max(0, x.strike - closes[x.symbol]);
  }
  return m;
}

async function cmdFriday(path: string, dryRun: boolean) {
  const m = JSON.parse(readFileSync(path, "utf8")) as { date?: string; daily?: string[]; spots?: string; puts?: string[]; opp?: { value: number; flows?: number; pending?: number } | null; tbill?: number };
  const date = lastTradingDay(m.date ?? todayPt()); // a holiday Friday settles as Thursday, at Thursday's closes
  const all = files(path, m.daily).length ? parseBars(files(path, m.daily)) : {};
  const bars = Object.fromEntries(Object.entries(all).map(([s, b]) => [s, b.filter((x) => x.date <= date)]));
  const spots = json<Record<string, number>>(path, m.spots) ?? {};
  const puts = files(path, m.puts).length ? parseOptions(files(path, m.puts), "put") : {};
  for (const b of await bots(date)) {
    const { state, version } = await loadState(b);
    if (dueRuns(state, date).settle.why.includes("already")) {
      console.log(`${b.slug}: REFUSED, the week of ${weekOf(date)} is already settled.`);
      continue;
    }
    const closes: Record<string, number> = {};
    const provisional: string[] = [];
    const syms = [...state.lots.map((l) => l.symbol), ...state.options.map((o) => o.symbol), ...((state as RaceState & { longs?: LongPos[] }).longs ?? []).map((p) => p.symbol)];
    for (const s of new Set(syms)) {
      const c = (bars[s] as Bar[] | undefined)?.find((x) => x.date === date)?.close;
      if (c !== undefined) closes[s] = c;
      else if (spots[s] !== undefined) {
        closes[s] = spots[s];
        provisional.push(s);
      }
    }
    // a week of T-bill interest on positive cash (as the backtests credit it), if the rate was given
    let st = state;
    if (m.tbill && state.cash > 0) st = { ...state, cash: state.cash * (1 + (m.tbill / 100) * (7 / 365)) };
    // Teemo: the decide rule (roll or close a put in the money) and marks for puts that stay open past today
    const dec = decides(b.ruleset);
    if (dec && state.options.some((x) => x.type === "put" && x.expiration <= date && closes[x.symbol] !== undefined && closes[x.symbol] < x.strike) && !Object.keys(puts).length)
      console.log(`  ! ${b.slug}: a put closed under its strike and no put quotes were given: it's bought back at intrinsic + $0.05 (no roll)`);
    const res = skyFriday(b.ruleset, EO, st, {
      date,
      closes,
      bars,
      opp: m.opp ? { value: m.opp.value, flows: m.opp.flows ?? 0, pending: m.opp.pending } : null,
      ...(dec ? { decide: decideInput(date, bars, puts), marks: marksFor(st, date, puts, closes) } : {}),
    });
    if (provisional.length) res.week.note = `${res.week.note} Provisional close (last trade) for ${provisional.join(", ")}.`.trim();
    const w = res.week;
    console.log(`${b.name}: week ${w.week} ${(Number(w.ai_week_return ?? 0) * 100).toFixed(2)}%, total ${(w.ai_return * 100).toFixed(2)}%, max drawdown ${(w.ai_max_drawdown * 100).toFixed(1)}%${w.note ? `. ${w.note}` : ""}`);
    if (!dryRun) await save(b, version, res);
  }
  console.log(dryRun ? "dry run: nothing saved" : "saved");
}

// ---------------------------------------------------------------------------
// setup
// ---------------------------------------------------------------------------

async function cmdInit(args: Record<string, string>) {
  let capital = Number(args.capital ?? 140000);
  const start = args.start;
  if (!start) throw new Error("init needs --start <Monday>");
  let oppId: string | null = null;
  if (args.opponent) {
    const { data, error } = await db.from("accounts").select("id").eq("name", args.opponent).single();
    if (error) throw new Error(`account "${args.opponent}": ${error.message}`);
    oppId = data.id;
  }
  let baseline = args["opp-baseline"] ? Number(args["opp-baseline"]) : null;
  if (args["opp-from-race"]) {
    // the opponent's value at the last Friday, as another race last recorded it (so it never has to be typed)
    const { data: r, error } = await db.from("races").select("id, opponent_account_id").eq("slug", args["opp-from-race"]).single();
    if (error) throw new Error(`race "${args["opp-from-race"]}": ${error.message}`);
    const { data: st } = await db.from("race_state").select("state").eq("race_id", r.id).single();
    baseline = (st?.state as RaceState | undefined)?.opp.lastValue ?? null;
    oppId ??= r.opponent_account_id;
    console.log(`opponent baseline: the last Friday value from ${args["opp-from-race"]}`);
  }
  // --capital-matches-opponent: the bots start with the opponent's own account value, so the race is like for like
  if (process.argv.includes("--capital-matches-opponent")) {
    if (!baseline) throw new Error("--capital-matches-opponent needs the opponent's value (--opp-baseline or --opp-from-race)");
    capital = Math.round(baseline);
    console.log("capital: the opponent's account value");
  }
  for (const bot of BOTS) {
    const slug = `skynet-${bot.key}`;
    const { data: have } = await db.from("races").select("id").eq("slug", slug).maybeSingle();
    if (have) {
      console.log(`${slug} exists; skipped`);
      continue;
    }
    const rs = pinned(bot.key);
    const { data: race, error } = await db.from("races").insert({ slug, name: bot.name, starts_on: start, capital, opponent_account_id: oppId, opponent_baseline: baseline, playbook: bot.key, ruleset: rs }).select("id").single();
    if (error) throw new Error(error.message);
    const { error: e } = await db.from("race_state").insert({ race_id: race.id, state: newState(capital, start, baseline) });
    if (e) throw new Error(e.message);
    console.log(`created ${slug} (${rs.name}) starting ${start}`);
  }
}

async function cmdStatus() {
  for (const b of await bots()) {
    const { state, version } = await loadState(b);
    const weeks = await selectAll<Any>((a, z) => db.from("race_weeks").select("week, date, ai_return, ai_max_drawdown").eq("race_id", b.id).order("week").range(a, z));
    const last = weeks.at(-1);
    const longs = ((state as RaceState & { longs?: { symbol: string; strike: number; contracts: number }[] }).longs ?? []).map((p) => `${p.symbol} ${p.strike}C x${p.contracts}`);
    console.log(`${b.name} [${b.slug}, ${b.ruleset.name}], state v${version}: week ${state.week}${state.current ? " (open)" : ""}, ${last ? `total ${(Number(last.ai_return) * 100).toFixed(2)}%, max DD ${(Number(last.ai_max_drawdown) * 100).toFixed(1)}%` : "no weeks yet"}; cash $${Math.round(state.cash).toLocaleString("en-US")}; ${state.lots.length} lots; calls: ${longs.join(", ") || "none"}`);
  }
}

// ---------------------------------------------------------------------------

function flags(args: string[]) {
  const o: Record<string, string> = {};
  for (let i = 0; i < args.length; i++) if (args[i].startsWith("--") && args[i + 1] && !args[i + 1].startsWith("--")) o[args[i].slice(2)] = args[++i];
  return o;
}

async function main() {
  const [cmd, ...args] = process.argv.slice(2);
  const dry = args.includes("--dry-run");
  const file = args.find((a) => !a.startsWith("--"));
  const date = flags(args).date ?? todayPt();
  switch (cmd) {
    case "init":
      return cmdInit(flags(args));
    case "today":
      return cmdToday(date);
    case "status":
      return cmdStatus();
    case "symbols":
      return cmdSymbols();
    case "rank":
      return cmdRank(file!, dry);
    case "plan":
      return cmdPlan(date);
    case "monday":
      return cmdMonday(file!, dry);
    case "wed-plan":
      return cmdWedPlan(date);
    case "wednesday":
      return cmdWednesday(file!, dry);
    case "friday-plan":
      return cmdFridayPlan(date);
    case "friday":
      return cmdFriday(file!, dry);
    default:
      console.log("npm run bots -- init|today|status|symbols|rank|plan|monday|wed-plan|wednesday|friday-plan|friday (see scripts/bots.ts)");
  }
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
