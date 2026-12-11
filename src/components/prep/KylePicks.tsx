import type { ReactNode } from "react";
import { KYLE, type KyleLevel, type KyleReport, type KyleRow, type KyleTier } from "@/lib/kyle-picks";
import type { KyleLogRow } from "@/lib/prep-db";
import { dayLabel } from "@/lib/rules";

// Kyle's picks on /prep (public): market data only. Helpers mirror the page's own.

const spct = (n: number | null | undefined, d = 1) => (n === null || n === undefined ? "—" : `${n >= 0 ? "+" : ""}${(n * 100).toFixed(d)}%`);
const pctU = (n: number | null | undefined, d = 1) => (n === null || n === undefined ? "—" : `${(n * 100).toFixed(d)}%`);
const px = (n: number | null | undefined) =>
  n === null || n === undefined ? "—" : n < 0.1 ? n.toFixed(3) : n < 10 ? n.toFixed(2) : n.toLocaleString("en-US", { maximumFractionDigits: 2 });

function Pill({ children, cls }: { children: ReactNode; cls?: string }) {
  return <span className={`pill whitespace-nowrap ${cls ?? "bg-foreground/10 text-muted"}`}>{children}</span>;
}

// the watchlist table's colours for trend and group
const QUAD_CLS: Record<string, string> = {
  Leading: "bg-gain/15 text-gain",
  Improving: "bg-accent/15 text-accent",
  Weakening: "bg-amber-500/15 text-amber-600 dark:text-amber-400",
  Lagging: "bg-foreground/10 text-muted",
};
const stageCls = (s: string) =>
  s === "Leader" || s === "Leader pulling back" ? "bg-gain/15 text-gain" : s === "Turning up" ? "bg-accent/15 text-accent" : s === "Breaking down" ? "bg-amber-500/15 text-amber-600 dark:text-amber-400" : s === "Downtrend" ? "bg-loss/15 text-loss" : "bg-foreground/10 text-muted";

const TIER: Record<KyleTier, { label: string; cls: string }> = {
  top: { label: `Top · ${pctU(KYLE.roc.top, 0)}+`, cls: "bg-gain/15 text-gain" },
  base: { label: `Default · ${pctU(KYLE.roc.base)}`, cls: "bg-accent/15 text-accent" },
  stretch: { label: `Stretch · ${pctU(KYLE.roc.base)}`, cls: "bg-amber-500/15 text-amber-600 dark:text-amber-400" },
  safe: { label: `Safe week · ${pctU(KYLE.roc.safe)}`, cls: "bg-foreground/10 text-muted" },
  boring: { label: `Boring · ${pctU(KYLE.roc.safe)}`, cls: "bg-foreground/10 text-foreground" },
};

/** The table's sections, in rank order. */
const GROUPS: { key: string; title: string; note: string; has: (r: KyleRow) => boolean }[] = [
  { key: "top5", title: "Top 5", note: "the best cushion at the 0.8% strike, at most 2 per sector", has: (r) => (r.rank ?? 99) <= KYLE.top.count },
  { key: "base", title: `More at ${pctU(KYLE.roc.base)}`, note: "delta 0.20 or less, ranked by cushion", has: (r) => r.tier === "top" || r.tier === "base" },
  { key: "stretch", title: "Stretch", note: `${pctU(KYLE.roc.base)} at delta 0.20 to ${KYLE.maxDelta.stretch.toFixed(2)}: a little closer than the rule`, has: (r) => r.tier === "stretch" },
  { key: "safe", title: "Safe weeks", note: `pays ${pctU(KYLE.roc.safe)} but not ${pctU(KYLE.roc.base)} at delta 0.20`, has: (r) => r.tier === "safe" },
  { key: "boring", title: "Boring", note: `big names with a 30-day IV of ${pctU(KYLE.boringMaxIv, 0)} or less, at ${pctU(KYLE.roc.safe)} up to delta ${KYLE.maxDelta.boring.toFixed(2)}: closer to the money, but the stock barely moves`, has: (r) => r.tier === "boring" },
];

