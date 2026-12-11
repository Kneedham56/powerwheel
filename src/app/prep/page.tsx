import type { Metadata } from "next";
import Link from "next/link";
import type { ReactNode } from "react";
import { param } from "@/components/ui";
import { Sparkline } from "@/components/prep/Sparkline";
import { loadPrep, type LogRow, loadSkynetPicks, type SkynetPicks } from "@/lib/prep-db";
import { buildBrief, type Brief, type CalendarItem, type CandidateRow, type Check, type SundayReport, type WatchLevel, type WednesdayReport } from "@/lib/prep";
import { errorsOf, warningsOf, type FactCheck } from "@/lib/prep-check";
import { dayLabel } from "@/lib/rules";
import { KylePicks, KyleCells, KYLE_COLUMNS } from "@/components/prep/KylePicks";

// Public page: market and watchlist data only (see proxy.ts). Nothing here may describe an account.

export const metadata: Metadata = {
  title: "Weekly prep · PowerWheel",
  description: "What happened last week, what's ahead this week, and where to sell puts.",
};

const spct = (n: number | null | undefined, d = 1) => (n === null || n === undefined ? "—" : `${n >= 0 ? "+" : ""}${(n * 100).toFixed(d)}%`);
const pctU = (n: number | null | undefined, d = 1) => (n === null || n === undefined ? "—" : `${(n * 100).toFixed(d)}%`);
const px = (n: number | null | undefined) =>
  n === null || n === undefined ? "—" : n < 0.1 ? n.toFixed(3) : n < 10 ? n.toFixed(2) : n.toLocaleString("en-US", { maximumFractionDigits: 2 });
const sign = (n: number | null | undefined) => (!n ? "" : n > 0 ? "text-gain" : "text-loss");

const QUAD_CLS: Record<string, string> = {
  Leading: "bg-gain/15 text-gain",
  Improving: "bg-accent/15 text-accent",
  Weakening: "bg-amber-500/15 text-amber-600 dark:text-amber-400",
  Lagging: "bg-foreground/10 text-muted",
};
const STATUS_CLS: Record<string, string> = {
  green: "bg-gain/15 text-gain",
  yellow: "bg-amber-500/15 text-amber-600 dark:text-amber-400",
  red: "bg-loss/15 text-loss",
};
const stageCls = (s: string) =>
  s === "Leader" || s === "Leader pulling back" ? "bg-gain/15 text-gain" : s === "Turning up" ? "bg-accent/15 text-accent" : s === "Breaking down" ? "bg-amber-500/15 text-amber-600 dark:text-amber-400" : s === "Downtrend" ? "bg-loss/15 text-loss" : "bg-foreground/10 text-muted";
const callCls = (p: number) => (p <= 2 ? "bg-gain/15 text-gain" : p === 3 ? "bg-accent/15 text-accent" : p <= 5 || p === 7 ? "bg-amber-500/15 text-amber-600 dark:text-amber-400" : p === 8 || p === 10 ? "bg-loss/15 text-loss" : "bg-foreground/10 text-muted");

function Pill({ children, cls }: { children: ReactNode; cls?: string }) {
  return <span className={`pill whitespace-nowrap ${cls ?? "bg-foreground/10 text-muted"}`}>{children}</span>;
}

/** Detail that stays out of the way until asked for. */
function More({ label, children, open }: { label: string; children: ReactNode; open?: boolean }) {
  return (
    <details className="group" open={open}>
      <summary className="cursor-pointer list-none text-sm text-accent hover:underline">
        <span className="group-open:hidden">▸ {label}</span>
        <span className="hidden group-open:inline">▾ Hide</span>
      </summary>
      <div className="mt-3 space-y-4">{children}</div>
    </details>
  );
}

function Section({ id, title, note, children }: { id: string; title: string; note?: ReactNode; children: ReactNode }) {
  return (
    <section id={id} className="scroll-mt-4 space-y-3">
      <div>
        <h2 className="text-lg font-semibold tracking-tight">{title}</h2>
        {note && <p className="mt-0.5 max-w-3xl text-sm text-muted">{note}</p>}
      </div>
      {children}
    </section>
  );
}

function weekRange(weekOf: string) {
  const fri = new Date(`${weekOf}T12:00:00Z`);
  fri.setUTCDate(fri.getUTCDate() + 4);
  return `${dayLabel(weekOf)} to ${dayLabel(fri.toISOString().slice(0, 10))}`;
}

