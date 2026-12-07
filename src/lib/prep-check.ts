/**
 * Fact-check for the Sunday prep report (docs/PREP-FACTCHECK.md).
 *
 * Pure: no database, no network. scripts/prep.ts runs it on every build and saves the result with the report.
 *  - factSheet(): the numbers the narrative may quote, per market symbol, computed from the daily bars.
 *  - factCheck(): every number in the prose is matched against the fact sheet and the report's own levels;
 *    the same line must carry the same number everywhere; the gauges, levels, rotation, picks and plain read must agree.
 *  - crossCheck(): a few closes compared with a second source (FRED), when the script could fetch it.
 * Public like the report: market data only.
 */
import { FUNDS, RULES, techAt, type Bar } from "./rules";
import type { SundayReport } from "./prep";

// ---------------------------------------------------------------------------
// the fact sheet
// ---------------------------------------------------------------------------

export interface SymbolFacts {
  date: string;
  last: number;
  prev: number | null; // prior close
  week_ago: number | null; // close 5 sessions back
  month_ago: number | null; // close 20 sessions back
  day: number | null; // last close vs prior close
  week: number | null;
  month: number | null;
  sma20: number | null;
  sma50: number | null;
  sma200: number | null;
  vs50: number | null;
  vs200: number | null;
  low20: number | null; // lowest low of the last 20 sessions (the rules' "floor")
  low20_close: number | null; // lowest close of the last 20 sessions
  high20: number | null;
  high20_close: number | null;
}

export type FactSheet = Record<string, SymbolFacts>;

/** Market symbols the narrative talks about (indices, gauges, VIX). */
export const FACT_SYMBOLS = ["SPY", "QQQ", "IWM", "RSP", "SMH", "TLT", "HYG", "KRE", "UUP", "USO", "CPER", "VIX"];

const r2 = (n: number | null | undefined) => (n === null || n === undefined || !Number.isFinite(n) ? null : Math.round(n * 100) / 100);
const r4 = (n: number | null | undefined) => (n === null || n === undefined || !Number.isFinite(n) ? null : Math.round(n * 1e4) / 1e4);

export function symbolFacts(bars: Bar[]): SymbolFacts | null {
  const t = techAt(bars);
  if (!t) return null;
  const n = bars.length;
  const closeBack = (k: number) => (n - 1 - k >= 0 ? bars[n - 1 - k].close : null);
  const w = bars.slice(-RULES.strike.floorLookback);
  const prev = closeBack(1);
  return {
    date: t.date,
    last: r2(t.last)!,
    prev: r2(prev),
    week_ago: r2(closeBack(5)),
    month_ago: r2(closeBack(RULES.momentumDays)),
    day: prev ? r4(t.last / prev - 1) : null,
    week: r4(t.ret1w),
    month: r4(t.ret4w),
    sma20: r2(t.sma20),
    sma50: r2(t.sma50),
    sma200: r2(t.sma200),
    vs50: r4(t.vs50),
    vs200: r4(t.vs200),
    low20: r2(Math.min(...w.map((b) => b.low))),
    low20_close: r2(Math.min(...w.map((b) => b.close))),
    high20: r2(Math.max(...w.map((b) => b.high))),
    high20_close: r2(Math.max(...w.map((b) => b.close))),
  };
}

export function factSheet(bars: Record<string, Bar[]>, vix: Bar[], extra: string[] = []): FactSheet {
  const out: FactSheet = {};
  for (const s of [...new Set([...FACT_SYMBOLS, ...extra])]) {
    const b = s === "VIX" ? vix : bars[s];
    if (!b?.length) continue;
    const f = symbolFacts(b);
    if (f) out[s] = f;
  }
  return out;
}

const LEVEL_NAMES: Partial<Record<keyof SymbolFacts, string>> = {
  last: "last close",
  prev: "prior close",
  week_ago: "close a week ago",
  month_ago: "close 4 weeks ago",
  sma20: "20-day average",
  sma50: "50-day average",
  sma200: "200-day average",
  low20: "20-day low",
  low20_close: "lowest close in 20 days",
  high20: "20-day high",
  high20_close: "highest close in 20 days",
};
const PCT_NAMES: Partial<Record<keyof SymbolFacts, string>> = { day: "last day", week: "week", month: "4 weeks", vs50: "vs 50-day", vs200: "vs 200-day" };

