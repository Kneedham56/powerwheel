import type { ReactNode } from "react";
import type { ReportBlock, ReportTable, StudyReport } from "@/lib/skynet-study";

/** `**bold**` inside report text. */
function Rich({ s }: { s: string }) {
  const parts = s.split(/(\*\*[^*]+\*\*)/g);
  return (
    <>
      {parts.map((p, i) =>
        p.startsWith("**") && p.endsWith("**") ? (
          <strong key={i} className="font-semibold text-foreground">
            {p.slice(2, -2)}
          </strong>
        ) : (
          p
        ),
      )}
    </>
  );
}

/** A cell like "+12.3%" or "-4%" is coloured; anything else is plain. */
function cellTone(v: string | number | null) {
  if (typeof v !== "string") return "";
  if (/^\+\d/.test(v)) return "text-gain";
  if (/^[-−]\d/.test(v)) return "text-loss";
  return "";
}

/** Numbers (and "—") sit right-aligned; words sit left. */
const isNum = (v: string | number | null) => v === null || typeof v === "number" || (v.length <= 9 && /^[+−-]?\$?\d|^—$/.test(v));

function Table({ t }: { t: ReportTable }) {
  return (
    <div className="mt-2 overflow-x-auto">
      <table className="w-full text-right text-xs tabular-nums">
        <thead className="text-muted">
          <tr className="border-b border-border">
            {t.columns.map((c, i) => (
              <th key={i} className={`py-1.5 font-medium ${i === 0 || !isNum(t.rows[0]?.[i] ?? null) ? "px-2 text-left first:px-0" : "px-2"}`}>
                {c}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {t.rows.map((r, ri) => (
            <tr key={ri} className={`border-b border-border/60 align-top ${t.highlight?.includes(ri) ? "bg-accent/10 font-medium" : ""}`}>
              {r.map((v, i) => (
                <td key={i} className={`py-1.5 ${i === 0 ? "text-left" : isNum(v) ? `whitespace-nowrap px-2 ${cellTone(v)}` : "px-2 text-left text-muted"}`}>
                  {v === null ? "—" : typeof v === "string" ? <Rich s={v} /> : v}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      {t.note && <p className="mt-1 text-xs text-muted">{t.note}</p>}
    </div>
  );
}

function Block({ b }: { b: ReportBlock }) {
  const body: ReactNode = (
    <>
      {b.text?.map((p, i) => (
        <p key={i} className="mt-2 text-sm leading-relaxed">
          <Rich s={p} />
        </p>
      ))}
      {b.bullets && (
        <ul className="mt-2 list-disc space-y-1 pl-5 text-sm leading-relaxed">
          {b.bullets.map((p, i) => (
            <li key={i}>
              <Rich s={p} />
            </li>
          ))}
        </ul>
      )}
      {b.table && <Table t={b.table} />}
    </>
  );
  return (
    <section className="card">
      {b.folded ? (
        <details>
          <summary className="cursor-pointer font-medium">{b.heading}</summary>
          {body}
        </details>
      ) : (
        <>
          <h2 className="font-medium">{b.heading}</h2>
          {body}
        </>
      )}
    </section>
  );
}

/** Skynet's report at the top of the Study tab: the verdict, the proposal, the scoreboard and the research summary. */
export function Report({ report }: { report: StudyReport }) {
  return (
    <>
      <section className="card border-accent/40">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h2 className="text-lg font-semibold">{report.title}</h2>
          <span className="text-xs text-muted">Updated {report.updated}</span>
        </div>
        <p className="mt-2 text-sm leading-relaxed">
          <Rich s={report.verdict} />
        </p>
      </section>
      {report.blocks.map((b) => (
        <Block key={b.heading} b={b} />
      ))}
    </>
  );
}