/** Skynet's picks: the week's top stocks by steady up weeks + 12-month momentum (what the Skynet bots trade). */
function SkynetPicksCard({ p }: { p: SkynetPicks }) {
  const pc = (n: number | null) => (n === null ? "—" : `${n >= 0 ? "+" : ""}${(n * 100).toFixed(0)}%`);
  return (
    <section id="skynet" className="card scroll-mt-4 space-y-2 border-accent/40">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="text-lg font-semibold tracking-tight">Skynet&apos;s picks this week</h2>
        <span className="text-xs text-muted">
          week of {dayLabel(p.week_of)} · closes through {dayLabel(p.as_of)} · {p.passed} stocks passed the $100M/day size test{p.vix !== null ? ` · VIX ${p.vix.toFixed(1)}` : ""}
        </span>
      </div>
      <p className="max-w-3xl text-xs text-muted">
        Stocks that climbed in many small, steady weeks over the past year (share of up weeks + 12-month return, skipping the last month). The top 10 are the share book; the top names, minus any
        reporting earnings before Friday, get the weekly calls. No ETFs.
      </p>
      <div className="overflow-x-auto">
        <table className="w-full text-right text-sm tabular-nums">
          <thead className="text-xs text-muted">
            <tr className="border-b border-border">
              <th className="py-1.5 text-left font-medium">#</th>
              <th className="text-left font-medium">Stock</th>
              <th className="font-medium">Up weeks (1y)</th>
              <th className="font-medium">12-month momentum</th>
              <th className="font-medium">Last close</th>
            </tr>
          </thead>
          <tbody>
            {p.top.map((t, i) => (
              <tr key={t.symbol} className={`border-b border-border/60 ${i < 10 ? "" : "text-muted"}`}>
                <td className="py-1 text-left text-muted">{i + 1}</td>
                <td className="text-left font-medium">{t.symbol}</td>
                <td>{t.smooth === null ? "—" : `${Math.round(t.smooth * 100)}%`}</td>
                <td className={t.mom12 !== null && t.mom12 >= 0 ? "text-gain" : "text-loss"}>{pc(t.mom12)}</td>
                <td>{t.price.toLocaleString("en-US", { maximumFractionDigits: 2 })}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

export default async function PrepPage({ searchParams }: PageProps<"/prep">) {
  const sp = await searchParams;
  const { sunday, wednesday, weeks, log, kyleLog } = await loadPrep(param(sp, "week"));
  const picks = await loadSkynetPicks(param(sp, "week") ?? undefined);

  if (!sunday) {
    return (
      <div className="card max-w-xl space-y-2">
        <h1 className="text-xl font-semibold">Weekly prep</h1>
        <p className="text-sm text-muted">No report yet. The first one appears after the Sunday run.</p>
      </div>
    );
  }
  const r = sunday;
  const brief = r.brief ?? buildBrief(r);
  const nav = [
    ["hurry", "In a hurry"],
    wednesday && ["midweek", "Midweek check"],
    ["picks", "Top picks"],
    r.kyle && ["kyle", "Kyle's picks"],
    ["this-week", "This week"],
    ["weather", "Market weather"],
    ["last-week", "Last week"],
    ["rotation", "Rotation"],
    ["watchlist", "Watchlist"],
    picks && ["skynet", "Skynet's picks"],
    ["scoreboard", "Scoreboard"],
    ["fact-check", "Fact-check"],
  ].filter(Boolean) as [string, string][];

  return (
    <div className="space-y-10">
      <header className="space-y-3">
        <div className="text-xs font-medium uppercase tracking-wide text-muted">Week of {weekRange(r.week_of)}</div>
        <p className="text-xs text-muted">
          Prices through the {dayLabel(r.as_of)} close · built {dayLabel(r.run_date)} · rules {r.rules_version} · puts expire {dayLabel(r.expiry)}
        </p>
        <nav className="flex flex-wrap gap-1.5">
          {nav.map(([id, label]) => (
            <a key={id} href={`#${id}`} className="rounded-full border border-border px-3 py-1 text-xs text-muted hover:text-foreground">
              {label}
            </a>
          ))}
        </nav>
      </header>

      <Hurry b={brief} w={wednesday} />

      {wednesday && <Midweek w={wednesday} />}

      <Picks r={r} />
      {r.kyle && <KylePicks k={r.kyle} log={kyleLog} />}
      <ThisWeek r={r} showRead={!!r.narrative.brief} />
      <Weather r={r} />
      <LastWeek r={r} log={log} />
      <Rotation r={r} b={brief} />
      <Watchlist rows={r.candidates} read={r.narrative.plain_read.watchlist} kyle={r.kyle} />
      {picks && <SkynetPicksCard p={picks} />}
      <Scoreboard log={log} />
      <FactCheckPanel fc={r.fact_check ?? null} />

      {weeks.length > 1 && (
        <section className="space-y-2">
          <h2 className="text-sm font-medium text-muted">Earlier weeks</h2>
          <div className="flex flex-wrap gap-1.5">
            {weeks.map((w) => (
              <Link
                key={w}
                href={`/prep?week=${w}`}
                className={`rounded-full border px-3 py-1 text-xs ${w === r.week_of ? "border-accent bg-accent text-white" : "border-border text-muted hover:text-foreground"}`}
              >
                {dayLabel(w)}
              </Link>
            ))}
          </div>
        </section>
      )}
      <p className="text-xs text-muted">
        A rule-of-thumb read of public market data, not advice. The rules are in{" "}
        <a className="underline" href="https://github.com/Kneedham56/powerwheel/blob/main/docs/RULES.md">docs/RULES.md</a>.
      </p>
    </div>
  );
}

// ---------------------------------------------------------------------------
// In a hurry: the 30-second version

function Hurry({ b, w }: { b: Brief; w: WednesdayReport | null }) {
  // on a midweek check, the danger levels show Tuesday's close
  const wed = new Map((w?.watch_levels ?? []).map((l) => [l.label, l]));
  const danger = b.danger.map((l) => {
    const x = wed.get(l.label);
    if (!x || x.last === null) return l;
    return { ...l, last: x.last, ok: x.ok, gap: (l.good_when === "above" ? x.last / l.level : l.level / x.last) - 1 };
  });
  const today = new Date().toLocaleDateString("en-CA", { timeZone: "America/New_York" });
  const strongest = b.leading.slice(0, 6);
  return (
    <section id="hurry" className="card scroll-mt-4 space-y-5 border-accent/50">
      <div>
        <div className="mb-1 text-xs font-medium uppercase tracking-wide text-accent">In a hurry</div>
        <h1 className="max-w-4xl text-xl font-semibold leading-snug tracking-tight sm:text-2xl">{b.headline}</h1>
        {b.new && (
          <p className="mt-2 max-w-3xl text-sm">
            <span className="font-medium">New this week: </span>
            {b.new}
          </p>
        )}
      </div>

      <div className="grid gap-5 lg:grid-cols-2">
        <div className="space-y-4 text-sm">
          <div>
            <h3 className="mb-1.5 text-xs font-medium uppercase tracking-wide text-gain">Do this week</h3>
            <ul className="list-disc space-y-1 pl-5">
              {b.plan.map((t, i) => (
                <li key={i}>{t}</li>
              ))}
              {b.sizing.map((t, i) => (
                <li key={`s${i}`}>{t}</li>
              ))}
            </ul>
            {b.picks.length > 0 && (
              <div className="mt-2 flex flex-wrap gap-1.5">
                {b.picks.map((p) => (
                  <a key={p.symbol} href="#picks" className="rounded-md border border-border px-2 py-1 text-xs tabular-nums hover:border-accent">
                    <span className="font-semibold">{p.symbol}</span> {px(p.strike)}p · {pctU(p.premium_weekly, 2)}/wk · {pctU(p.cushion)} cushion
                  </a>
                ))}
              </div>
            )}
            {b.kyle && b.kyle.length > 0 && (
              <div className="mt-2 flex flex-wrap items-center gap-1.5">
                <span className="text-xs text-muted">Kyle&apos;s picks:</span>
                {b.kyle.map((p) => (
                  <a key={p.symbol} href="#kyle" className="rounded-md border border-border px-2 py-1 text-xs tabular-nums hover:border-accent">
                    <span className="font-semibold">{p.symbol}</span> {px(p.strike)}p · {pctU(p.roc, 2)}/wk · {pctU(p.otm)} out
                    {p.cushion_em !== null ? ` · ${p.cushion_em.toFixed(1)} EM` : ""}
                    {p.tier === "top" ? " · top" : ""}
                    {p.earnings ? " · earnings" : ""}
                  </a>
                ))}
              </div>
            )}
            {(strongest.length > 0 || b.improving.length > 0) && (
              <p className="mt-2 text-xs text-muted">
                {strongest.length > 0 && (
                  <>
                    Strongest groups: {strongest.join(", ")}
                    {b.leading.length > strongest.length ? ` (+${b.leading.length - strongest.length} more leading)` : ""}.{" "}
                  </>
                )}
                {b.improving.length > 0 && <>Turning up: {b.improving.join(", ")}.</>}
              </p>
            )}
          </div>
          <div>
            <h3 className="mb-1.5 text-xs font-medium uppercase tracking-wide text-loss">Avoid</h3>
            <ul className="list-disc space-y-1 pl-5">
              {b.avoid.map((t, i) => (
                <li key={i}>{t}</li>
              ))}
              {b.never_sell.length > 0 && <li>No puts on {b.never_sell.join(", ")}: below the 200-day on the lower band.</li>}
            </ul>
            {b.lagging.length > 0 && <p className="mt-2 text-xs text-muted">Lagging: {b.lagging.join(", ")}.</p>}
          </div>
        </div>

        <div className="space-y-4 text-sm">
          {danger.length > 0 && (
            <div>
              <h3 className="mb-1.5 text-xs font-medium uppercase tracking-wide text-amber-600 dark:text-amber-400">
                Danger levels{w ? ` · ${dayLabel(w.as_of)} close` : ""}
              </h3>
              <table className="w-full tabular-nums">
                <tbody>
                  {danger.map((l) => {
                    const near = l.ok && l.gap !== null && l.gap < 0.015;
                    return (
                      <tr key={l.label} className="border-b border-border last:border-0" title={l.why}>
                        <td className="py-1.5 pr-2">
                          {l.label}
                          <div className="text-xs text-muted">
                            {l.symbol} {l.good_when === "above" ? "must hold above" : "must stay under"} {px(l.level)}
                          </div>
                        </td>
                        <td className="py-1.5 text-right">
                          {px(l.last)}
                          <div className="text-xs text-muted">{l.gap === null ? "" : `${pctU(Math.abs(l.gap))} ${l.gap >= 0 ? "to spare" : "past it"}`}</div>
                        </td>
                        <td className="py-1.5 pl-2 text-right">
                          {l.ok === null ? (
                            <Pill>no price</Pill>
                          ) : (
                            <Pill cls={!l.ok ? "bg-loss/15 text-loss" : near ? "bg-amber-500/15 text-amber-600 dark:text-amber-400" : "bg-gain/15 text-gain"}>
                              {!l.ok ? "broken" : near ? "close" : "holding"}
                            </Pill>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
          {b.dates.length > 0 && (
            <div>
              <h3 className="mb-1.5 text-xs font-medium uppercase tracking-wide text-muted">Key dates</h3>
              <ul className="space-y-1">
                {b.dates.map((d, i) => (
                  <li key={i} className={`flex gap-2 ${d.date < today ? "text-muted line-through" : ""}`}>
                    <span className="w-36 shrink-0 whitespace-nowrap text-xs tabular-nums text-muted">
                      {dayLabel(d.date)} {d.time}
                    </span>
                    <span>{d.title}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}
          {b.changes.length > 0 && (
            <div>
              <h3 className="mb-1.5 text-xs font-medium uppercase tracking-wide text-muted">Moved on the rotation map</h3>
              <div className="flex flex-wrap gap-1.5">
                {b.changes.map((c) => (
                  <Pill key={c.name} cls={QUAD_CLS[c.to]}>
                    {c.name} → {c.to}
                  </Pill>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>
    </section>
  );
}

function ReadRow({ label, tone, text }: { label: string; tone: string; text: string }) {
  return (
    <div>
      <div className={`mb-1 text-xs font-medium uppercase tracking-wide ${tone}`}>{label}</div>
      <p>{text}</p>
    </div>
  );
}

// ---------------------------------------------------------------------------

function Midweek({ w }: { w: WednesdayReport }) {
  return (
    <Section id="midweek" title={`Midweek check · ${dayLabel(w.run_date)}`} note={`Prices through the ${dayLabel(w.as_of)} close, compared with Sunday's report.`}>
      <div className="card space-y-3 border-accent/40">
        <p className="text-base font-medium">{w.narrative.headline}</p>
        <div className="grid gap-3 text-sm md:grid-cols-3">
          <ReadRow label="So far" tone="text-muted" text={w.narrative.so_far} />
          <ReadRow label="What's left" tone="text-muted" text={w.narrative.whats_left} />
          <ReadRow label="Into Friday" tone="text-muted" text={w.narrative.outlook} />
        </div>
      </div>
      <More label="Levels, picks and moves since Sunday">
      <div className="grid gap-4 lg:grid-cols-2">
        <div className="card">
          <h3 className="mb-2 text-sm font-medium">Levels we&apos;re watching</h3>
          <Levels levels={w.watch_levels} showChange />
        </div>
        <div className="space-y-4">
          <div className="card">
            <h3 className="mb-2 text-sm font-medium">Since Sunday</h3>
            <table className="w-full text-sm tabular-nums">
              <tbody>
                {w.indices.map((i) => (
                  <tr key={i.symbol} className="border-b border-border last:border-0">
                    <td className="py-1">
                      {i.symbol} <span className="text-xs text-muted">{i.name}</span>
                    </td>
                    <td className={`py-1 text-right ${sign(i.since_sunday)}`}>{spct(i.since_sunday)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {w.picks.length > 0 && (
            <div className="card">
              <h3 className="mb-2 text-sm font-medium">Sunday&apos;s picks</h3>
              <div className="flex flex-wrap gap-1.5">
                {w.picks.map((p) => (
                  <Pill key={p.symbol} cls={p.status === "safe" ? "bg-gain/15 text-gain" : p.status === "close" ? "bg-amber-500/15 text-amber-600 dark:text-amber-400" : p.status === "under" ? "bg-loss/15 text-loss" : undefined}>
                    {p.symbol} {p.strike}p · {p.status === "under" ? "under the strike" : p.status === "close" ? "within 1 ATR" : p.status === "safe" ? `${pctU(p.cushion)} cushion` : "no price"}
                  </Pill>
                ))}
              </div>
            </div>
          )}
          {w.kyle_picks && w.kyle_picks.length > 0 && (
            <div className="card">
              <h3 className="mb-2 text-sm font-medium">Sunday&apos;s Kyle picks</h3>
              <div className="flex flex-wrap gap-1.5">
                {w.kyle_picks.map((p) => (
                  <Pill key={p.symbol} cls={p.status === "safe" ? "bg-gain/15 text-gain" : p.status === "close" ? "bg-amber-500/15 text-amber-600 dark:text-amber-400" : p.status === "under" ? "bg-loss/15 text-loss" : undefined}>
                    {p.symbol} {p.strike}p ·{" "}
                    {p.status === "under" ? "under the strike" : p.status === "close" ? "within 1 ATR" : p.status === "safe" ? `${pctU(p.cushion)} cushion${p.cushion_em !== null ? `, ${p.cushion_em.toFixed(1)} EM` : ""}` : "no price"}
                  </Pill>
                ))}
              </div>
            </div>
          )}
          {(w.rotation_changes.length > 0 || w.movers.length > 0) && (
            <div className="card space-y-2 text-sm">
              {w.rotation_changes.length > 0 && (
                <div>
                  <div className="mb-1 text-xs font-medium text-muted">Rotation moves since Sunday</div>
                  <div className="flex flex-wrap gap-1.5">
                    {w.rotation_changes.map((c) => (
                      <Pill key={c.symbol} cls={QUAD_CLS[c.to]}>
                        {c.name}: {c.from} → {c.to}
                      </Pill>
                    ))}
                  </div>
                </div>
              )}
              {w.movers.length > 0 && (
                <div>
                  <div className="mb-1 text-xs font-medium text-muted">Biggest watchlist moves since Sunday</div>
                  <div className="flex flex-wrap gap-1.5">
                    {w.movers.map((m) => (
                      <Pill key={m.symbol} cls={m.since_sunday >= 0 ? "bg-gain/15 text-gain" : "bg-loss/15 text-loss"}>
                        {m.symbol} {spct(m.since_sunday)}
                      </Pill>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      </div>
      {w.calendar.length > 0 && (
        <div className="card">
          <h3 className="mb-2 text-sm font-medium">Still ahead this week</h3>
          <Calendar items={w.calendar} />
        </div>
      )}
      </More>
    </Section>
  );
}

// ---------------------------------------------------------------------------

function LastWeek({ r, log }: { r: SundayReport; log: LogRow[] }) {
  const prevWeek = new Date(`${r.week_of}T12:00:00Z`);
  prevWeek.setUTCDate(prevWeek.getUTCDate() - 7);
  const lastPicks = log.filter((l) => l.week_of === prevWeek.toISOString().slice(0, 10));
  return (
    <Section id="last-week" title="Last week">
      <div className="card space-y-3 text-sm">
        <p>{r.narrative.last_week.summary}</p>
        {r.narrative.last_week.events.length > 0 && (
          <ul className="space-y-1">
            {r.narrative.last_week.events.map((e, i) => (
              <li key={i}>
                <span className="font-medium">{e.title}:</span> <span className="text-muted">{e.result}</span>
              </li>
            ))}
          </ul>
        )}
      </div>
      <More label="Index moves and last week's picks">
      <div className="grid gap-4 lg:grid-cols-2">
        <div className="card overflow-x-auto">
          <table className="w-full text-sm tabular-nums">
            <thead>
              <tr className="text-left text-xs text-muted">
                <th className="py-1 font-medium">Market</th>
                <th className="py-1 text-right font-medium">Last</th>
                <th className="py-1 text-right font-medium">Week</th>
                <th className="py-1 text-right font-medium">4 weeks</th>
                <th className="py-1 text-right font-medium">vs 50-day</th>
                <th className="py-1 text-right font-medium">vs 200-day</th>
              </tr>
            </thead>
            <tbody>
              {r.indices.map((i) => (
                <tr key={i.symbol} className="border-t border-border">
                  <td className="py-1">
                    {i.symbol} <span className="text-xs text-muted">{i.name}</span>
                  </td>
                  <td className="py-1 text-right">{px(i.last)}</td>
                  <td className={`py-1 text-right ${sign(i.week)}`}>{spct(i.week)}</td>
                  <td className={`py-1 text-right ${sign(i.month)}`}>{spct(i.month)}</td>
                  <td className={`py-1 text-right ${sign(i.vs50)}`}>{spct(i.vs50)}</td>
                  <td className={`py-1 text-right ${sign(i.vs200)}`}>{spct(i.vs200)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {lastPicks.length > 0 ? (
          <div className="card text-sm">
            <h3 className="mb-2 text-sm font-medium">How last week&apos;s picks did</h3>
            <PickResults rows={lastPicks} />
          </div>
        ) : (
          <div className="card text-sm text-muted">No logged picks from last week.</div>
        )}
      </div>
      </More>
    </Section>
  );
}

function PickResults({ rows }: { rows: LogRow[] }) {
  return (
    <table className="w-full text-sm tabular-nums">
      <tbody>
        {[...rows].sort((a, b) => (a.rank ?? 99) - (b.rank ?? 99)).map((l) => (
          <tr key={l.symbol + l.is_baseline} className="border-b border-border last:border-0">
            <td className="py-1">
              {l.is_baseline ? <span className="text-muted">Baseline </span> : `${l.rank}. `}
              {l.symbol} {l.strike}p
            </td>
            <td className="py-1 text-right text-muted">{l.outcome ?? "open"}</td>
            <td className={`py-1 text-right ${sign(l.roc)}`}>{l.roc === null ? "—" : spct(l.roc, 2)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

// ---------------------------------------------------------------------------

function ThisWeek({ r, showRead }: { r: SundayReport; showRead: boolean }) {
  const tw = r.narrative.this_week;
  const like: Record<string, string> = { likely: "bg-accent/15 text-accent", possible: "bg-foreground/10 text-muted", "less likely": "bg-foreground/10 text-muted" };
  return (
    <Section id="this-week" title="This week">
      <div className="card space-y-3 text-sm">
        <p>
          <span className="font-medium">Base case: </span>
          {tw.base_case}
        </p>
        {tw.scenarios.length > 0 && (
          <div className="grid gap-3 md:grid-cols-3">
            {tw.scenarios.map((s) => (
              <div key={s.name} className="rounded-md border border-border p-3">
                <div className="mb-1 flex items-center justify-between gap-2">
                  <span className="font-medium">{s.name}</span>
                  <Pill cls={like[s.likelihood]}>{s.likelihood}</Pill>
                </div>
                <p>{s.what}</p>
                <p className="mt-1 text-xs text-muted">Signs: {s.signals}</p>
              </div>
            ))}
          </div>
        )}
        {showRead && (
          <div className="grid gap-3 border-t border-border pt-3 md:grid-cols-2">
            <ReadRow label="Favors" tone="text-gain" text={r.narrative.plain_read.favors} />
            <ReadRow label="Avoid" tone="text-loss" text={r.narrative.plain_read.avoid} />
          </div>
        )}
      </div>
      <More label="Full calendar, every level and the tech-bottom checklist">
        <div className="grid gap-4 lg:grid-cols-5">
          <div className="card lg:col-span-3">
            <h3 className="mb-2 text-sm font-medium">Calendar</h3>
            <Calendar items={r.calendar} />
          </div>
          <div className="space-y-4 lg:col-span-2">
            <div className="card">
              <h3 className="mb-2 text-sm font-medium">Levels to watch</h3>
              <Levels levels={r.watch_levels} />
            </div>
            <TechBottom checks={r.tech_bottom} />
          </div>
        </div>
      </More>
    </Section>
  );
}

function Calendar({ items }: { items: CalendarItem[] }) {
  const days = [...new Set(items.map((i) => i.date))];
  const imp: Record<string, string> = { high: "bg-loss/15 text-loss", medium: "bg-amber-500/15 text-amber-600 dark:text-amber-400", low: "bg-foreground/10 text-muted" };
  return (
    <div className="space-y-3 text-sm">
      {days.map((d) => (
        <div key={d}>
          <div className="mb-1 text-xs font-medium uppercase tracking-wide text-muted">{dayLabel(d)}</div>
          <ul className="space-y-1">
            {items
              .filter((i) => i.date === d)
              .map((i, k) => (
                <li key={k} className={`flex gap-2 rounded px-1 ${i.watchlist ? "bg-gain/5" : ""}`}>
                  <span className="w-16 shrink-0 text-xs text-muted tabular-nums">{i.time}</span>
                  <span className="min-w-0">
                    <span className="font-medium">{i.title}</span> <Pill cls={imp[i.importance]}>{i.importance}</Pill>
                    {i.note && <span className="block text-xs text-muted">{i.note}</span>}
                  </span>
                </li>
              ))}
          </ul>
        </div>
      ))}
    </div>
  );
}

function Levels({ levels, showChange }: { levels: (WatchLevel & { was_ok?: boolean | null })[]; showChange?: boolean }) {
  return (
    <table className="w-full text-sm tabular-nums">
      <tbody>
        {levels.map((l, i) => {
          const changed = showChange && l.was_ok !== undefined && l.was_ok !== null && l.ok !== null && l.was_ok !== l.ok;
          return (
            <tr key={i} className="border-b border-border last:border-0" title={l.why}>
              <td className="py-1">{l.label}</td>
              <td className="py-1 text-right text-muted">
                {px(l.last)} vs {px(l.level)}
              </td>
              <td className="py-1 text-right">
                {l.ok === null ? (
                  <Pill>no price</Pill>
                ) : (
                  <Pill cls={l.ok ? "bg-gain/15 text-gain" : "bg-loss/15 text-loss"}>
                    {l.ok ? "holding" : "broken"}
                    {changed ? " (changed)" : ""}
                  </Pill>
                )}
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

function TechBottom({ checks }: { checks: Check[] }) {
  const passing = checks.filter((c) => c.pass).length;
  return (
    <div className="card text-sm">
      <h3 className="text-sm font-medium">Tech-bottom checklist · {passing} of {checks.length}</h3>
      <p className="mb-2 text-xs text-muted">When most pass, tech is a trend to ride with closer puts on the leaders. Until then, rallies are bounces to sell premium into.</p>
      <ul className="space-y-1">
        {checks.map((c) => (
          <li key={c.label} className="flex items-start gap-2">
            <span className={c.pass ? "text-gain" : "text-loss"}>{c.pass ? "✓" : "✗"}</span>
            <span>
              {c.label} <span className="text-xs text-muted">· {c.detail}</span>
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

// ---------------------------------------------------------------------------

function Picks({ r }: { r: SundayReport }) {
  return (
    <Section
      id="picks"
      title="Top picks"
      note={`The five highest-scoring puts for ${dayLabel(r.expiry)}, at most two per sector. Strike: the lower of the floor minus one ATR and one expected move below the price, on a listed strike with a real market. Premium at the mid when the report was built.`}
    >
      {r.picks.length === 0 ? (
        <div className="card text-sm text-muted">No name passed every test this week. Sit in T-bills or wait for a red day.</div>
      ) : (
        <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-5">
          {r.picks.map((p) => (
            <div key={p.symbol} className="card space-y-2">
              <div className="flex items-baseline justify-between">
                <div>
                  <span className="text-xs text-muted">#{p.rank}</span> <span className="text-lg font-semibold">{p.symbol}</span>
                </div>
                <Pill cls="bg-accent/15 text-accent">score {p.score}</Pill>
              </div>
              <div className="text-xs text-muted">{p.name}</div>
              <div className="text-sm font-medium tabular-nums">
                Sell the {px(p.strike)} put · {dayLabel(p.expiry)}
              </div>
              <dl className="grid grid-cols-2 gap-x-2 gap-y-0.5 text-xs tabular-nums">
                <dt className="text-muted">Premium</dt>
                <dd className="text-right">
                  {p.mid.toFixed(3)} · {pctU(p.premium_weekly, 2)}/wk
                </dd>
                <dt className="text-muted">Cushion</dt>
                <dd className="text-right">{pctU(p.cushion)}</dd>
                <dt className="text-muted">Price</dt>
                <dd className="text-right">{px(p.last)}</dd>
                <dt className="text-muted">Delta · open</dt>
                <dd className="text-right">
                  {p.delta === null ? "—" : p.delta.toFixed(2)} · {p.open_interest ?? "—"}
                </dd>
                <dt className="text-muted">Per contract</dt>
                <dd className="text-right">${Math.round(p.collateral).toLocaleString("en-US")}</dd>
              </dl>
              <p className="text-xs">{p.reason}</p>
              {p.flags.length > 0 && (
                <div className="flex flex-wrap gap-1">
                  {p.flags.map((f) => (
                    <Pill key={f} cls="bg-amber-500/15 text-amber-600 dark:text-amber-400">
                      {f}
                    </Pill>
                  ))}
                </div>
              )}
            </div>
          ))}
        </div>
      )}
      {r.baseline && (
        <p className="text-xs text-muted">
          Baseline for the scoreboard: SPY {px(r.baseline.strike)} put at {px(r.baseline.mid)} ({pctU(r.baseline.premium_weekly, 2)}/wk).
        </p>
      )}
    </Section>
  );
}

// ---------------------------------------------------------------------------

function Weather({ r }: { r: SundayReport }) {
  return (
    <Section id="weather" title="Market weather" note="Sunday's read of nine gauges. Open them for the charts: dashed lines are the levels that would flip each one, green for better, red for worse.">
      <div className="flex flex-wrap gap-1.5">
        {r.gauges.map((g) => (
          <Pill key={g.id} cls={STATUS_CLS[g.status]}>
            {g.name} {g.latest === null ? "" : g.latest < 2 ? g.latest.toFixed(3) : g.latest.toFixed(2)}
          </Pill>
        ))}
      </div>
      <More label="The nine gauges">
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
        {r.gauges.map((g) => (
          <div key={g.id} className="card space-y-1.5">
            <div className="flex items-start justify-between gap-2">
              <div>
                <div className="font-medium">{g.name}</div>
                <div className="text-xs text-muted">{g.series}</div>
              </div>
              <Pill cls={STATUS_CLS[g.status]}>{g.status}</Pill>
            </div>
            <div className="text-xl font-semibold tabular-nums">{g.latest === null ? "—" : g.latest < 2 ? g.latest.toFixed(3) : g.latest.toFixed(2)}</div>
            <Sparkline data={g.history} good={g.good_level} bad={g.bad_level} />
            <p className="text-sm">
              <span className="font-medium">For you: </span>
              {g.for_you}
            </p>
            <p className="text-sm text-muted">{g.reading}</p>
            {g.flip && <p className="text-xs text-muted">{g.flip}</p>}
          </div>
        ))}
      </div>
      </More>
    </Section>
  );
}

function Rotation({ r, b }: { r: SundayReport; b: Brief }) {
  const rows: [string, string[], string][] = [
    ["Leading", b.leading, "sell puts on dips"],
    ["Improving", b.improving, "start small"],
    ["Weakening", r.rotation.filter((x) => x.quadrant === "Weakening").sort((a, c) => c.momentum - a.momentum).map((x) => x.name), "no new puts"],
    ["Lagging", b.lagging, "wait"],
  ];
  return (
    <Section id="rotation" title="Rotation" note="Each group's return against the S&P 500: Leading has beaten it over 13 weeks and the last 4; Improving is catching up. Strongest 4-week momentum first.">
      <div className="card space-y-2 text-sm">
        {rows.map(([q, names, what]) => (
          <div key={q} className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
            <Pill cls={QUAD_CLS[q]}>{q}</Pill>
            <span className="text-xs text-muted">{what}:</span>
            <span className={q === "Leading" || q === "Improving" ? "" : "text-muted"}>{names.length ? names.join(", ") : "none"}</span>
          </div>
        ))}
      </div>
    </Section>
  );
}

// ---------------------------------------------------------------------------

function Watchlist({ rows, read, kyle }: { rows: CandidateRow[]; read: string; kyle?: SundayReport["kyle"] }) {
  // with Kyle's list (reports from 2026-12-13 on) the columns after "Last" are his strike; older reports keep the trend columns
  const head = kyle
    ? ["Name", "Score", "Put call", "Trend", "Group", "Last", ...KYLE_COLUMNS]
    : ["Name", "Score", "Put call", "Trend", "Group", "Last", "Week", "4 wk vs SPY", "13 wk vs SPY", "vs 50-day", "vs 200-day", "Band", "IV", "IV rank", "1-wk move", "Target strike", "vs your target"];
  return (
    <Section
      id="watchlist"
      title="Watchlist"
      note={
        kyle
          ? "The watchlist plus any scan name or fund that qualifies as a pick this week, ranked by score. Names that can't be a pick this week keep their put call and sit below. The columns after Last are Kyle's strike: the furthest-out put paying his target, or what 0.8% would take when it's too close (≈ = estimated from the 30-day IV, when no quoted strike pays)."
          : "The watchlist plus any scan name or fund that qualifies as a pick this week, ranked by score. Names that can't be a pick this week keep their put call and sit below."
      }
    >
      {read && <p className="card max-w-3xl text-sm">{read}</p>}
      <More label={`The full table (${rows.length} names)`}>
      <div className="card overflow-x-auto p-0">
        <table className="w-full text-sm tabular-nums">
          <thead>
            <tr className="border-b border-border text-left text-xs text-muted">
              {head.map((h) => (
                <th key={h} className="whitespace-nowrap px-2 py-2 font-medium">
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((c) => (
              <tr key={c.symbol} className="border-b border-border last:border-0">
                <td className="whitespace-nowrap px-2 py-1.5">
                  <span className="font-medium">{c.symbol}</span>{" "}
                  {c.source !== "Watchlist" && <Pill cls="bg-accent/15 text-accent">{c.source === "Fund" ? "Fund" : "Pick"}</Pill>}
                  <div className="max-w-40 truncate text-xs text-muted">{c.name}</div>
                </td>
                <td className="px-2 py-1.5 font-medium">{c.score ?? ""}</td>
                <td className="px-2 py-1.5">
                  <Pill cls={callCls(c.pref)}>{c.put_call}</Pill>
                  {c.flags.map((f) => (
                    <div key={f} className="text-xs text-muted">
                      {f}
                    </div>
                  ))}
                </td>
                <td className="px-2 py-1.5">
                  <Pill cls={stageCls(c.stage)}>{c.stage}</Pill>
                </td>
                <td className="whitespace-nowrap px-2 py-1.5 text-xs">
                  {c.theme}
                  {c.group_quadrant && (
                    <>
                      {" "}
                      <Pill cls={QUAD_CLS[c.group_quadrant]}>{c.group_quadrant}</Pill>
                    </>
                  )}
                </td>
                <td className="px-2 py-1.5 text-right">{px(c.last)}</td>
                {kyle ? (
                  <KyleCells k={kyle} symbol={c.symbol} />
                ) : (
                  <>
                <td className={`px-2 py-1.5 text-right ${sign(c.week)}`}>{spct(c.week)}</td>
                <td className={`px-2 py-1.5 text-right ${sign(c.rs4)}`}>{spct(c.rs4)}</td>
                <td className={`px-2 py-1.5 text-right ${sign(c.rs13)}`}>{spct(c.rs13)}</td>
                <td className={`px-2 py-1.5 text-right ${sign(c.vs50)}`}>{spct(c.vs50)}</td>
                <td className={`px-2 py-1.5 text-right ${sign(c.vs200)}`}>{spct(c.vs200)}</td>
                <td className="px-2 py-1.5 text-right">{c.pct_b === null ? "—" : c.pct_b.toFixed(2)}</td>
                <td className="px-2 py-1.5 text-right">{pctU(c.iv, 0)}</td>
                <td className="px-2 py-1.5 text-right">{pctU(c.iv_rank, 0)}</td>
                <td className="px-2 py-1.5 text-right">{c.exp_move === null ? "—" : `±${px(c.exp_move)}`}</td>
                <td className="px-2 py-1.5 text-right">{c.target_strike === null ? "—" : px(c.target_strike)}</td>
                <td className={`px-2 py-1.5 text-right ${sign(c.to_target)}`}>{c.to_target === null ? "" : spct(c.to_target)}</td>
                  </>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      </More>
    </Section>
  );
}

// ---------------------------------------------------------------------------

function Scoreboard({ log }: { log: LogRow[] }) {
  const settled = log.filter((l) => l.outcome !== null && l.roc !== null);
  const stats = (rows: LogRow[]) => {
    if (!rows.length) return null;
    const wins = rows.filter((r) => (r.pnl ?? 0) > 0).length;
    const rocs = rows.map((r) => r.roc!);
    return { n: rows.length, winRate: wins / rows.length, avg: rocs.reduce((a, b) => a + b, 0) / rocs.length, worst: Math.min(...rocs), assigned: rows.filter((r) => r.outcome === "assigned").length };
  };
  const picks = stats(settled.filter((l) => !l.is_baseline));
  const base = stats(settled.filter((l) => l.is_baseline));
  const weeks = [...new Set(log.map((l) => l.week_of))];
  return (
    <Section
      id="scoreboard"
      title="Scoreboard"
      note="Every Sunday's top picks are logged with the exact put and settled at expiration against the close (assigned puts are marked to that close). The baseline is a plain SPY put one expected move below the price. Judge the picks over 8 to 12 weeks, not one."
    >
      {!settled.length ? (
        <div className="card text-sm text-muted">Nothing settled yet. The first picks settle at their expiration and show up here the Sunday after.</div>
      ) : (
        <div className="grid gap-3 md:grid-cols-2">
          {[
            ["Machine picks", picks],
            ["SPY baseline", base],
          ].map(([label, s]) =>
            s ? (
              <div key={label as string} className="card text-sm">
                <div className="mb-2 font-medium">{label as string}</div>
                <dl className="grid grid-cols-2 gap-y-1 tabular-nums">
                  <dt className="text-muted">Puts settled</dt>
                  <dd className="text-right">{(s as NonNullable<typeof picks>).n}</dd>
                  <dt className="text-muted">Win rate</dt>
                  <dd className="text-right">{pctU((s as NonNullable<typeof picks>).winRate, 0)}</dd>
                  <dt className="text-muted">Average return on collateral</dt>
                  <dd className={`text-right ${sign((s as NonNullable<typeof picks>).avg)}`}>{spct((s as NonNullable<typeof picks>).avg, 2)}</dd>
                  <dt className="text-muted">Worst</dt>
                  <dd className={`text-right ${sign((s as NonNullable<typeof picks>).worst)}`}>{spct((s as NonNullable<typeof picks>).worst, 2)}</dd>
                  <dt className="text-muted">Assigned</dt>
                  <dd className="text-right">{(s as NonNullable<typeof picks>).assigned}</dd>
                </dl>
              </div>
            ) : null,
          )}
        </div>
      )}
      {weeks.length > 0 && (
        <div className="card overflow-x-auto text-sm">
          <table className="w-full tabular-nums">
            <thead>
              <tr className="text-left text-xs text-muted">
                <th className="py-1 font-medium">Week</th>
                <th className="py-1 font-medium">Rules</th>
                <th className="py-1 font-medium">Picks</th>
                <th className="py-1 text-right font-medium">Picks avg</th>
                <th className="py-1 text-right font-medium">Baseline</th>
              </tr>
            </thead>
            <tbody>
              {weeks.map((w) => {
                const rows = log.filter((l) => l.week_of === w);
                const p = rows.filter((l) => !l.is_baseline);
                const b = rows.find((l) => l.is_baseline);
                const done = p.filter((l) => l.roc !== null);
                const avg = done.length ? done.reduce((a, l) => a + l.roc!, 0) / done.length : null;
                return (
                  <tr key={w} className="border-t border-border">
                    <td className="py-1">{dayLabel(w)}</td>
                    <td className="py-1 text-xs text-muted">{rows[0]?.rules_version}</td>
                    <td className="py-1 text-xs">{p.sort((a, c) => (a.rank ?? 9) - (c.rank ?? 9)).map((l) => `${l.symbol} ${l.strike}p`).join(", ")}</td>
                    <td className={`py-1 text-right ${sign(avg)}`}>{avg === null ? "open" : spct(avg, 2)}</td>
                    <td className={`py-1 text-right ${sign(b?.roc)}`}>{b ? (b.roc === null ? "open" : spct(b.roc, 2)) : "—"}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </Section>
  );
}

// ---------------------------------------------------------------------------

function FactCheckPanel({ fc }: { fc: FactCheck | null }) {
  if (!fc)
    return (
      <Section id="fact-check" title="Fact-check">
        <p className="text-sm text-muted">This report was built before the automatic fact-check (added Dec 7, 2026).</p>
      </Section>
    );
  const errs = errorsOf(fc);
  const warns = warningsOf(fc);
  const cross = fc.cross.filter((c) => c.compared);
  return (
    <Section
      id="fact-check"
      title="Fact-check"
      note="Run on every build: each number in the words is matched against the price data, each line must carry one number everywhere, the sections must agree, and a few closes are compared with FRED."
    >
      <div className="card space-y-2 text-sm">
        <p>
          <Pill cls={errs.length ? "bg-loss/15 text-loss" : "bg-gain/15 text-gain"}>{errs.length ? `${errs.length} unresolved` : "passed"}</Pill>{" "}
          {fc.matched} of {fc.checked} numbers found in the data{fc.outside ? `, ${fc.outside} from outside it (economic data, company news)` : ""}
          {warns.length ? `, ${warns.length} notes` : ""}.
          {cross.length > 0 && <> Second source: {cross.map((c) => `${c.symbol} vs ${c.source} ${c.ok ? "matches" : "is off"}`).join(", ")}.</>}
        </p>
        {fc.review && (
          <p>
            <span className="font-medium">Reviewer: {fc.review.verdict}.</span> <span className="text-muted">{fc.review.summary}</span>
          </p>
        )}
        {(errs.length > 0 || warns.length > 0 || (fc.review?.open.length ?? 0) > 0) && (
          <More label="Details">
            <ul className="space-y-1 text-xs">
              {[...errs, ...warns].map((i, k) => (
                <li key={k}>
                  <span className={i.level === "error" ? "text-loss" : "text-amber-600 dark:text-amber-400"}>{i.level === "error" ? "Error" : "Note"}</span> · {i.where}: {i.text}{" "}
                  <span className="text-muted">→ {i.note}</span>
                </li>
              ))}
              {fc.review?.open.map((t, k) => (
                <li key={`o${k}`}>
                  <span className="text-muted">Left open:</span> {t}
                </li>
              ))}
            </ul>
          </More>
        )}
      </div>
    </Section>
  );
}