/** The levels the writer may quote, in words (for `npm run prep -- context`). */
export function levelsToQuote(facts: FactSheet) {
  const out: Record<string, string> = {};
  for (const [s, f] of Object.entries(facts)) {
    const parts = (Object.keys(LEVEL_NAMES) as (keyof SymbolFacts)[]).filter((k) => f[k] !== null).map((k) => `${LEVEL_NAMES[k]} ${f[k]}`);
    const pcts = (Object.keys(PCT_NAMES) as (keyof SymbolFacts)[]).filter((k) => f[k] !== null).map((k) => `${PCT_NAMES[k]} ${pct(f[k] as number)}`);
    out[s] = [...parts, ...pcts].join(", ");
  }
  return out;
}

const pct = (n: number, d = 2) => `${n >= 0 ? "+" : ""}${(n * 100).toFixed(d)}%`;

// ---------------------------------------------------------------------------
// result shape (stored as report.fact_check)
// ---------------------------------------------------------------------------

export interface FactIssue {
  level: "error" | "warn" | "info";
  kind: "number" | "same-line" | "gauge" | "story" | "calendar" | "style" | "public" | "cross" | "rule";
  where: string; // which part of the report
  text: string; // the words or number in question
  note: string; // what the data says
}

export interface CrossSource {
  source: string; // e.g. "FRED VIXCLS"
  symbol: string; // ours
  kind: "close" | "return"; // compare levels, or day-to-day moves (an index vs its fund)
  rows: { date: string; value: number }[];
}

export interface FactCheck {
  version: 1;
  checked: number; // numbers in the prose looked at
  matched: number; // of those, found in the data or the report's own levels
  outside: number; // numbers from outside the data (economic releases, rates, company news): for the reviewer
  issues: FactIssue[];
  cross: { source: string; symbol: string; compared: number; worst: number | null; ok: boolean }[];
  review?: { verdict: string; summary: string; fixed: string[]; open: string[] } | null;
}

export const errorsOf = (fc: FactCheck) => fc.issues.filter((i) => i.level === "error");
export const warningsOf = (fc: FactCheck) => fc.issues.filter((i) => i.level === "warn");

// ---------------------------------------------------------------------------
// reading the prose
// ---------------------------------------------------------------------------

/** Words the narrative uses for a market symbol. Order matters: the first match claims the words. */
const SYMBOL_WORDS: [string, RegExp][] = [
  ["RSP", /\bRSP\b|equal[- ]weight(?: S&P(?: 500)?| index)?/gi],
  ["IWM", /\bIWM\b|small[- ]caps?\b|Russell 2000/gi],
  ["QQQ", /\bQQQ\b|Nasdaq(?: 100)?/gi],
  ["VIX", /\bVIX\b|fear gauge/gi],
  ["SPY", /\bSPY\b|S&P(?: 500)?|the index\b/gi],
  ["SMH", /\bSMH\b|\bchips?\b|semiconductors?|\bsemis\b/gi],
  ["TLT", /\bTLT\b|long bonds?/gi],
  ["HYG", /\bHYG\b|junk bonds?|high[- ]yield/gi],
  ["KRE", /\bKRE\b|regional banks?/gi],
  ["UUP", /\bUUP\b|\bdollar(?: fund)?\b/gi],
  ["USO", /\bUSO\b|\boil\b/gi],
  ["CPER", /\bCPER\b|copper/gi],
];