const levelText = (l: KyleLevel) =>
  `${px(l.strike)}p at ${pctU(l.roc, 2)}/wk, ${pctU(l.otm)} out, delta ${l.delta === null ? "—" : l.delta.toFixed(2)}${l.cushion_em !== null ? `, ${l.cushion_em.toFixed(1)} EM` : ""}`;

const COLS = 11;

function Row({ p }: { p: KyleRow }) {
  const l = p.level;
  // the other tiers' strikes, once each (a tier whose strike is already shown adds nothing)
  const shown = new Set([l.strike]);
  const alts = (["top", "base", "safe"] as KyleTier[]).filter((t) => {
    const x = p.levels[t];
    if (t === p.tier || !x || shown.has(x.strike)) return false;
    shown.add(x.strike);
    return true;
  });
  const flags = p.flags.filter((f) => !f.startsWith("Safe weeks only") && !f.startsWith("Stretch") && !f.startsWith("Boring"));
  return (
    <tr className="border-b border-border/60 align-top">
      <td className="py-1.5 pr-2 text-left text-muted">{p.rank ?? ""}</td>
      <td className="py-1.5 text-left">
        <span className="font-semibold">{p.symbol}</span>
        {p.boring && p.tier !== "boring" && <span className="ml-1 text-xs text-muted">· boring</span>}
        <div className="max-w-40 truncate text-xs text-muted">
          {px(p.last)} · {p.name}
        </div>
      </td>
      <td className="py-1.5 pl-2 text-left">{p.stage ? <Pill cls={stageCls(p.stage)}>{p.stage}</Pill> : <span className="text-muted">—</span>}</td>
      <td className="whitespace-nowrap py-1.5 pl-2 text-left text-xs">
        {p.theme}
        {p.group_quadrant && (
          <>
            {" "}
            <Pill cls={QUAD_CLS[p.group_quadrant]}>{p.group_quadrant}</Pill>
          </>
        )}
      </td>
      <td className="whitespace-nowrap py-1.5 pl-3">
        {px(l.strike)}p<div className="text-xs text-muted">{dayLabel(l.expiry)} · mid {px(l.mid)}</div>
      </td>
      <td className="py-1.5 pl-3">{pctU(l.roc, 2)}</td>
      <td className="py-1.5 pl-3">{pctU(l.otm)}</td>
      <td className={`py-1.5 pl-3 ${(l.delta ?? 0) > KYLE.maxDelta.base + 1e-9 ? "text-amber-600 dark:text-amber-400" : ""}`}>{l.delta === null ? "—" : l.delta.toFixed(2)}</td>
      <td className="whitespace-nowrap py-1.5 pl-3">
        {l.cushion_em === null ? "—" : l.cushion_em.toFixed(1)} · {l.cushion_atr === null ? "—" : l.cushion_atr.toFixed(1)}
      </td>
      <td className="py-1.5 pl-3 text-left">
        <Pill cls={TIER[p.tier]?.cls}>{TIER[p.tier]?.label ?? p.tier}</Pill>
      </td>
      <td className="whitespace-nowrap py-1.5 pl-2 text-left text-xs">
        {p.setup && <div className="text-gain">{p.setup}</div>}
        {flags.map((f) => (
          <div key={f} className={f.startsWith("Earnings") ? "text-accent" : "text-amber-600 dark:text-amber-400"}>
            {f}
          </div>
        ))}
        {alts.map((t) => (
          <div key={t} className="text-muted">
            {t === "safe" ? "Safe week" : t === "base" ? "Default" : "Top"}: {levelText(p.levels[t]!)}
          </div>
        ))}
      </td>
    </tr>
  );
}

