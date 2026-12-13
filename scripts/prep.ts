/**
 * Weekly prep: the Sunday report and the Wednesday check (docs/PREP.md has the full routine).
 *
 * Claude pulls market data with the Robinhood connector (read-only), saves each raw tool answer to a file,
 * lists the files in a manifest, and runs:
 *
 *   npm run prep -- scans --watchlist wl.json             # preview_scan arguments to run (metadata + universe)
 *   npm run prep -- symbols --watchlist wl.json --scan <universe.json>   # what to fetch daily bars for
 *   npm run prep -- fundamentals --watchlist wl.json --scan <universe.json>   # stocks to fetch market caps for
 *   npm run prep -- quote-plan <manifest.json>            # which puts to quote, at which expiry and strikes (+ Kyle's list)
 *   npm run prep -- context <manifest.json>               # facts to write the narrative from
 *   npm run prep -- build <manifest.json> [--dry-run]     # fact-check, settle last week's picks, save the report, log picks
 *   npm run prep -- review-pack <manifest.json>           # what the reviewer reads (docs/PREP-FACTCHECK.md)
 *   npm run prep -- check [--week YYYY-MM-DD]             # fact-check a saved report from its stored facts
 *
 *   npm run prep -- wed-symbols                           # what to fetch for the Wednesday check
 *   npm run prep -- wed-context <manifest.json>
 *   npm run prep -- wednesday <manifest.json> [--dry-run]
 *   npm run prep -- outside                                # the newest outside read (last 8 days) for the narrative's `outside`
 *   npm run prep -- outside-save <read.json>               # save one (run on Kyle's PC after reading the video)
 *
 * All numbers come from src/lib/rules.ts via src/lib/prep.ts; the narrative is the only hand-written part.
 */
import "./env";
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { createAdminClient } from "../src/lib/supabase";
import {
  baseSymbols,
  buildSunday,
  buildWednesday,
  closeOn,
  emptyNarrative,
  quotePlan,
  settle,
  sundayContext,
  wednesdayContext,
  wednesdaySymbols,
  type EarningsEvent,
  type SundayNarrative,
  type SundayReport,
  type SymbolMeta,
  type WatchItem,
  type WednesdayNarrative,
} from "../src/lib/prep";
import { FUNDS, RULES_VERSION, type Bar } from "../src/lib/rules";
import { KYLE_VERSION, kylePlan } from "../src/lib/kyle-picks";
import { FRED_SERIES, crossCheck, errorsOf, factCheck, parseFredCsv, warningsOf, type CrossSource, type FactCheck, type FactIssue } from "../src/lib/prep-check";
import { num, parseBars, parseOptions, readAnswer, type Any } from "./answers";

// ---------------------------------------------------------------------------
// reading raw tool answers
// ---------------------------------------------------------------------------

function scanRows(files: string[]): Any[] {
  const rows: Any[] = [];
  for (const f of files) {
    const a = readAnswer(f) as Any;
    const res = a?.data?.result?.results;
    if (!Array.isArray(res)) throw new Error(`${f}: not a preview_scan answer`);
    rows.push(...res);
  }
  return rows;
}

function ymdFromScan(v: unknown) {
  const n = num(v);
  if (!n) return null;
  const s = String(Math.round(n));
  return s.length === 8 ? `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}` : null;
}

function parseMeta(files: string[]): Record<string, SymbolMeta> {
  const out: Record<string, SymbolMeta> = {};
  for (const r of scanRows(files)) {
    const c = r.columns ?? {};
    const next: SymbolMeta = {
      name: c.Name,
      sector: c.Sector || undefined,
      marketCap: num(c["Market cap"]),
      iv: num(c["Implied volatility"]),
      ivRank: num(c["IV rank"]),
      weeklies: c.Expirations === undefined ? undefined : /weekly/i.test(String(c.Expirations)),
      earnings: ymdFromScan(c["Earnings date"]),
      optionsVolume: num(c["Options volume"] ?? c["Average options volume"]),
    };
    // a later file (the universe scan) never blanks out a value an earlier one had
    const merged: Record<string, unknown> = { ...(out[r.ticker] ?? {}) };
    for (const [k, v] of Object.entries(next)) if (v !== null && v !== undefined && v !== "") merged[k] = v;
    out[r.ticker] = merged as SymbolMeta;
  }
  return out;
}

