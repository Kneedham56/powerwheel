/**
 * Round 15: the point-in-time group map, the stress series and their lookups (levers.groups, levers.stress).
 *
 * Built from daily bars only by `node skynet/groups-map.mjs` (run from a worktree root), which writes
 * data/skynet/r15/map.json and data/skynet/r15/stress.json (local, gitignored):
 * - map: every Friday, each stock joins the sector or industry fund (rules.ts FUNDS minus the broad-market ones)
 *   whose daily returns over SPY correlate most with the stock's over the last 126 sessions (under 0.3 = no group);
 *   `placebo` is the same labels shuffled across stocks each week. Per fund: its live-style quadrant (13-week and
 *   4-week return vs SPY), and `flow` (20-day ÷ 120-day dollar volume − 1, signed by its 4-week return vs SPY).
 * - stress: credit (HYG ÷ IEF under its 50-day), curve (VIX over VIX3M), defensive (XLU, XLP, XLV's mean 13-week
 *   return ahead of SPY's); stress = 2 of the 3.
 */
import { existsSync, readFileSync } from "node:fs";

export interface GroupMap {
  dates: string[];
  funds: string[];
  group: Record<string, string>;
  placebo: Record<string, string>;
  acc: Record<string, (number | null)[]>;
  fundState: Record<string, { q: string; fresh: string; flow: (number | null)[] }>;
}
export interface StressRow {
  date: string;
  credit: number | null;
  curve: number | null;
  defensive: number | null;
  stress: number | null;
}

const DIR = "data/skynet/r15";
let flowCache: { dates: string[]; w1: Record<string, (number | null)[]>; w2: Record<string, (number | null)[]> } | null = null;

/** levers.whales (round 15 T3c): options flow per stock per Friday, built by data/skynet/r15/flow.mjs (local). */
export function loadFlow() {
  if (flowCache) return flowCache;
  const f = `${DIR}/flow.json`;
  if (!existsSync(f)) throw new Error(`levers.whales needs ${f}`);
  return (flowCache = JSON.parse(readFileSync(f, "utf8")) as NonNullable<typeof flowCache>);
}

/** A stock's options flow as of the last Friday before `date`: w1 = bullish flow surprise, w2 = 1 on a whale week. */
export function whaleAt(F: ReturnType<typeof loadFlow>, symbol: string, date: string): { w1: number | null; w2: number | null } {
  const w = before(F.dates, date);
  return { w1: w < 0 ? null : (F.w1[symbol]?.[w] ?? null), w2: w < 0 ? null : (F.w2[symbol]?.[w] ?? null) };
}
let mapCache: GroupMap | null = null;
let stressCache: StressRow[] | null = null;
let stressDates: string[] | null = null;

export function loadGroupMap(): GroupMap {
  if (mapCache) return mapCache;
  const f = `${DIR}/map.json`;
  if (!existsSync(f)) throw new Error(`levers.groups needs ${f}: run node skynet/groups-map.mjs first`);
  return (mapCache = JSON.parse(readFileSync(f, "utf8")) as GroupMap);
}

export function loadStress(): StressRow[] {
  if (stressCache) return stressCache;
  const f = `${DIR}/stress.json`;
  if (!existsSync(f)) throw new Error(`levers.stress needs ${f}: run node skynet/groups-map.mjs first`);
  return (stressCache = JSON.parse(readFileSync(f, "utf8")) as StressRow[]);
}

/** Index of the last row dated strictly before `date` (Friday's map for a Sunday or Monday run), or -1. */
function before(dates: string[], date: string) {
  let lo = 0;
  let hi = dates.length - 1;
  let b = -1;
  while (lo <= hi) {
    const m = (lo + hi) >> 1;
    if (dates[m] < date) {
      b = m;
      lo = m + 1;
    } else hi = m - 1;
  }
  return b;
}

/** A stock's group fund and that fund's flow, as of the last Friday before `date`. */
export function groupAt(M: GroupMap, symbol: string, date: string, placebo = false): { group: string | null; flow: number | null } {
  const w = before(M.dates, date);
  const code = w < 0 ? undefined : (placebo ? M.placebo : M.group)[symbol]?.[w];
  if (!code || code === ".") return { group: null, flow: null };
  const group = M.funds[code.charCodeAt(0) - 65];
  return { group, flow: M.fundState[group]?.flow[w] ?? null };
}

/** The stress series' flag as of the last Friday before `date`, read `shift` weeks earlier (a placebo when > 0). */
export function stressAt(S: StressRow[], date: string, shift = 0): number | null {
  stressDates ??= S.map((r) => r.date);
  const i = before(stressDates, date);
  const j = i - shift;
  return i < 0 || j < 0 ? null : S[j].stress;
}