/** Words for each rotation fund (group), for checking the plain read against the map and the picks. */
const GROUP_WORDS: Record<string, RegExp> = {
  XLK: /\b(?:broad )?tech(?:nology)?\b(?! bottom)/i,
  SMH: /\bchips?\b|semiconductors?|\bsemis\b/i,
  XLV: /\bhealth ?care\b/i,
  XLF: /\bfinancials\b/i,
  XLE: /\benergy\b/i,
  XLI: /\bindustrials\b/i,
  XLB: /\bmaterials\b/i,
  XLU: /\butilities\b/i,
  XLP: /\bstaples\b/i,
  XLY: /\bdiscretionary\b|consumer cyclical/i,
  XLC: /\bcommunication/i,
  XLRE: /\breal estate\b/i,
  IGV: /\bsoftware\b/i,
  XBI: /\bbiotech/i,
  GDX: /\bgold\b/i,
  URA: /\buranium\b/i,
  ITA: /\bdefen[cs]e\b|\baerospace\b/i,
  KRE: /\bregional banks?\b/i,
  IBIT: /\bbitcoin\b|\bcrypto/i,
  ARKK: /\bspeculative growth\b/i,
  XRT: /\bretail(?:ers)?\b/i,
  XHB: /\bhomebuilders?\b/i,
  IYT: /\btransports?\b/i,
  IWO: /\bsmall[- ]cap growth\b/i,
  IWN: /\bsmall[- ]cap value\b/i,
  UFO: /\bspace\b/i,
  TAN: /\bsolar\b/i,
};

const MONTH_BEFORE = /\b(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec)[a-z]*\.?\s*$/i;
const HEDGE_BEFORE = /\b(?:near|about|around|roughly|almost|nearly|close to|some|approximately)\s*$|~\s*$/i;
const COMPARE_BEFORE = /\b(?:above|below|under|over|between|beyond|holds|reclaims?|breaks?|loses?)\s*(?:about |near |around |its |the )?$/i;
const NAME_BEFORE = /(?:S&P|Nasdaq|Russell|Dow)\s*$/i; // "S&P 500", "Nasdaq 100"
const UNIT_AFTER = /^(?:-| )?(?:day|days|week|weeks|session|sessions|month|months|year|years|quarter|quarters|point|points|names|stocks|funds|of)\b/i;

interface Clause {
  text: string;
  symbols: string[];
}

function symbolsIn(text: string, known: Set<string>) {
  let rest = text;
  const out: string[] = [];
  for (const [sym, re] of SYMBOL_WORDS) {
    re.lastIndex = 0;
    if (re.test(rest)) {
      out.push(sym);
      re.lastIndex = 0;
      rest = rest.replace(re, " ");
    }
  }
  for (const m of rest.matchAll(/\b[A-Z]{2,5}\b/g)) if (known.has(m[0]) && !out.includes(m[0])) out.push(m[0]);
  return out;
}

/** Splits a field into clauses; a clause with no symbol inherits the previous one's ("They sit above the 50-day"). */
function clauses(text: string, start: string[], known: Set<string>): Clause[] {
  const parts = text.split(/;\s*|(?<=[a-z0-9%)])\.\s+|,\s+/);
  let carry = start;
  return parts
    .filter((p) => p.trim())
    .map((p) => {
      const s = symbolsIn(p, known);
      if (s.length) carry = s;
      return { text: p, symbols: s.length ? s : carry };
    });
}

interface NumberToken {
  value: number;
  decimals: number;
  percent: boolean;
  hedged: boolean;
  compare: boolean;
  raw: string;
}

function numbersIn(text: string): NumberToken[] {
  const out: NumberToken[] = [];
  const re = /(?<![\w.$:])(\d{1,3}(?:,\d{3})+|\d+(?:\.\d+)?)(?![\w:]|\.\d)/g;
  for (const m of text.matchAll(re)) {
    const raw = m[1];
    const i = m.index!;
    const before = text.slice(Math.max(0, i - 24), i);
    const after = text.slice(i + raw.length, i + raw.length + 24);
    const value = Number(raw.replace(/,/g, ""));
    if (MONTH_BEFORE.test(before)) continue; // a date: "November 20"
    if (NAME_BEFORE.test(before)) continue; // part of a name
    if (/^-?\s*(?:and|or|to)\s+\d+(?:\.\d+)?-?\s*(?:day|week)/i.test(after)) continue; // "50- and 200-day"
    if (/^\d{4}$/.test(raw) && value >= 1990 && value <= 2100) continue; // a year
    if (UNIT_AFTER.test(after) && !/^\s*%/.test(after)) continue; // "20-day", "13 weeks", "5 names"
    if (/^\s*(?:AM|PM|a\.m\.|p\.m\.)/i.test(after)) continue;
    const percent = /^\s*%/.test(after) || /^\s*(?:to|and|-|–)\s*\d+(?:\.\d+)?\s*%/.test(after);
    out.push({
      value,
      decimals: raw.includes(".") ? raw.split(".")[1].length : 0,
      percent,
      hedged: HEDGE_BEFORE.test(before) || /^\s*(?:or so|-ish)/.test(after),
      compare: COMPARE_BEFORE.test(before),
      raw: `${raw}${percent && /^\s*%/.test(after) ? "%" : ""}`,
    });
  }
  return out;
}