function KyleTable({ rows }: { rows: KyleRow[] }) {
  // each row in the first section that takes it
  const left = [...rows];
  const sections = GROUPS.map((g) => {
    const mine = left.filter(g.has);
    for (const r of mine) left.splice(left.indexOf(r), 1);
    return { g, rows: mine };
  }).filter((x) => x.rows.length);
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-right text-sm tabular-nums">
        <thead className="text-xs text-muted">
          <tr className="border-b border-border">
            <th className="py-1.5 text-left font-medium">#</th>
            <th className="text-left font-medium">Stock</th>
            <th className="pl-2 text-left font-medium">Trend</th>
            <th className="pl-2 text-left font-medium">Group</th>
            <th className="pl-3 font-medium">Sell</th>
            <th className="pl-3 font-medium">Pays /wk</th>
            <th className="pl-3 font-medium">% out</th>
            <th className="pl-3 font-medium">Delta</th>
            <th className="pl-3 font-medium" title="Distance to the strike in expected moves (one-week, from the 30-day IV) and in average daily ranges (ATR)">
              Cushion (EM · ATR)
            </th>
            <th className="pl-2 text-left font-medium">Tier</th>
            <th className="pl-2 text-left font-medium">Notes</th>
          </tr>
        </thead>
        {sections.map(({ g, rows: rs }) => (
          <tbody key={g.key}>
            <tr>
              <td colSpan={COLS} className="pb-1 pt-3 text-left text-xs">
                <span className="font-semibold uppercase tracking-wide text-foreground">{g.title}</span> <span className="text-muted">· {g.note}</span>
              </td>
            </tr>
            {rs.map((p) => (
              <Row key={p.symbol} p={p} />
            ))}
          </tbody>
        ))}
      </table>
    </div>
  );
}

function stats(rows: KyleLogRow[]) {
  const settled = rows.filter((l) => l.outcome !== null && l.roc !== null);
  if (!settled.length) return null;
  const wins = settled.filter((l) => (l.pnl ?? 0) > 0).length;
  return { n: settled.length, wins, avg: settled.reduce((a, l) => a + l.roc!, 0) / settled.length };
}

export function KylePicks({ k, log }: { k: KyleReport; log: KyleLogRow[] }) {
  const top = stats(log.filter((l) => l.rank === null || l.rank <= KYLE.top.count));
  const all = stats(log);
  const notHere = k.dropped.filter((d) => d.live_pick);
  const rows = [...k.picks, ...k.more];
  return (
    <section id="kyle" className="scroll-mt-4 space-y-3">
      <div>
        <h2 className="text-lg font-semibold tracking-tight">Kyle&apos;s picks</h2>
        <p className="mt-0.5 max-w-3xl text-sm text-muted">
          Names that move, sold far out for real premium. For each name: the furthest-out strike that still pays {pctU(KYLE.roc.base)} of the strike a week at delta{" "}
          {KYLE.maxDelta.base.toFixed(2)} or less ({pctU(KYLE.roc.top, 0)}+ on a top-tier setup), never just under the 20-day low. Up to {KYLE.listMax} names, ranked by cushion in expected
          moves, then the stretches, safe-week names and boring names to pick from. CORE names and $20B+ stocks only; earnings before Friday allowed. Rules {k.version}; the top picks above
          are unchanged.
        </p>
      </div>
      {rows.length === 0 ? (
        <div className="card text-sm text-muted">No name paid {pctU(KYLE.roc.safe)} at a safe distance this week ({k.checked} tested).</div>
      ) : (
        <div className="card">
          <KyleTable rows={rows} />
        </div>
      )}
      <p className="max-w-3xl text-xs text-muted">
        {k.caveat}
        {top && (
          <>
            {" "}
            So far, top 5: {top.n} settled, {top.wins}–{top.n - top.wins}, {spct(top.avg, 2)} average return on collateral
            {all && all.n > top.n ? `; the whole list: ${all.n} settled, ${all.wins}–${all.n - all.wins}, ${spct(all.avg, 2)}` : ""}.
          </>
        )}
      </p>
      {k.dropped.length > 0 && (
        <details className="group">
          <summary className="cursor-pointer list-none text-sm text-accent hover:underline">
            <span className="group-open:hidden">▸ Not on the list ({k.dropped.length}): why</span>
            <span className="hidden group-open:inline">▾ Hide</span>
          </summary>
          <div className="card mt-3 space-y-3 text-sm">
            {notHere.length > 0 && (
              <div>
                <div className="text-xs font-medium uppercase tracking-wide text-muted">Top picks not on this list</div>
                <ul className="space-y-0.5">
                  {notHere.map((d) => (
                    <li key={d.symbol}>
                      <span className="font-semibold">{d.symbol}</span> <span className="text-muted">{d.reason}</span>
                    </li>
                  ))}
                </ul>
              </div>
            )}
            <ul className="space-y-0.5">
              {k.dropped
                .filter((d) => !d.live_pick)
                .map((d) => (
                  <li key={d.symbol}>
                    <span className="font-semibold">{d.symbol}</span> <span className="text-muted">{d.reason}</span>
                  </li>
                ))}
            </ul>
          </div>
        </details>
      )}
    </section>
  );
}