/** Market caps from get_equity_fundamentals answers. The scanner's "Market cap" column can come back blank
 *  (it did for nearly every stock on 2026-12-13), which silently emptied the scan and the picks. */
function parseFundamentals(files: string[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const f of files) {
    const a = readAnswer(f) as Any;
    const res = a?.data?.results;
    if (!Array.isArray(res)) throw new Error(`${f}: not a get_equity_fundamentals answer`);
    for (const r of res) {
      const cap = num(r.market_cap);
      if (r.symbol && cap) out[r.symbol] = cap;
    }
  }
  return out;
}

/** Stocks (not funds) whose market cap decides whether they can be picked. */
function stockSymbols(symbols: string[]) {
  return symbols.filter((s) => !FUNDS[s] && s !== "SPY");
}

function parseEarnings(files: string[]): EarningsEvent[] {
  const out: EarningsEvent[] = [];
  for (const f of files) {
    const a = readAnswer(f) as Any;
    for (const r of a?.data?.results ?? []) {
      if (!r.symbol || !r.report?.date) continue;
      out.push({ symbol: r.symbol, date: r.report.date, timing: r.report.timing ?? null, reported: r.eps?.actual !== null && r.eps?.actual !== undefined && r.eps?.actual !== "" });
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// manifest
// ---------------------------------------------------------------------------

interface Manifest {
  run_date?: string;
  /** ignore bars after this date (e.g. a Monday re-run of Sunday's report, or a mid-session run) */
  through?: string;
  watchlist?: string;
  daily: string[];
  vix?: string;
  meta_scan?: string[];
  universe_scan?: string;
  /** get_equity_fundamentals answers: market caps when the scanner leaves them blank */
  fundamentals?: string[];
  earnings?: string[];
  options?: string[];
  /** extra put quotes for Kyle's picks (quote-plan's `kyle` part); the live picks never see them */
  kyle_options?: string[];
  narrative?: string;
  /** the reviewer's verdict (docs/PREP-FACTCHECK.md), saved with the fact-check */
  review?: string;
}

function loadManifest(path: string) {
  const dir = dirname(resolve(path));
  const m = JSON.parse(readFileSync(path, "utf8")) as Manifest;
  const at = (p: string) => resolve(dir, p);
  // files listed for later steps (quotes, the narrative) may not exist yet when quote-plan and context run
  const list = (ps?: string[]) => (ps ?? []).map(at).filter((p) => existsSync(p));
  const cut = (bars: Record<string, Bar[]>) =>
    m.through ? Object.fromEntries(Object.entries(bars).map(([s, b]) => [s, b.filter((x) => x.date <= m.through!)])) : bars;
  return { m, at, list, cut, runDate: m.run_date ?? todayPt() };
}

/** Fill blank market caps from fundamentals, and refuse to go on when many stocks still have none:
 *  a missing cap makes a stock "too small", so the scan names vanish without an error. */
function withCaps(meta: Record<string, SymbolMeta>, caps: Record<string, number>, symbols: string[]) {
  for (const [s, cap] of Object.entries(caps)) {
    if (meta[s]?.marketCap) continue;
    meta[s] = { ...(meta[s] ?? {}), marketCap: cap };
  }
  const stocks = [...new Set(stockSymbols(symbols))];
  const missing = stocks.filter((s) => !meta[s]?.marketCap);
  if (stocks.length >= 10 && missing.length > stocks.length / 4)
    throw new Error(
      `market caps are missing for ${missing.length} of ${stocks.length} stocks (e.g. ${missing.slice(0, 8).join(", ")}). ` +
        `Run "npm run prep -- fundamentals", save the get_equity_fundamentals answers and list them under "fundamentals" in the manifest.`,
    );
  return meta;
}

function todayPt() {
  return new Date().toLocaleDateString("en-CA", { timeZone: "America/Los_Angeles" });
}

function sundayInputs(path: string, withNarrative: boolean) {
  const { m, at, list, cut, runDate } = loadManifest(path);
  if (!m.daily?.length) throw new Error("manifest.daily is empty: list the get_equity_historicals answer files");
  const watchlist: WatchItem[] = m.watchlist ? JSON.parse(readFileSync(at(m.watchlist), "utf8")) : [];
  const universe = m.universe_scan ? scanRows([at(m.universe_scan)]).map((r) => r.ticker as string) : [];
  const metaFiles = [...list(m.meta_scan), ...(m.universe_scan ? [at(m.universe_scan)] : [])];
  return {
    runDate,
    bars: cut(parseBars(list(m.daily))),
    vix: m.vix ? (cut({ VIX: Object.values(parseBars([at(m.vix)], true))[0] ?? [] }).VIX ?? []) : [],
    meta: withCaps(parseMeta(metaFiles), parseFundamentals(list(m.fundamentals)), [...watchlist.map((w) => w.symbol), ...universe]),
    watchlist,
    scanSymbols: universe,
    earnings: parseEarnings(list(m.earnings)),
    quotes: parseOptions(list(m.options)),
    kyleQuotes: parseOptions(list(m.kyle_options)),
    narrative: withNarrative && m.narrative && existsSync(at(m.narrative)) ? (JSON.parse(readFileSync(at(m.narrative), "utf8")) as SundayNarrative) : emptyNarrative(),
  };
}

// ---------------------------------------------------------------------------
// fact-check (docs/PREP-FACTCHECK.md)
// ---------------------------------------------------------------------------

/** FRED series for the second-source check. Skipped quietly when there's no network. */
async function fredSources(): Promise<CrossSource[]> {
  const from = new Date(Date.now() - 30 * 864e5).toISOString().slice(0, 10);
  const out: CrossSource[] = [];
  for (const s of FRED_SERIES) {
    try {
      const res = await fetch(`https://fred.stlouisfed.org/graph/fredgraph.csv?id=${s.id}&cosd=${from}`, { signal: AbortSignal.timeout(15000) });
      if (!res.ok) continue;
      const rows = parseFredCsv(await res.text());
      if (rows.length) out.push({ source: `FRED ${s.id}`, symbol: s.symbol, kind: s.kind, rows });
    } catch {
      // no network: the check records that it was skipped
    }
  }
  return out;
}

function stageCounts(r: SundayReport) {
  const wl = r.candidates.filter((c) => c.source === "Watchlist");
  const stages: Record<string, number> = {};
  for (const c of wl) stages[c.stage] = (stages[c.stage] ?? 0) + 1;
  return { watchlistSize: wl.length, stageCounts: stages };
}

async function runFactCheck(report: SundayReport, bars: Record<string, Bar[]>, vix: Bar[], review: FactCheck["review"]): Promise<FactCheck> {
  const fc = factCheck(report, report.facts ?? {}, stageCounts(report));
  fc.cross = crossCheck(bars, vix, await fredSources());
  for (const c of fc.cross)
    if (c.compared && !c.ok)
      fc.issues.push({ level: "error", kind: "cross", where: "second source", text: `${c.symbol} vs ${c.source}`, note: `Off by up to ${((c.worst ?? 0) * 100).toFixed(2)}% over ${c.compared} days: check the bars.` });
  if (!fc.cross.some((c) => c.compared)) fc.issues.push({ level: "info", kind: "cross", where: "second source", text: "FRED", note: "Skipped: FRED couldn't be reached or had no matching days." });
  fc.review = review;
  return fc;
}

function printIssues(fc: FactCheck, withInfo = false) {
  const errs = errorsOf(fc);
  const warns = warningsOf(fc);
  console.log(`fact-check: ${fc.checked} numbers, ${fc.matched} found in the data, ${fc.outside} from outside it; ${errs.length} errors, ${warns.length} warnings`);
  const line = (i: FactIssue) => console.log(`  [${i.level}] ${i.where}: ${i.text} → ${i.note}`);
  errs.forEach(line);
  warns.forEach(line);
  if (withInfo) fc.issues.filter((i) => i.level === "info").forEach(line);
  for (const c of fc.cross) console.log(`  second source ${c.source} vs ${c.symbol}: ${c.compared ? `${c.compared} days, worst ${((c.worst ?? 0) * 100).toFixed(2)}% ${c.ok ? "ok" : "OFF"}` : "no matching days"}`);
  if (fc.review) console.log(`  review: ${fc.review.verdict}. ${fc.review.summary}`);
}

function readReview(path: string | undefined): FactCheck["review"] {
  if (!path || !existsSync(path)) return null;
  const v = JSON.parse(readFileSync(path, "utf8"));
  return { verdict: String(v.verdict ?? ""), summary: String(v.summary ?? ""), fixed: v.fixed ?? [], open: v.open ?? [] };
}

/** What the reviewer reads: the story, the plan, the levels and the picks, plus the fact-check, in one compact file. */
async function cmdReviewPack(path: string) {
  const inp = sundayInputs(path, true);
  const r = buildSunday(inp);
  const fc = await runFactCheck(r, inp.bars, inp.vix, null);
  const n = r.narrative;
  console.log(
    JSON.stringify(
      {
        week_of: r.week_of,
        as_of: r.as_of,
        headline: n.headline,
        in_a_hurry: r.brief,
        base_case: n.this_week.base_case,
        scenarios: n.this_week.scenarios,
        last_week: n.last_week,
        gauges: r.gauges.map((g) => `${g.name} (${g.series}) ${g.status} at ${g.latest}: ${g.reading} ${g.flip}`),
        plain_read: n.plain_read,
        levels: r.watch_levels.map((l) => `${l.label}: ${l.symbol} ${l.last} vs ${l.level} (good ${l.good_when}) → ${l.ok ? "holding" : "broken"}`),
        tech_bottom: r.tech_bottom.map((c) => `${c.pass ? "✓" : "✗"} ${c.label}: ${c.detail}`),
        rotation: { leading: r.brief?.leading, improving: r.brief?.improving, lagging: r.brief?.lagging, changes: r.brief?.changes },
        picks: r.picks.map((p) => `${p.rank}. ${p.symbol} ${p.strike}p ${p.expiry} @ ${p.mid.toFixed(2)} (${(p.premium_weekly * 100).toFixed(2)}%/wk, cushion ${(p.cushion * 100).toFixed(1)}%, ${p.theme}): ${p.reason}`),
        calendar: r.calendar.map((c) => `${c.date} ${c.time} ${c.title} (${c.importance})`),
        fact_check: { errors: errorsOf(fc), warnings: warningsOf(fc), outside_claims: fc.issues.filter((i) => i.kind === "number" && i.level === "info").map((i) => `${i.where}: ${i.text}`) },
      },
      null,
      2,
    ),
  );
}

/** Fact-checks a saved report against the facts stored with it (no bars needed). */
async function cmdCheckSaved(args: string[]) {
  const week = opt(args, "--week");
  const client = createAdminClient();
  let q = client.from("prep_reports").select("data").eq("kind", "sunday");
  q = week ? q.eq("week_of", week) : q.order("week_of", { ascending: false }).limit(1);
  const { data, error } = await q.single();
  if (error) throw new Error(error.message);
  const r = data.data as SundayReport;
  if (!r.facts) throw new Error(`the ${r.week_of} report was built before the fact-check and has no stored facts`);
  const fc = factCheck(r, r.facts, stageCounts(r));
  console.log(`report for the week of ${r.week_of}, data through ${r.as_of}`);
  printIssues(fc, true);
}

function checkNarrative(n: SundayNarrative) {
  const missing: string[] = [];
  if (!n.headline) missing.push("headline");
  if (!n.last_week?.summary) missing.push("last_week.summary");
  if (!n.this_week?.base_case) missing.push("this_week.base_case");
  if (!n.calendar?.length) missing.push("calendar");
  if ((n.gauges ?? []).length < 9) missing.push("gauges (all 9)");
  if (!n.plain_read?.favors) missing.push("plain_read");
  if (missing.length) throw new Error(`narrative is missing: ${missing.join(", ")}`);
}

// ---------------------------------------------------------------------------
// commands
// ---------------------------------------------------------------------------

const SCAN_COLUMNS = [
  { display_name: "Sector", expression: "fundamental.morningstarSectorLabel", order: 1 },
  // Robinhood returns these two under their standard names whatever we call them, so ask for those names
  { display_name: "Implied volatility", expression: "atmIv30Day", order: 2 },
  { display_name: "IV rank", expression: "ivRank", order: 3 },
  { display_name: "Earnings date", expression: "fundamental.earningsYmd", order: 4 },
  { display_name: "Expirations", expression: "optionsExpirationStyles", order: 5 },
  { display_name: "Options volume", expression: 'optionsTotalVolumeAvg(candleCount=30, candlePeriod="1d")', order: 6 },
  { display_name: "Market cap", order: 7 },
];

function cmdScans(args: string[]) {
  const wl = opt(args, "--watchlist");
  const watch: WatchItem[] = wl ? JSON.parse(readFileSync(wl, "utf8")) : [];
  const symbols = [...new Set([...watch.map((w) => w.symbol), ...Object.keys(FUNDS), "SPY"])];
  const metaScan = { filters: [{ expression: "symbol", predicate: "PREDICATE_ANY_OF", values: symbols }], columns: SCAN_COLUMNS };
  const universeScan = {
    filters: [
      { expression: "symbol", predicate: "PREDICATE_IN_LIST", values: ["Russell1000"] },
      { filter_type: "FILTER_TYPE_AVERAGE_OPTIONS_VOLUME", interval: "1d", length: 30, predicate: "PREDICATE_GREATER_THAN", values: ["5000"] },
      { display_title: "vs 200D", expression: "distanceFrom200DaySmaRatio()", predicate: "PREDICATE_GREATER_THAN", values: ["0"] },
      { display_title: "52w pos", expression: 'pricePosInRange(candleCount=252, candlePeriod="1d")', predicate: "PREDICATE_GREATER_THAN", values: ["0.6"] },
      { display_title: "BB pos (%B)", expression: 'pricePosInBollinger(candleCount=20, candlePeriod="1d")', predicate: "PREDICATE_LESS_THAN", values: ["0.8"] },
    ],
    columns: SCAN_COLUMNS,
  };
  console.log(JSON.stringify({ meta_scan: metaScan, universe_scan: universeScan }, null, 2));
}

async function cmdSymbols(args: string[]) {
  const wl = opt(args, "--watchlist");
  const watch: WatchItem[] = wl ? JSON.parse(readFileSync(wl, "utf8")) : [];
  const scan = opt(args, "--scan");
  const universe = scan ? scanRows([scan]).map((r) => r.ticker as string) : [];
  const open = [...(await openPicks("pick_log")), ...(await openPicks("kyle_pick_log"))];
  const symbols = [...new Set([...baseSymbols(), ...watch.map((w) => w.symbol), ...universe, ...open.map((p) => p.symbol)])];
  printBatches(symbols, 420);
}

function cmdFundamentals(args: string[]) {
  const wl = opt(args, "--watchlist");
  const watch: WatchItem[] = wl ? JSON.parse(readFileSync(wl, "utf8")) : [];
  const scan = opt(args, "--scan");
  const universe = scan ? scanRows([scan]).map((r) => r.ticker as string) : [];
  const symbols = [...new Set(stockSymbols([...watch.map((w) => w.symbol), ...universe]))];
  const batches: string[][] = [];
  for (let i = 0; i < symbols.length; i += 100) batches.push(symbols.slice(i, i + 100));
  console.log(JSON.stringify({ tool: "get_equity_fundamentals", note: 'save each answer; list them under "fundamentals" in the manifest', batches }, null, 2));
}

function printBatches(symbols: string[], daysBack: number) {
  const start = new Date(Date.now() - daysBack * 864e5).toISOString().slice(0, 10) + "T00:00:00Z";
  const batches: string[][] = [];
  for (let i = 0; i < symbols.length; i += 10) batches.push(symbols.slice(i, i + 10));
  console.log(JSON.stringify({ interval: "day", start_time: start, count: symbols.length, batches }, null, 2));
}

function cmdQuotePlan(path: string) {
  const inp = sundayInputs(path, false);
  const plan = quotePlan(inp);
  const kyle = kylePlan({ ...inp, expiry: plan.expiry });
  console.log(
    JSON.stringify(
      {
        ...plan,
        kyle: {
          note: "Kyle's picks: quote every listed put from max_strike down to min_strike at the same expiry (at most 12 per symbol, spread evenly); save them as kyle_quotes.json, listed under kyle_options.",
          symbols: kyle,
        },
      },
      null,
      2,
    ),
  );
}

async function cmdContext(path: string) {
  const inp = sundayInputs(path, false);
  const r = buildSunday(inp);
  const last = await lastWeekResults(r.week_of);
  console.log(JSON.stringify({ ...sundayContext(r), last_week_picks: last }, null, 2));
}

async function cmdBuild(path: string, dryRun: boolean, force: boolean) {
  const inp = sundayInputs(path, true);
  checkNarrative(inp.narrative);
  const report = buildSunday(inp);
  const { m, at } = loadManifest(path);
  report.fact_check = await runFactCheck(report, inp.bars, inp.vix, readReview(m.review ? at(m.review) : undefined));
  printIssues(report.fact_check);
  const errs = errorsOf(report.fact_check).length;
  if (errs && !dryRun && !force) throw new Error(`${errs} fact-check errors: fix the narrative and build again (or --force to save with them shown on the page)`);
  const settled = await settleOpenPicks(inp.bars, dryRun, "pick_log");
  const settledKyle = await settleOpenPicks(inp.bars, dryRun, "kyle_pick_log");
  console.log(`rules ${RULES_VERSION} · week of ${report.week_of} · data through ${report.as_of} · expiry ${report.expiry}`);
  console.log(`${report.candidates.length} names ranked, ${report.picks.length} picks${report.baseline ? " + SPY baseline" : ""}`);
  for (const p of report.picks) console.log(`  ${p.rank}. ${p.symbol} ${p.strike}p ${p.expiry} mid ${p.mid.toFixed(3)} (${(p.premium_weekly * 100).toFixed(2)}%/wk) score ${p.score}`);
  const k = report.kyle;
  if (k) {
    console.log(`Kyle's picks (${KYLE_VERSION}): ${k.checked} names tested, top ${k.picks.length} + ${k.more.length} more ranked${k.smh_under_50 ? ", SMH under its 50-day" : ""}`);
    for (const p of k.picks)
      console.log(
        `  ${p.rank}. ${p.symbol} ${p.level.strike}p ${p.level.expiry} mid ${p.level.mid.toFixed(2)} (${(p.level.roc * 100).toFixed(2)}%/wk, ${(p.level.otm * 100).toFixed(1)}% out, delta ${p.level.delta?.toFixed(2) ?? "?"}, ${p.level.cushion_em ?? "?"} EM) ${p.tier}${p.earnings ? ` · earnings ${p.earnings}` : ""}`,
      );
    for (const d of k.dropped.filter((x) => x.live_pick)) console.log(`  not on it: ${d.symbol}: ${d.reason}`);
  }
  console.log(`settled ${settled} logged picks and ${settledKyle} of Kyle's picks from earlier weeks`);
  if (dryRun) {
    console.log(errs ? `dry run: nothing saved; fix the ${errs} fact-check errors before saving` : "dry run: nothing saved");
    return;
  }
  const client = createAdminClient();
  const { data: row, error } = await client
    .from("prep_reports")
    .upsert({ kind: "sunday", week_of: report.week_of, as_of: report.as_of, rules_version: RULES_VERSION, data: report }, { onConflict: "kind,week_of" })
    .select("id")
    .single();
  if (error) throw new Error(error.message);
  await client.from("pick_log").delete().eq("report_id", row.id).is("settled_at", null);
  const logs = [
    ...report.picks.map((p) => ({ rank: p.rank, is_baseline: false, symbol: p.symbol, score: p.score, strike: p.strike, expiration: p.expiry, premium: p.mid, underlying: p.last })),
    ...(report.baseline ? [{ rank: null, is_baseline: true, symbol: "SPY", score: null, strike: report.baseline.strike, expiration: report.baseline.expiry, premium: report.baseline.mid, underlying: report.baseline.last }] : []),
  ].map((l) => ({ ...l, report_id: row.id, week_of: report.week_of, rules_version: RULES_VERSION }));
  if (logs.length) {
    const { error: e2 } = await client.from("pick_log").insert(logs);
    if (e2) throw new Error(e2.message);
  }
  let kyleLogged = 0;
  if (report.kyle?.picks.length) {
    await client.from("kyle_pick_log").delete().eq("report_id", row.id).is("settled_at", null);
    // the whole ranked list (top 5 and the rest, up to 30), so each part can be graded
    const rows = [...report.kyle.picks, ...report.kyle.more].map((p) => ({
      report_id: row.id,
      week_of: report.week_of,
      kyle_version: report.kyle!.version,
      rank: p.rank,
      symbol: p.symbol,
      tier: p.tier,
      target: p.level.target,
      strike: p.level.strike,
      expiration: p.level.expiry,
      premium: p.level.mid,
      underlying: p.last,
      delta: p.level.delta,
      cushion_em: p.level.cushion_em,
    }));
    const { error: e3 } = await client.from("kyle_pick_log").insert(rows);
    if (e3) console.error(`! could not log Kyle's picks (are migrations 0007 and 0008 applied?): ${e3.message}`);
    else kyleLogged = rows.length;
  }
  console.log(`saved report ${row.id} and logged ${logs.length} puts + ${kyleLogged} of Kyle's picks`);
}

async function latestSunday(): Promise<SundayReport> {
  const client = createAdminClient();
  const { data, error } = await client.from("prep_reports").select("data").eq("kind", "sunday").order("week_of", { ascending: false }).limit(1).single();
  if (error) throw new Error(`no Sunday report yet: ${error.message}`);
  return data.data as SundayReport;
}

async function cmdWedSymbols() {
  const sunday = await latestSunday();
  console.log(`# Sunday report for the week of ${sunday.week_of}, data through ${sunday.as_of}`);
  printBatches(wednesdaySymbols(sunday), 420);
}

async function wednesdayReport(path: string, withNarrative: boolean) {
  const { m, at, list, cut, runDate } = loadManifest(path);
  const sunday = await latestSunday();
  const narrative: WednesdayNarrative =
    withNarrative && m.narrative ? JSON.parse(readFileSync(at(m.narrative), "utf8")) : { headline: "", so_far: "", whats_left: "", outlook: "" };
  const vix = m.vix ? (cut({ VIX: Object.values(parseBars([at(m.vix)], true))[0] ?? [] }).VIX ?? []) : undefined;
  return buildWednesday({ runDate, sunday, bars: cut(parseBars(list(m.daily))), narrative, vix });
}

async function cmdWedContext(path: string) {
  console.log(JSON.stringify(wednesdayContext(await wednesdayReport(path, false)), null, 2));
}

async function cmdWednesday(path: string, dryRun: boolean) {
  const r = await wednesdayReport(path, true);
  if (!r.narrative.headline || !r.narrative.so_far || !r.narrative.whats_left) throw new Error("narrative needs headline, so_far, whats_left and outlook");
  console.log(`Wednesday check for the week of ${r.week_of}, data through ${r.as_of}`);
  console.log(JSON.stringify(wednesdayContext(r), null, 2));
  if (dryRun) {
    console.log("dry run: nothing saved");
    return;
  }
  const client = createAdminClient();
  const { error } = await client
    .from("prep_reports")
    .upsert({ kind: "wednesday", week_of: r.week_of, as_of: r.as_of, rules_version: RULES_VERSION, data: r }, { onConflict: "kind,week_of" });
  if (error) throw new Error(error.message);
  console.log("saved");
}

// ---------------------------------------------------------------------------
// outside reads (a second opinion: an analyst's latest video, condensed on Kyle's PC and saved here)

/** Prints the newest outside read from the last 8 days as the narrative's `outside` field, or null. */
async function cmdOutside() {
  const client = createAdminClient();
  const since = new Date(Date.now() - 8 * 86400e3).toISOString().slice(0, 10);
  const { data, error } = await client.from("outside_reads").select("*").gte("published", since).order("published", { ascending: false }).limit(1);
  if (error) throw new Error(error.message);
  const r = data?.[0];
  console.log(JSON.stringify(r ? { source: r.source, title: r.title, url: r.url, date: r.published, notes: r.notes } : null, null, 2));
}

/** Saves an outside read: {"source","title","url","published","notes": ["..."]}. Same url again replaces it. */
async function cmdOutsideSave(path: string) {
  const r = JSON.parse(readFileSync(path, "utf8"));
  if (!r.source || !r.title || !r.url || !r.published || !Array.isArray(r.notes) || !r.notes.length) throw new Error("needs source, title, url, published and notes[]");
  const client = createAdminClient();
  const { error } = await client.from("outside_reads").upsert({ source: r.source, title: r.title, url: r.url, published: r.published, notes: r.notes }, { onConflict: "url" });
  if (error) throw new Error(error.message);
  console.log(`saved: ${r.source} ${r.published} "${r.title}" (${r.notes.length} notes)`);
}

// ---------------------------------------------------------------------------
// pick log
// ---------------------------------------------------------------------------

interface OpenPick {
  id: string;
  symbol: string;
  strike: number;
  premium: number;
  expiration: string;
}

type LogTable = "pick_log" | "kyle_pick_log";

async function openPicks(table: LogTable): Promise<OpenPick[]> {
  try {
    const client = createAdminClient();
    const { data, error } = await client.from(table).select("id, symbol, strike, premium, expiration").is("settled_at", null);
    if (error) throw new Error(error.message);
    return (data ?? []).map((p) => ({ ...p, strike: Number(p.strike), premium: Number(p.premium) }));
  } catch (e) {
    console.error(`(could not read ${table}: ${(e as Error).message})`);
    return [];
  }
}

/** Settles logged puts whose expiration has passed, using the close on expiration day. */
async function settleOpenPicks(bars: Record<string, Bar[]>, dryRun: boolean, table: LogTable) {
  const today = todayPt();
  let n = 0;
  const client = dryRun ? null : createAdminClient();
  for (const p of await openPicks(table)) {
    if (p.expiration >= today) continue;
    const close = closeOn(bars[p.symbol], p.expiration);
    if (close === null || !bars[p.symbol]?.some((b) => b.date === p.expiration)) {
      console.error(`  can't settle ${p.symbol} ${p.strike}p ${p.expiration}: no close for that day in the bars`);
      continue;
    }
    const s = settle(p, close);
    n++;
    console.log(`  ${table === "kyle_pick_log" ? "Kyle: " : ""}${p.symbol} ${p.strike}p ${p.expiration}: close ${close.toFixed(2)} → ${s.outcome}, ${s.pnl >= 0 ? "+" : ""}${s.pnl} per contract`);
    if (client) {
      const { error } = await client
        .from(table)
        .update({ close_at_expiry: close, outcome: s.outcome, pnl: s.pnl, roc: s.roc, settled_at: new Date().toISOString() })
        .eq("id", p.id);
      if (error) throw new Error(error.message);
    }
  }
  return n;
}

/** Picks logged by earlier weeks' reports (never the week being built). */
async function lastWeekResults(weekOf: string) {
  try {
    const client = createAdminClient();
    const { data } = await client
      .from("pick_log")
      .select("week_of, symbol, is_baseline, strike, expiration, premium, outcome, pnl, roc, settled_at")
      .lt("week_of", weekOf)
      .order("expiration", { ascending: false })
      .limit(12);
    return data ?? [];
  } catch {
    return [];
  }
}

// ---------------------------------------------------------------------------

function opt(args: string[], name: string) {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
}

async function main() {
  const [cmd, ...rest] = process.argv.slice(2);
  const file = rest.find((a) => !a.startsWith("--"));
  const dry = rest.includes("--dry-run");
  const need = () => {
    if (!file) throw new Error(`${cmd} needs a manifest file`);
    return file;
  };
  switch (cmd) {
    case "scans":
      return cmdScans(rest);
    case "symbols":
      return cmdSymbols(rest);
    case "fundamentals":
      return cmdFundamentals(rest);
    case "quote-plan":
      return cmdQuotePlan(need());
    case "context":
      return cmdContext(need());
    case "build":
      return cmdBuild(need(), dry, rest.includes("--force"));
    case "review-pack":
      return cmdReviewPack(need());
    case "check":
      return cmdCheckSaved(rest);
    case "wed-symbols":
      return cmdWedSymbols();
    case "wed-context":
      return cmdWedContext(need());
    case "wednesday":
      return cmdWednesday(need(), dry);
    case "outside":
      return cmdOutside();
    case "outside-save":
      return cmdOutsideSave(need());
    default:
      console.log(readFileSync(new URL(import.meta.url), "utf8").split("*/")[0]);
  }
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