// ---------------------------------------------------------------------------
// the check
// ---------------------------------------------------------------------------

interface Declared {
  symbol: string;
  value: number;
  where: string;
}

const GAUGE_SERIES: Record<string, string> = { vix: "VIX", tlt: "TLT", hyg: "HYG", kre: "KRE", uup: "UUP", uso: "USO", cper: "CPER" };
/** Gauges where a higher number is the bad side. */
const HIGHER_IS_BAD = new Set(["vix", "uup", "uso"]);

const ACCOUNT_WORDS = /\b(?:my|our|your) (?:account|positions?|shares|puts|calls|holdings?|portfolio)\b|\bcost basis\b|\bP&L\b|\bleverage\b|\bmargin (?:used|balance|call)\b|\bbuying power\b|\baccount value\b/i;

export function factCheck(r: SundayReport, facts: FactSheet, opts: { watchlistSize?: number; stageCounts?: Record<string, number> } = {}): FactCheck {
  const issues: FactIssue[] = [];
  const known = new Set(Object.keys(facts));
  const n = r.narrative;
  let checked = 0;
  let matched = 0;
  let outside = 0;
  const add = (i: FactIssue) => issues.push(i);

  // levels the report itself declares: gauges, watch levels, the rules' tech-bottom lines
  const declared: Declared[] = [];
  for (const g of r.gauges) {
    const s = GAUGE_SERIES[g.id];
    if (!s) continue;
    if (g.good_level !== null) declared.push({ symbol: s, value: g.good_level, where: `${g.name} gauge (better above/below ${g.good_level})` });
    if (g.bad_level !== null) declared.push({ symbol: s, value: g.bad_level, where: `${g.name} gauge (worse past ${g.bad_level})` });
  }
  for (const l of r.watch_levels) declared.push({ symbol: l.symbol, value: l.level, where: `level "${l.label}"` });
  for (const c of r.tech_bottom) if (c.symbol && c.level !== undefined) declared.push({ symbol: c.symbol, value: c.level, where: `tech-bottom "${c.label}"` });

  const factValues = (s: string) => {
    const f = facts[s];
    if (!f) return [] as { value: number; name: string }[];
    return (Object.keys(LEVEL_NAMES) as (keyof SymbolFacts)[]).filter((k) => typeof f[k] === "number").map((k) => ({ value: f[k] as number, name: `${s} ${LEVEL_NAMES[k]}` }));
  };
  const pctValues = (s: string) => {
    const f = facts[s];
    if (!f) return [] as { value: number; name: string }[];
    return (Object.keys(PCT_NAMES) as (keyof SymbolFacts)[]).filter((k) => typeof f[k] === "number").map((k) => ({ value: Math.abs((f[k] as number) * 100), name: `${s} ${PCT_NAMES[k]} ${pct(f[k] as number)}` }));
  };

  // 1. every number in the prose
  const fields: { where: string; text: string; start: string[]; signals?: boolean }[] = [
    { where: "headline", text: n.headline, start: [] },
    { where: "last week", text: n.last_week.summary, start: [] },
    ...n.last_week.events.map((e) => ({ where: `event "${e.title}"`, text: e.result, start: [] })),
    { where: "base case", text: n.this_week.base_case, start: [] },
    ...n.this_week.scenarios.flatMap((s) => [
      { where: `scenario "${s.name}"`, text: s.what, start: [] },
      { where: `scenario "${s.name}" signs`, text: s.signals, start: [], signals: true },
    ]),
    ...n.gauges.flatMap((g) => {
      const s = GAUGE_SERIES[g.id] ? [GAUGE_SERIES[g.id]] : [];
      return [
        { where: `${g.id} gauge reading`, text: g.reading, start: s },
        { where: `${g.id} gauge flip`, text: g.flip, start: s, signals: true },
      ];
    }),
    { where: "plain read: favors", text: n.plain_read.favors, start: [] },
    { where: "plain read: avoid", text: n.plain_read.avoid, start: [] },
    { where: "plain read: watchlist", text: n.plain_read.watchlist, start: [] },
    ...(n.watch_levels ?? []).map((l) => ({ where: `level "${l.label}" why`, text: l.why, start: [l.symbol] })),
    ...(n.brief ? [...(n.brief.plan ?? []), ...(n.brief.avoid ?? []), n.brief.new ?? ""].map((t) => ({ where: "in a hurry", text: t, start: [] as string[] })) : []),
  ];

  const proseLevels: Declared[] = [];
  for (const f of fields) {
    if (!f.text) continue;
    if (/—/.test(f.text)) add({ level: "warn", kind: "style", where: f.where, text: "—", note: "No em dashes (runbook style)." });
    if (ACCOUNT_WORDS.test(f.text)) add({ level: "error", kind: "public", where: f.where, text: f.text.match(ACCOUNT_WORDS)![0], note: "The report is public: nothing about an account." });

    // "27 of 37 names": a watchlist count
    const counted = new Set<number>();
    for (const m of f.text.matchAll(/(\d+) of (?:the )?(\d+)/g)) {
      const a = Number(m[1]);
      const b = Number(m[2]);
      checked++;
      counted.add(a).add(b);
      const stageValues = Object.values(opts.stageCounts ?? {});
      if (opts.watchlistSize && b === opts.watchlistSize && (stageValues.includes(a) || stageValues.some((x, i) => stageValues.some((y, j) => i < j && x + y === a)))) matched++;
      else add({ level: "warn", kind: "number", where: f.where, text: m[0], note: `Not a watchlist count in the data (watchlist ${opts.watchlistSize ?? "?"} names, stages ${JSON.stringify(opts.stageCounts ?? {})}).` });
    }

    for (const c of clauses(f.text, f.start, known)) {
      for (const t of numbersIn(c.text)) {
        if (counted.has(t.value) && /\bof\b/.test(c.text)) continue;
        checked++;
        if (!c.symbols.length || !c.symbols.some((s) => known.has(s))) {
          outside++;
          if (!issues.some((i) => i.level === "info" && i.where === f.where && i.text === c.text.trim()))
            add({ level: "info", kind: "number", where: f.where, text: c.text.trim(), note: "From outside the market data: the reviewer checks it against a source." });
          continue;
        }
        if (t.percent) {
          const tol = (t.decimals > 0 ? 0.06 : 0.55) + (t.hedged ? (t.decimals > 0 ? 0.1 : 1) : 0);
          const cands = c.symbols.flatMap(pctValues);
          if (cands.some((x) => Math.abs(x.value - t.value) <= tol)) matched++;
          else
            add({
              level: "warn",
              kind: "number",
              where: f.where,
              text: `${t.raw} (${c.symbols.join(", ")})`,
              note: `No move of ${t.raw} in the data: ${cands.map((x) => x.name).join("; ") || "no data"}.`,
            });
          continue;
        }
        const tol = Math.max(0.5 * 10 ** -t.decimals + 1e-9, t.hedged ? t.value * 0.004 : 0);
        const facts_ = c.symbols.flatMap(factValues);
        const decl = declared.filter((d) => c.symbols.includes(d.symbol)).map((d) => ({ value: d.value, name: d.where }));
        const all = [...facts_, ...decl];
        const hit = all.find((x) => Math.abs(x.value - t.value) <= tol);
        if (hit) {
          matched++;
          const isPrice = / (?:last close|prior close|close a week ago|close 4 weeks ago)$/.test(hit.name);
          if ((f.signals || t.compare) && !isPrice) proseLevels.push({ symbol: c.symbols[0], value: t.value, where: f.where });
          continue;
        }
        const near = all
          .map((x) => ({ ...x, gap: Math.abs(x.value - t.value) / x.value }))
          .filter((x) => x.gap <= 0.015)
          .sort((a, b) => a.gap - b.gap)[0];
        if (near) {
          add({
            level: "error",
            kind: "number",
            where: f.where,
            text: `${t.raw} (${c.symbols.join(", ")})`,
            note: `Close to but not ${near.name} ${near.value}: quote the data's number, or say what this line is.`,
          });
        } else if (f.signals || t.compare) {
          matched++; // a new threshold the writer chose; checked below against the other lines for the same symbol
          proseLevels.push({ symbol: c.symbols[0], value: t.value, where: f.where });
        } else {
          add({ level: "warn", kind: "number", where: f.where, text: `${t.raw} (${c.symbols.join(", ")})`, note: "Not in the data or the report's levels: check the source." });
        }
      }
    }
  }

  // 2. one line, one number: two numbers within 1% for the same symbol are the same line said two ways
  const lines = [...declared, ...proseLevels];
  // which fact a line quotes, if any (within rounding): two different kinds of fact (a 50-day and a 200-day) are two real lines
  const factOf = (d: Declared) => {
    const f = facts[d.symbol];
    if (!f) return null;
    const near = (Object.keys(LEVEL_NAMES) as (keyof SymbolFacts)[])
      .filter((k) => typeof f[k] === "number" && Math.abs((f[k] as number) - d.value) <= Math.max(0.051, d.value * 0.0015))
      .sort((a, b) => Math.abs((f[a] as number) - d.value) - Math.abs((f[b] as number) - d.value));
    return near[0] ?? null;
  };
  const family = (k: keyof SymbolFacts) => (k.startsWith("low20") ? "low" : k.startsWith("high20") ? "high" : k);
  const seenPair = new Set<string>();
  for (let i = 0; i < lines.length; i++) {
    for (let j = i + 1; j < lines.length; j++) {
      const a = lines[i];
      const b = lines[j];
      if (a.symbol !== b.symbol || a.value === b.value) continue;
      const gap = Math.abs(a.value - b.value) / Math.max(a.value, b.value);
      if (gap <= 0.001 || gap > 0.01) continue;
      const key = `${a.symbol}:${Math.min(a.value, b.value)}:${Math.max(a.value, b.value)}`;
      if (seenPair.has(key)) continue;
      seenPair.add(key);
      const fa = factOf(a);
      const fb = factOf(b);
      if (fa && fb && family(fa) !== family(fb)) continue; // e.g. the 50-day and the 200-day: two real lines
      const named = fa && fb ? ` (${LEVEL_NAMES[fa]} vs ${LEVEL_NAMES[fb]})` : fa ? ` (${a.value} is the ${LEVEL_NAMES[fa]})` : fb ? ` (${b.value} is the ${LEVEL_NAMES[fb]})` : "";
      add({
        level: "error",
        kind: "same-line",
        where: `${a.where} vs ${b.where}`,
        text: `${a.symbol} ${a.value} vs ${b.value}`,
        note: `Two numbers for what reads as one line${named}: pick one and use it everywhere.`,
      });
    }
  }

  // 3. gauges: the colour must agree with the gauge's own lines
  for (const g of r.gauges) {
    if (g.latest === null) continue;
    const badHigh = HIGHER_IS_BAD.has(g.id) || (g.good_level !== null && g.bad_level !== null && g.bad_level > g.good_level);
    const pastBad = g.bad_level !== null && (badHigh ? g.latest >= g.bad_level : g.latest <= g.bad_level);
    const pastGood = g.good_level !== null && (badHigh ? g.latest <= g.good_level : g.latest >= g.good_level);
    if (pastBad && g.status === "green") add({ level: "error", kind: "gauge", where: `${g.name} gauge`, text: `green at ${g.latest}`, note: `It is past its own worse line ${g.bad_level}.` });
    if (pastGood && g.status === "red") add({ level: "error", kind: "gauge", where: `${g.name} gauge`, text: `red at ${g.latest}`, note: `It is past its own better line ${g.good_level}.` });
    // the checklist's line for this symbol (rules section 8) is the gauge's "better" line too
    const tb = r.tech_bottom.find((c) => c.symbol === GAUGE_SERIES[g.id] && c.level !== undefined && /\d+-day$/.test(c.label));
    if (tb && g.good_level !== null && Math.abs(g.good_level - tb.level!) / tb.level! > 0.001 && Math.abs(g.good_level - tb.level!) / tb.level! <= 0.02)
      add({ level: "error", kind: "gauge", where: `${g.name} gauge`, text: `better above ${g.good_level}`, note: `The tech-bottom checklist's line is ${tb.level} (${tb.label}): use it as the gauge's better line so both say the same thing.` });
    if (!g.reading) add({ level: "error", kind: "gauge", where: `${g.name} gauge`, text: "no reading", note: "Every gauge needs a reading." });
  }

  // 4. levels: every level needs a price, and a "floor" that already broke is a line to win back
  for (const l of r.watch_levels) {
    if (l.last === null) add({ level: "error", kind: "number", where: `level "${l.label}"`, text: l.symbol, note: "No price for this symbol in the data." });
    const f = facts[l.symbol];
    if (f?.low20 !== null && f?.low20 !== undefined && l.good_when === "above" && /\b(?:low|floor)\b/i.test(l.label) && !/broken|win back|reclaim/i.test(l.label) && f.low20 < l.level && f.last < l.level)
      add({ level: "warn", kind: "same-line", where: `level "${l.label}"`, text: `${l.symbol} ${l.level}`, note: `Already broken: the 20-day low is ${f.low20} and the last close ${f.last}. Call it a line to win back, not a floor.` });
  }

  // 5. the story: the plain read must agree with the map and the picks
  const quad = new Map(r.rotation.map((x) => [x.symbol, x.quadrant]));
  const groupsIn = (text: string) => Object.entries(GROUP_WORDS).filter(([, re]) => re.test(text)).map(([s]) => s);
  const favored = groupsIn(n.plain_read.favors);
  const avoided = groupsIn(n.plain_read.avoid);
  for (const s of favored) {
    const q = quad.get(s);
    if (q === "Lagging" || q === "Weakening") add({ level: "warn", kind: "story", where: "plain read: favors", text: FUNDS[s]?.name ?? s, note: `${FUNDS[s]?.name ?? s} is ${q} on the rotation map.` });
  }
  for (const s of avoided) {
    const q = quad.get(s);
    if (q === "Leading" && !groupsIn(n.plain_read.favors).includes(s)) add({ level: "warn", kind: "story", where: "plain read: avoid", text: FUNDS[s]?.name ?? s, note: `${FUNDS[s]?.name ?? s} is Leading on the rotation map.` });
  }
  const cand = new Map(r.candidates.map((c) => [c.symbol, c]));
  const pickGroups = new Map<string, string[]>();
  for (const p of r.picks) {
    const g = cand.get(p.symbol)?.group;
    if (!g) continue;
    if (avoided.includes(g)) add({ level: "error", kind: "story", where: "plain read: avoid", text: `${p.symbol} (${FUNDS[g]?.name ?? g})`, note: "A top pick sits in a group the plain read says to avoid." });
    if (!favored.includes(g) && !(n.brief?.plan ?? []).some((t) => GROUP_WORDS[g]?.test(t))) pickGroups.set(g, [...(pickGroups.get(g) ?? []), p.symbol]);
  }
  for (const [g, syms] of pickGroups)
    add({ level: "warn", kind: "story", where: "plain read: favors", text: FUNDS[g]?.name ?? g, note: `The picks include ${syms.join(", ")} in ${FUNDS[g]?.name ?? g}, but the favored groups leave it out.` });
  const neverSell = r.candidates.filter((c) => c.source === "Watchlist" && c.pref === 10);
  const missing = neverSell.filter((c) => !new RegExp(`\\b${c.symbol}\\b`).test(n.plain_read.watchlist) && !n.plain_read.watchlist.toLowerCase().includes((c.name.split(/[ ,.]/)[0] || c.symbol).toLowerCase()));
  if (missing.length) add({ level: "warn", kind: "story", where: "plain read: watchlist", text: missing.map((c) => c.symbol).join(", "), note: "Never-sell names (below the 200-day on the lower band) the plain read doesn't mention." });
  const labels = new Set(r.watch_levels.map((l) => l.label.toLowerCase()));
  for (const d of n.brief?.danger ?? [])
    if (!labels.has(d.toLowerCase())) add({ level: "error", kind: "story", where: "in a hurry: danger", text: d, note: "Not the label of any watch level: use a label from watch_levels exactly." });
  if (!n.brief) add({ level: "warn", kind: "story", where: "in a hurry", text: "no brief", note: "The narrative has no brief: the page falls back to the plain read." });
  const likely = n.this_week.scenarios.filter((s) => s.likelihood === "likely").length;
  if (n.this_week.scenarios.length && likely !== 1) add({ level: "warn", kind: "story", where: "scenarios", text: `${likely} likely`, note: "Exactly one scenario should be the likely one (the base case)." });

  // 6. calendar: one copy, inside the week, the monthly expiration when it falls this week
  const sameCal = JSON.stringify([...(n.calendar ?? [])].map((c) => c.date + c.title).sort()) === JSON.stringify(r.calendar.map((c) => c.date + c.title).sort());
  if (!sameCal) add({ level: "error", kind: "calendar", where: "calendar", text: "two calendars", note: "The narrative's calendar and the report's differ." });
  const end = new Date(`${r.week_of}T12:00:00Z`);
  end.setUTCDate(end.getUTCDate() + 7);
  const endStr = end.toISOString().slice(0, 10);
  for (const c of r.calendar) if (c.date < r.week_of || c.date > endStr) add({ level: "warn", kind: "calendar", where: "calendar", text: `${c.date} ${c.title}`, note: "Outside this week (Monday to next Monday)." });
  const fri = new Date(`${r.week_of}T12:00:00Z`);
  fri.setUTCDate(fri.getUTCDate() + 4);
  if (fri.getUTCDate() >= 15 && fri.getUTCDate() <= 21 && !r.calendar.some((c) => c.kind === "opex"))
    add({ level: "warn", kind: "calendar", where: "calendar", text: "monthly expiration", note: "The third Friday is this week: add monthly options expiration." });

  return { version: 1, checked, matched, outside, issues, cross: [] };
}

