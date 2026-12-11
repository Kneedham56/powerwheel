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


const TIER: Record<KyleTier, { label: string; cls: string }> = {
  top: { label: `Top · ${pctU(KYLE.roc.top, 0)}+`, cls: "bg-gain/15 text-gain" },
  base: { label: `Default · ${pctU(KYLE.roc.base)}`, cls: "bg-accent/15 text-accent" },
  safe: { label: `Safe · ${pctU(KYLE.roc.safe)}`, cls: "bg-foreground/10 text-muted" },
};

const levelText = (l: KyleLevel) =>
  `${px(l.strike)}p at ${pctU(l.roc, 2)}/wk, ${pctU(l.otm)} out, delta ${l.delta === null ? "—" : l.delta.toFixed(2)}${l.cushion_em !== null ? `, ${l.cushion_em.toFixed(1)} EM` : ""}`;

function KyleTable({ rows }: { rows: KyleRow[] }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-right text-sm tabular-nums">
        <thead className="text-xs text-muted">
          <tr className="border-b border-border">
            <th className="py-1.5 text-left font-medium">#</th>
            <th className="text-left font-medium">Stock</th>
            <th className="font-medium">Sell</th>
            <th className="font-medium">Pays /wk</th>
            <th className="font-medium">Out of the money</th>
            <th className="font-medium">Delta</th>
            <th className="font-medium" title="Distance to the strike in expected moves (one-week, from the 30-day IV) and in average daily ranges (ATR)">
              Cushion (EM · ATR)
            </th>
            <th className="pl-2 text-left font-medium">Tier</th>
            <th className="pl-2 text-left font-medium">Notes</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((p) => {
            const l = p.level;
            // the other tiers' strikes, once each (a tier whose strike is already shown adds nothing)
            const shown = new Set([l.strike]);
            const alts = (["top", "base", "safe"] as KyleTier[]).filter((t) => {
              const x = p.levels[t];
              if (t === p.tier || !x || shown.has(x.strike)) return false;
              shown.add(x.strike);
              return true;
            });
            return (
              <tr key={p.symbol} className="border-b border-border/60 align-top">
                <td className="py-1.5 text-left text-muted">{p.rank ?? ""}</td>
                <td className="py-1.5 text-left">
                  <span className="font-semibold">{p.symbol}</span>
                  <div className="text-xs text-muted">
                    {px(p.last)} · {p.theme}
                    {p.list ? ` · ${p.list}` : ""}
                  </div>
                </td>
                <td className="py-1.5">
                  {px(l.strike)}p<div className="text-xs text-muted">{dayLabel(l.expiry)} · mid {px(l.mid)}</div>
                </td>
                <td className="py-1.5">{pctU(l.roc, 2)}</td>
                <td className="py-1.5">{pctU(l.otm)}</td>
                <td className="py-1.5">{l.delta === null ? "—" : l.delta.toFixed(2)}</td>
                <td className="py-1.5">
                  {l.cushion_em === null ? "—" : l.cushion_em.toFixed(1)} · {l.cushion_atr === null ? "—" : l.cushion_atr.toFixed(1)}
                </td>
                <td className="py-1.5 pl-2 text-left">
                  <Pill cls={TIER[p.tier].cls}>{TIER[p.tier].label}</Pill>
                </td>
                <td className="py-1.5 pl-2 text-left text-xs">
                  {p.setup && <div className="text-gain">{p.setup}</div>}
                  {p.flags.map((f) => (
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
          })}
        </tbody>
      </table>
    </div>
  );
}

export function KylePicks({ k, log }: { k: KyleReport; log: KyleLogRow[] }) {
  const settled = log.filter((l) => l.outcome !== null && l.roc !== null);
  const wins = settled.filter((l) => (l.pnl ?? 0) > 0).length;
  const avg = settled.length ? settled.reduce((a, l) => a + l.roc!, 0) / settled.length : null;
  const notHere = k.dropped.filter((d) => d.live_pick);
  return (
    <section id="kyle" className="scroll-mt-4 space-y-3">
      <div>
        <h2 className="text-lg font-semibold tracking-tight">Kyle&apos;s picks</h2>
        <p className="mt-0.5 max-w-3xl text-sm text-muted">
          A second list for a different game: names that move, sold far out for real premium. For each name it finds the furthest-out strike that still pays {pctU(KYLE.roc.base)} of the strike a
          week ({pctU(KYLE.roc.top, 0)}+ on a top-tier setup, {pctU(KYLE.roc.safe)} for a safe week) at delta {KYLE.maxDelta.base.toFixed(2)} or less ({KYLE.maxDelta.top.toFixed(2)} on a top-tier
          setup), skipping strikes just under the 20-day low. Ranked by how many expected moves of cushion the {pctU(KYLE.roc.base)} strike has. CORE names and $20B+ stocks only; earnings before
          Friday are allowed. A name that only pays near the money drops off. Rules {k.version}; the top picks above are unchanged.
        </p>
      </div>
      {k.picks.length === 0 ? (
        <div className="card text-sm text-muted">No name paid {pctU(KYLE.roc.base)} at a safe distance this week ({k.checked} tested).</div>
      ) : (
        <div className="card">
          <KyleTable rows={k.picks} />
        </div>
      )}
      {notHere.length > 0 && (
        <div className="card space-y-1 text-sm">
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
      <p className="max-w-3xl text-xs text-muted">
        {k.caveat}
        {settled.length > 0 && avg !== null && (
          <>
            {" "}
            So far: {settled.length} settled, {wins}–{settled.length - wins}, {spct(avg, 2)} average return on collateral.
          </>
        )}
      </p>
      {(k.more.length > 0 || k.dropped.length > notHere.length) && (
        <details className="group">
          <summary className="cursor-pointer list-none text-sm text-accent hover:underline">
            <span className="group-open:hidden">▸ {k.more.length} more that pay safely, and why the rest dropped</span>
            <span className="hidden group-open:inline">▾ Hide</span>
          </summary>
          <div className="mt-3 space-y-4">
          {k.more.length > 0 && (
            <div className="card">
              <KyleTable rows={k.more} />
            </div>
          )}
          <div className="card text-sm">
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
          </div>
        </details>
      )}
    </section>
  );
}

// ---------------------------------------------------------------------------
// The same strike, as cells in the watchlist table (one row per candidate)

export const KYLE_COLUMNS = ["Kyle: sell", "Pays /wk", "Out of the money", "Delta", "Cushion (EM)", "Kyle tier", "Notes"];

const OUT_WORDS: Record<string, string> = { out: "Not a Kyle name", history: "No data", unquoted: "Not quoted", close: "Too close", nopay: "Doesn't pay" };

export function KyleCells({ k, symbol }: { k: KyleReport; symbol: string }) {
  const td = "px-2 py-1.5 text-right";
  const row = k.picks.find((p) => p.symbol === symbol) ?? k.more.find((p) => p.symbol === symbol);
  if (row) {
    const l = row.level;
    const notes = [row.setup, ...row.flags.filter((f) => !f.startsWith("Safe weeks only"))].filter(Boolean) as string[];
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
