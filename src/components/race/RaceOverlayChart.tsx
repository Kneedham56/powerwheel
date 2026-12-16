"use client";

import { useMemo, useState } from "react";
import { CartesianGrid, Line, LineChart, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { buildOverlay, overlayStarts, type RaceCurve } from "@/lib/race-overlay";

const pct = (v: number) => `${v >= 0 ? "+" : ""}${(v * 100).toFixed(1)}%`;
const md = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
const color = (slot: number | null) => (slot === null ? "var(--muted)" : `var(--series-${slot})`);

/** Every race's bot and Kyle on one chart, all from the same start. The open race's line is drawn heavier; click a name to hide or show it. */
export function RaceOverlayChart({ curves, current }: { curves: RaceCurve[]; current: string }) {
  const starts = useMemo(() => overlayStarts(curves), [curves]);
  const [from, setFrom] = useState(starts.at(-1) ?? "");
  const [hidden, setHidden] = useState<Set<string>>(new Set());
  const { rows, series } = useMemo(() => buildOverlay(curves, from), [curves, from]);

  if (rows.length < 2) {
    return <div className="flex h-64 items-center justify-center text-sm text-muted">The first point lands after the first Friday.</div>;
  }
  const toggle = (k: string) =>
    setHidden((h) => {
      const n = new Set(h);
      if (n.has(k)) n.delete(k);
      else n.add(k);
      return n;
    });
  const names = Object.fromEntries(series.map((s) => [s.key, s.name]));

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-xs">
        {starts.length > 1 && (
          <div className="flex items-center gap-1">
            <span className="text-muted">From</span>
            {starts.map((d) => (
              <button
                key={d}
                onClick={() => setFrom(d)}
                className={`rounded px-2 py-0.5 ${d === from ? "bg-accent/15 font-medium text-foreground" : "text-muted hover:text-foreground"}`}
              >
                {md(d)}
              </button>
            ))}
          </div>
        )}
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          {series.map((s) => (
            <button
              key={s.key}
              onClick={() => toggle(s.key)}
              className={`flex items-center gap-1.5 ${hidden.has(s.key) ? "text-muted line-through opacity-60" : "text-foreground"} ${s.key === current ? "font-semibold" : ""}`}
              title={hidden.has(s.key) ? "show" : "hide"}
            >
              <span
                className="inline-block h-0.5 w-4 rounded"
                style={{ background: s.key === "kyle" ? "var(--foreground)" : color(s.slot), height: s.key === current || s.key === "kyle" ? 3 : 2 }}
              />
              {s.name}
            </button>
          ))}
        </div>
      </div>
      <div className="h-80 w-full">
        <ResponsiveContainer>
          <LineChart data={rows} margin={{ top: 8, right: 16, bottom: 0, left: 0 }}>
            <CartesianGrid strokeDasharray="3 3" stroke="var(--border)" vertical={false} />
            <XAxis dataKey="date" tickFormatter={md} tick={{ fontSize: 11, fill: "var(--muted)" }} stroke="var(--border)" />
            <YAxis tick={{ fontSize: 11, fill: "var(--muted)" }} tickFormatter={pct} stroke="var(--border)" width={56} />
            <ReferenceLine y={0} stroke="var(--muted)" strokeDasharray="4 4" />
            <Tooltip
              formatter={(v, k) => [pct(Number(v)), names[String(k)] ?? String(k)]}
              labelFormatter={(l) => md(String(l))}
              itemSorter={(i) => -Number(i.value)}
              contentStyle={{ background: "var(--surface)", border: "1px solid var(--border)", borderRadius: 6, fontSize: 12 }}
              itemStyle={{ color: "var(--foreground)" }}
            />
            {series.map((s) =>
              hidden.has(s.key) ? null : (
                <Line
                  key={s.key}
                  type="linear"
                  dataKey={s.key}
                  name={s.key}
                  stroke={s.key === "kyle" ? "var(--foreground)" : color(s.slot)}
                  strokeWidth={s.key === current || s.key === "kyle" ? 3 : 2}
                  strokeOpacity={s.key === current || s.key === "kyle" || current === "" ? 1 : 0.85}
                  dot={{ r: 3, strokeWidth: 0, fill: s.key === "kyle" ? "var(--foreground)" : color(s.slot) }}
                  activeDot={{ r: 5, stroke: "var(--surface)", strokeWidth: 2 }}
                  isAnimationActive={false}
                />
              ),
            )}
          </LineChart>
        </ResponsiveContainer>
      </div>
    </div>
  );
}