// ---------------------------------------------------------------------------
// second source
// ---------------------------------------------------------------------------

/** Compares our closes (or day-to-day moves) with a second source on the dates both have. */
export function crossCheck(bars: Record<string, Bar[]>, vix: Bar[], sources: CrossSource[]): FactCheck["cross"] {
  return sources.map((src) => {
    const ours = src.symbol === "VIX" ? vix : (bars[src.symbol] ?? []);
    const byDate = new Map(ours.map((b, i) => [b.date, i]));
    const theirs = new Map(src.rows.map((r) => [r.date, r.value]));
    let worst: number | null = null;
    let compared = 0;
    for (const row of src.rows.slice(-10)) {
      const i = byDate.get(row.date);
      if (i === undefined) continue;
      let gap: number;
      if (src.kind === "close") gap = Math.abs(ours[i].close / row.value - 1);
      else {
        if (i === 0) continue;
        const prevDate = ours[i - 1].date;
        const prev = theirs.get(prevDate);
        if (prev === undefined) continue;
        gap = Math.abs(ours[i].close / ours[i - 1].close - 1 - (row.value / prev - 1));
      }
      compared++;
      worst = worst === null ? gap : Math.max(worst, gap);
    }
    // closes within 0.3%; daily moves of a fund vs its index within 0.25 points (dividends, tracking)
    const ok = compared > 0 && worst !== null && worst <= (src.kind === "close" ? 0.003 : 0.0025);
    return { source: src.source, symbol: src.symbol, compared, worst: worst === null ? null : r4(worst), ok };
  });
}

/** Parses a FRED graph CSV ("DATE,VALUE" rows, "." for no value). */
export function parseFredCsv(text: string): { date: string; value: number }[] {
  return text
    .split(/\r?\n/)
    .slice(1)
    .map((l) => l.split(","))
    .filter((p) => p.length >= 2 && /^\d{4}-\d{2}-\d{2}$/.test(p[0]) && p[1] !== "." && p[1] !== "")
    .map((p) => ({ date: p[0], value: Number(p[1]) }))
    .filter((r) => Number.isFinite(r.value));
}

/** The second-source series the build fetches: VIX closes, and the S&P 500 and Nasdaq 100 daily moves. */
export const FRED_SERIES: { id: string; symbol: string; kind: CrossSource["kind"] }[] = [
  { id: "VIXCLS", symbol: "VIX", kind: "close" },
  { id: "SP500", symbol: "SPY", kind: "return" },
  { id: "NASDAQ100", symbol: "QQQ", kind: "return" },
];
