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
 *   npm run bots -- friday-plan                         # Friday: the closes to fetch
 *   npm run bots -- friday <friday.json> [--dry-run]    # Friday: settle and score the week
 */
import "./env";
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { createAdminClient, selectAll } from "../src/lib/supabase";
import { finishWeek, newState, type RaceState, type RunResult, type Trade } from "../src/lib/race";
import { FUNDS, type Bar, type OptionQuote } from "../src/lib/rules";
import { friday as skyFriday, monday as skyMonday, regimeScale, type Regime } from "../skynet/engine";
import { holdFeatures, type HoldFeatures, type HoldInput } from "../skynet/hold";
import { longFeatures, type LongMondayInput } from "../skynet/longs";
import { ETFS, getRuleset, type Ruleset } from "../skynet/rulesets";
import { num, parseBars, parseOptions, readAnswer, type Any } from "./answers";

const db = createAdminClient();
const EO = { fees: 0.03, maxLeverage: 2 };
const MIN_DV = 1e8; // the backtests' size test: 20-day average dollar volume

/** The bots. Every bot skips ETFs (`exclude: ETFS`), as Shen does: a fund isn't a stock pick. */
const BOTS = [
  { key: "shen", name: "Shen (Skynet): picks 0.6x + calls 1%" },
  { key: "varus", name: "Varus (Skynet): picks 0.7x + calls 2.5%" },
  { key: "braum", name: "Braum (Skynet): the picks, shares only" },
  { key: "ashe", name: "Ashe (Skynet): the calls only, 3%" },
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
}

