// Pure: every race's cumulative return on one chart, plus Kyle's Individual account, rebased to a common start.
// Races start on different Mondays, so each line is measured from the chosen start (or from its own start, if later).

export interface RaceCurve {
  slug: string;
  name: string;
  starts_on: string; // yyyy-mm-dd
  retired_on: string | null;
  /** Friday results (week 0 optional): cumulative return of the bot and of Kyle since starts_on. */
  points: { date: string; ai: number; opp: number | null }[];
}

export interface OverlaySeries {
  key: string; // the race slug, or "kyle"
  name: string;
  slot: number | null; // categorical color slot (1–8), null for Kyle and past the 8th race
}

export type OverlayRow = { date: string } & Record<string, number | string | null>;

type Pt = { date: string; g: number }; // growth of $1

const day = (d: string) => d.slice(0, 10);

/** Growth series for one race's bot, starting at 1 on its start date. */
function botGrowth(c: RaceCurve): Pt[] {
  const pts = c.points.map((p) => ({ date: day(p.date), g: 1 + p.ai })).sort((a, b) => a.date.localeCompare(b.date));
  const start = day(c.starts_on);
  return pts[0]?.date === start ? pts : [{ date: start, g: 1 }, ...pts.filter((p) => p.date > start)];
}

/** Kyle's account as one growth series, chained across races (they all track the same Individual account from their own start). */
export function kyleGrowth(curves: RaceCurve[]): Pt[] {
  const out = new Map<string, number>();
  for (const c of [...curves].filter((c) => c.points.some((p) => p.opp !== null)).sort((a, b) => a.starts_on.localeCompare(b.starts_on))) {
    const start = day(c.starts_on);
    const known = [...out.keys()].filter((d) => d <= start).sort();
    const g0 = known.length ? out.get(known.at(-1)!)! : 1;
    if (!out.has(start)) out.set(start, g0);
    for (const p of c.points) if (p.opp !== null && !out.has(day(p.date))) out.set(day(p.date), g0 * (1 + p.opp));
  }
  return [...out].map(([date, g]) => ({ date, g })).sort((a, b) => a.date.localeCompare(b.date));
}

/** Value on a date: the last point on or before it, none before the first point or after the last. */
function at(pts: Pt[], d: string): number | null {
  if (!pts.length || d < pts[0].date || d > pts.at(-1)!.date) return null;
  let v = pts[0].g;
  for (const p of pts) if (p.date <= d) v = p.g;
  return v;
}

/** Start dates worth offering: each date a race with results started on. The default is the latest, where every line starts together. */
export function overlayStarts(curves: RaceCurve[]): string[] {
  return [...new Set(curves.filter((c) => c.points.some((p) => p.date > c.starts_on)).map((c) => day(c.starts_on)))].sort();
}

/**
 * Rows for a line chart from `from`: one row per date (the start, then each Friday), a column per race slug plus "kyle".
 * A line that started after `from` begins at zero on its own start.
 */
export function buildOverlay(curves: RaceCurve[], from: string): { rows: OverlayRow[]; series: OverlaySeries[] } {
  const ordered = [...curves].sort((a, b) => a.starts_on.localeCompare(b.starts_on) || a.slug.localeCompare(b.slug));
  const lines: { key: string; pts: Pt[] }[] = [
    { key: "kyle", pts: kyleGrowth(curves) },
    ...ordered.filter((c) => c.points.length).map((c) => ({ key: c.slug, pts: botGrowth(c) })),
  ];
  const dates = [...new Set([from, ...lines.flatMap((l) => l.pts.map((p) => p.date))])].filter((d) => d >= from).sort();
  const rows: OverlayRow[] = dates.map((date) => ({ date }));
  const shown = new Set<string>();
  for (const l of lines) {
    if (!l.pts.length || l.pts.at(-1)!.date < from) continue;
    const base = l.pts[0].date <= from ? at(l.pts, from) : 1;
    if (!base) continue;
    for (const r of rows) {
      const v = at(l.pts, r.date);
      r[l.key] = v === null ? null : v / base - 1;
    }
    shown.add(l.key);
  }
  const series: OverlaySeries[] = [
    ...(shown.has("kyle") ? [{ key: "kyle", name: "Kyle (Individual)", slot: null }] : []),
    // Color follows the race (its place among all races), never its rank or what's shown.
    ...ordered.flatMap((c, i) => (shown.has(c.slug) ? [{ key: c.slug, name: shortName(c), slot: i < 8 ? i + 1 : null }] : [])),
  ];
  return { rows, series };
}

/** "Ashe (Skynet): the calls only, 3%" → "Ashe"; the AI-vs-Kyle race → "AI". */
export function shortName(c: Pick<RaceCurve, "slug" | "name">) {
  if (c.slug === "ai-vs-kyle") return "AI";
  return c.name.split(" (")[0].split(":")[0].trim();
}