// ---------------------------------------------------------------------------
// The same strike, as cells in the watchlist table (one row per candidate)

export const KYLE_COLUMNS = ["Kyle: sell", "Pays /wk", "Out of the money", "Delta", "Cushion (EM)", "Kyle tier", "Notes"];

const OUT_WORDS: Record<string, string> = { out: "Not a Kyle name", history: "No data", unquoted: "Not quoted", close: "Too close", nopay: "Doesn't pay", past: `Past #${KYLE.listMax}` };

export function KyleCells({ k, symbol }: { k: KyleReport; symbol: string }) {
  const td = "px-2 py-1.5 text-right";
  const row = k.picks.find((p) => p.symbol === symbol) ?? k.more.find((p) => p.symbol === symbol);
  if (row) {
    const l = row.level;
    const notes = [row.setup, ...row.flags.filter((f) => !f.startsWith("Safe weeks only") && !f.startsWith("Stretch") && !f.startsWith("Boring"))].filter(Boolean) as string[];
    return (
      <>
        <td className={`${td} whitespace-nowrap font-medium`}>
          {row.rank !== null && <span className="mr-1 text-xs text-accent">#{row.rank}</span>}
          {px(l.strike)}p
        </td>
        <td className={td}>{pctU(l.roc, 2)}</td>
        <td className={td}>{pctU(l.otm)}</td>
        <td className={td}>{l.delta === null ? "—" : l.delta.toFixed(2)}</td>
        <td className={td}>{l.cushion_em === null ? "—" : l.cushion_em.toFixed(1)}</td>
        <td className="px-2 py-1.5">
          <Pill cls={TIER[row.tier].cls}>{TIER[row.tier].label}</Pill>
        </td>
        <td className="whitespace-nowrap px-2 py-1.5 text-xs">
          {notes.map((n) => (
            <div key={n} className={n.startsWith("Earnings") ? "text-accent" : n.startsWith("Flush") || n.startsWith("Chips") ? "text-gain" : "text-amber-600 dark:text-amber-400"}>
              {n}
            </div>
          ))}
        </td>
      </>
    );
  }
  const d = k.dropped.find((x) => x.symbol === symbol);
  const n = d?.need;
  const est = n?.estimated ? "≈" : "";
  // "too close": the strike that pays 0.8% is over the delta cap; an estimate under the cap only lacked quotes
  const tooClose = !!n && (n.delta ?? 0) > KYLE.maxDelta.base;
  const tone = tooClose ? "text-loss" : "text-muted";
  const label = !d ? "—" : d.kind === "unquoted" && n && !tooClose ? "Not quoted" : d.kind === "unquoted" || d.kind === "nopay" ? (tooClose ? "Too close" : OUT_WORDS[d.kind]) : (OUT_WORDS[d.kind ?? ""] ?? "Off the list");
  return (
    <>
      <td className={`${td} ${tone}`}>{n?.strike ? `${px(n.strike)}p` : "—"}</td>
      <td className={`${td} ${tone}`}>{n ? `${est}${pctU(n.target)}` : "—"}</td>
      <td className={`${td} ${tone}`}>{n ? `${est}${pctU(n.otm)}` : "—"}</td>
      <td className={`${td} ${tone}`}>{n?.delta === null || !n ? "—" : `${est}${n.delta.toFixed(2)}`}</td>
      <td className={`${td} ${tone}`}>{n?.cushion_em === null || !n ? "—" : `${est}${n.cushion_em.toFixed(1)}`}</td>
      <td className="px-2 py-1.5">{d ? <Pill cls={tooClose ? "bg-loss/15 text-loss" : undefined}>{label}</Pill> : <span className="text-muted">—</span>}</td>
      <td className="max-w-56 px-2 py-1.5 text-xs text-muted">{d && (d.kind === "out" || d.kind === "history") ? d.reason : n?.estimated ? "est." : ""}</td>
    </>
  );
}