async function bots(): Promise<Bot[]> {
  const { data, error } = await db.from("races").select("id, slug, name, playbook, ruleset, capital, retired_on").not("playbook", "is", null).is("retired_on", null).order("slug");
  if (error) throw new Error(error.message);
  return (data ?? []).map((r) => ({ ...r, capital: Number(r.capital) })) as Bot[];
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
// Sunday
// ---------------------------------------------------------------------------

/**
 * The universe: every stock (no ETFs) that traded $100M+ a day at some point in 2025 and was still trading at the
 * year's end (676 names, from Skynet's data; scripts/bots-universe.json). The Robinhood scanner can't be used: its
 * preview caps answers at 200 rows and ignored every filter tried. Each Sunday the live bars set the real size test
 * (20-day dollar volume, $100M+). Refresh the list once a year from Skynet's data (data/skynet/live/universe.mjs).
 */
const UNIVERSE: string[] = JSON.parse(readFileSync(resolve(__dirname, "bots-universe.json"), "utf8"));

function cmdSymbols() {
  const syms = [...new Set(["SPY", ...UNIVERSE])].sort();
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
  const m = JSON.parse(readFileSync(path, "utf8")) as { run_date?: string; through?: string; daily?: string[]; vix?: string };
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

async function cmdPlan(date: string) {
  const { week_of, data } = await weekFor(date);
  const bs = await bots();
  const friday = addDays(week_of, 4);
  const held = new Set<string>();
  for (const b of bs) {
    const { state } = await loadState(b);
    for (const l of state.lots) held.add(l.symbol);
  }
  const callNames = data.top.slice(0, CALL_DEPTH);
  const spots = [...new Set([...held, ...data.top.map((t) => t.symbol)])].sort();
  console.log(JSON.stringify({
    week_of,
    expiry: friday,
    next_expiry: addDays(friday, 7),
    spots: { symbols: spots, why: "live prices: the share books buy and mark at these; get_equity_quotes, save {SYM: last_trade_price}" },
    calls: callNames.map((t) => ({ symbol: t.symbol, close: t.price, this_week: { expiry: friday, min_strike: +(t.price * 0.99).toFixed(2), max_strike: +(t.price * 1.15).toFixed(2), note: "every strike in the window, or up to 10 nearest 0.3 delta" }, next_week_atm: { expiry: addDays(friday, 7), strike_near: t.price } })),
    earnings: "get_earnings_calendar (days 7): names reporting before the calls expire are skipped. Save the answer and list it in monday.json's earnings.",
    note: "If a name has no contracts expiring this Friday, use this week's last expiry (a holiday Thursday). Next week's at-the-money call is a fallback event-week test when no calendar is given.",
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
  const m = JSON.parse(readFileSync(path, "utf8")) as { date?: string; calls?: string[]; spots?: string; earnings?: string[] };
  const date = m.date ?? todayPt();
  const { week_of, data } = await weekFor(date);
  const spots = json<Record<string, number>>(path, m.spots) ?? {};
  const calls = files(path, m.calls).length ? parseOptions(files(path, m.calls), "call") : {};
  const friday = addDays(week_of, 4);
  const expiryOf = (sym: string) => [...new Set((calls[sym] ?? []).map((q) => q.expiry))].sort().filter((e) => e >= date && e <= friday).at(-1);
  const weekExpiry = Object.keys(calls).map(expiryOf).filter(Boolean).sort().at(-1) ?? friday;
  const prevMonday = addDays(date, -7);
  const monthly = date.slice(0, 7) !== prevMonday.slice(0, 7);
  const mo = Number(date.slice(5, 7));
  // the regime reads closes through Friday (the last close before Monday's run), as in the backtests
  const g: Regime = { spy: data.spy, vix: data.vix, px: spots.SPY ? { SPY: spots.SPY } : {} };
  // The event-week test. The backtests skip a name when this week's ATM IV is over 1.05x next week's (term), a stand-in
  // for "it reports earnings this week". Live, Robinhood's IVs on a Monday don't sit on the same scale as the
  // backtests' vendor IVs on a Friday, so when the earnings calendar is given the bots use it directly: a name that
  // reports between Monday and the call's expiry is skipped (a Monday-morning report has already happened: kept).
  // term is set to 2 (skip) or 1 (keep); the IV ratio is printed beside it.
  const earn = new Map<string, { date: string; timing: string | null }>();
  for (const f of files(path, m.earnings)) {
    const a = readAnswer(f) as Any;
    for (const r of (a?.data?.results ?? []) as Any[]) if (r.symbol && r.report?.date) earn.set(String(r.symbol), { date: String(r.report.date), timing: r.report.timing ?? null });
  }
  const useCalendar = files(path, m.earnings).length > 0;
  const feats: Record<string, Record<string, number | null>> = {};
  for (const sym of Object.keys(calls)) {
    if (!data.long[sym] || spots[sym] === undefined) continue;
    const exp = expiryOf(sym) ?? weekExpiry;
    const ratio = termRatio(calls[sym], spots[sym], exp);
    const e = earn.get(sym);
    const event = !!e && e.date <= exp && (e.date > date || (e.date === date && e.timing !== "am"));
    const term = useCalendar ? (event ? 2 : 1) : ratio;
    feats[sym] = { ...data.long[sym], term };
    console.log(`  ${sym}: ${useCalendar ? (event ? `earnings ${e!.date}${e!.timing ? ` ${e!.timing}` : ""}: skip` : "no earnings this week") : "no calendar given"}; IV ratio ${ratio?.toFixed(2) ?? "?"}`);
  }
  for (const b of await bots()) {
    const rs = b.ruleset;
    const { state, version } = await loadState(b);
    if (state.current) {
      console.log(`${b.slug}: REFUSED, week ${state.current.week} is still open (Friday didn't run). Nothing done.`);
      continue;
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
      ? { feats, big: Object.keys(feats), funds: Object.keys(FUNDS), expiry: weekExpiry, books: (sym, type) => (type === "call" ? (calls[sym] ?? []) : []), spots, riskOn: regimeScale(rs, g) >= 1 }
      : undefined;
    const res = skyMonday(rs, EO, state, { date, expiry: weekExpiry, candidates: [], quotes: { puts: {}, calls: {} }, spots, hold, longs }, g);
    const bought = res.trades.filter((t) => t.action !== "Skipped");
    console.log(`\n${b.name}: ${bought.length} trades`);
    for (const t of bought) console.log(`  ${t.action} ${t.symbol} ${t.type === "shares" ? "" : `${t.strike} ${t.type} ${t.expiration} `}x${t.qty} @ ${t.price}  ${t.note ?? ""}`.trimEnd());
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

async function cmdFridayPlan(date: string) {
  const syms = new Set<string>();
  for (const b of await bots()) {
    const { state } = await loadState(b);
    for (const l of state.lots) syms.add(l.symbol);
    for (const p of ((state as RaceState & { longs?: LongPos[] }).longs ?? [])) syms.add(p.symbol);
  }
  console.log(JSON.stringify({ date, daily_bars: { symbols: [...syms].sort(), interval: "day", start_time: `${addDays(date, -10)}T00:00:00Z`, why: "official closes: the calls settle and the share books are marked at them" }, opponent: "the same opponent value as the AI-vs-Kyle race (get_portfolio total_value, pending_deposits, flows)" }, null, 2));
}

async function cmdFriday(path: string, dryRun: boolean) {
  const m = JSON.parse(readFileSync(path, "utf8")) as { date?: string; daily?: string[]; spots?: string; opp?: { value: number; flows?: number; pending?: number } | null; tbill?: number };
  const date = m.date ?? todayPt();
  const bars = files(path, m.daily).length ? parseBars(files(path, m.daily)) : {};
  const spots = json<Record<string, number>>(path, m.spots) ?? {};
  for (const b of await bots()) {
    const { state, version } = await loadState(b);
    const closes: Record<string, number> = {};
    const provisional: string[] = [];
    const syms = [...state.lots.map((l) => l.symbol), ...((state as RaceState & { longs?: LongPos[] }).longs ?? []).map((p) => p.symbol)];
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
    const res = skyFriday(b.ruleset, EO, st, { date, closes, bars, opp: m.opp ? { value: m.opp.value, flows: m.opp.flows ?? 0, pending: m.opp.pending } : null });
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
    case "friday-plan":
      return cmdFridayPlan(date);
    case "friday":
      return cmdFriday(file!, dry);
    default:
      console.log("npm run bots -- init|status|symbols|rank|plan|monday|friday-plan|friday (see scripts/bots.ts)");
  }
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
