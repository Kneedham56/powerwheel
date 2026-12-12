// node skynet/options-flow.mjs : options flow per stock per Friday (round 15, levers.whales). Reads option_greeks_eod
// (volume, delta, underlying price), writes data/skynet/r15/flow.json { dates, w1: {sym: [..]}, w2: {sym: [..]} }.
import { DuckDBInstance } from "@duckdb/node-api";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
const M = JSON.parse(readFileSync("data/skynet/r15/map.json", "utf8"));
const syms = Object.keys(M.group).filter((s) => existsSync(`data/parquet/option_greeks_eod/${s}.parquet`));
const db = await DuckDBInstance.create(":memory:", { memory_limit: "4GB", threads: "4" });
const c = await db.connect();
const out = { dates: M.dates, w1: {}, w2: {} };
const wk = (d) => { const t = new Date(d + "T12:00:00Z"); const day = (t.getUTCDay() + 6) % 7; return new Date(t - day * 864e5).toISOString().slice(0, 10); };
const fri = new Map(M.dates.map((d, i) => [wk(d), i]));
let done = 0;
const t0 = Date.now();
for (const s of syms) {
  const rows = (await c.runAndReadAll(`SELECT strftime(date, '%Y-%m-%d') d,
      sum(CASE WHEN "right" IN ('C','CALL','call') THEN volume * abs(delta) * underlying_price ELSE 0 END) cd,
      sum(CASE WHEN "right" IN ('P','PUT','put') THEN volume * abs(delta) * underlying_price ELSE 0 END) pd,
      sum(volume) v
    FROM read_parquet('data/parquet/option_greeks_eod/${s}.parquet') WHERE date >= '2016-09-01' AND volume > 0 AND delta IS NOT NULL GROUP BY 1 ORDER BY 1`)).getRows();
  const d = rows.map((r) => r[0]), cd = rows.map((r) => Number(r[1])), pd = rows.map((r) => Number(r[2])), v = rows.map((r) => Number(r[3]));
  const w1 = new Array(M.dates.length).fill(null), w2 = new Array(M.dates.length).fill(null);
  for (let i = 0; i < d.length; i++) {
    const last = !d[i + 1] || wk(d[i + 1]) !== wk(d[i]);
    if (!last || i < 64) continue;
    const w = fri.get(wk(d[i]));
    if (w === undefined) continue;
    const sh = (a, b) => { let x = 0, y = 0; for (let k = a; k <= b; k++) { x += cd[k]; y += pd[k]; } return x + y > 0 ? (x - y) / (x + y) : null; };
    const s5 = sh(i - 4, i);
    let avg = 0, n = 0;
    for (let k = i - 64; k <= i - 5; k++) { const z = cd[k] + pd[k] > 0 ? (cd[k] - pd[k]) / (cd[k] + pd[k]) : null; if (z !== null) { avg += z; n++; } }
    let v5 = 0, v60 = 0;
    for (let k = i - 4; k <= i; k++) v5 += v[k];
    for (let k = i - 64; k <= i - 5; k++) v60 += v[k];
    if (s5 === null || n < 40) continue;
    w1[w] = Math.round((s5 - avg / n) * 1000) / 1000;
    w2[w] = v60 > 0 && (v5 / 5) / (v60 / 60) >= 2 && s5 > 0 ? 1 : 0;
  }
  out.w1[s] = w1; out.w2[s] = w2;
  if (++done % 100 === 0) console.log(`${done}/${syms.length} ${((Date.now() - t0) / 60000).toFixed(1)} min`);
}
writeFileSync("data/skynet/r15/flow.json", JSON.stringify(out));
console.log(`done ${syms.length} symbols in ${((Date.now() - t0) / 60000).toFixed(1)} min`);
