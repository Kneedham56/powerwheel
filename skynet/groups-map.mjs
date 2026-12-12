// node --max-old-space-size=8000 skynet/groups-map.mjs  (run from the repo root, so @duckdb/node-api resolves)
// Round 15: point-in-time group map + rotation, money-flow and stress features, from daily bars only.
// Writes data/skynet/r15/map.json (per Friday: each stock's group fund, placebo group, accumulation; each fund's
// quadrant, fresh flag, flow) and data/skynet/r15/stress.json (per Friday: credit, curve, defensive, stress).
import { DuckDBInstance } from "@duckdb/node-api";
import { existsSync, readFileSync, writeFileSync } from "node:fs";

const OUT = "data/skynet/r15";
const BROAD = ["IWM", "RSP", "QQQ", "IWO", "IWN"];
const FUNDS = ["XLK", "XLV", "XLF", "XLE", "XLI", "XLB", "XLU", "XLP", "XLY", "XLC", "XLRE", "SMH", "IGV", "XBI", "GDX", "URA", "ITA", "KRE", "IBIT", "ARKK", "XRT", "XHB", "IYT", "UFO", "TAN"];
const EXTRA = ["SPY", "HYG", "IEF", ...BROAD];
const universe = readFileSync("data/skynet/tools/universes/full.txt", "utf8").trim().split(",");
const syms = [...new Set([...universe, ...FUNDS, ...EXTRA])];

const db = await DuckDBInstance.create(":memory:");
const c = await db.connect();
const list = syms.map((s) => `data/parquet/stock_bars/${s}.parquet`).filter((p) => existsSync(p));
const t0 = Date.now();
const res = await c.runAndReadAll(
  `SELECT symbol, strftime(date, '%Y-%m-%d') d, segment, close, volume FROM read_parquet([${list.map((p) => `'${p}'`).join(",")}]) WHERE adjustment = 'split' AND date >= '2016-01-01' ORDER BY symbol, date`,
);
const rows = res.getRows();
console.log(`bars: ${rows.length} rows, ${list.length} files, ${((Date.now() - t0) / 1000).toFixed(1)}s`);

const by = new Map();
for (const [s, d, seg, close, vol] of rows) {
  let b = by.get(s);
  if (!b) by.set(s, (b = { d: [], seg: [], c: [], v: [] }));
  b.d.push(d); b.seg.push(Number(seg)); b.c.push(Number(close)); b.v.push(Number(vol));
}
const dates = by.get("SPY").d;
const N = dates.length;
const di = new Map(dates.map((d, i) => [d, i]));
const ret = new Map(), cls = new Map(), volm = new Map();
for (const [s, b] of by) {
  const r = new Float64Array(N).fill(NaN), cc = new Float64Array(N).fill(NaN), vv = new Float64Array(N).fill(NaN);
  let lastSeg = null;
  for (let k = 0; k < b.d.length; k++) {
    const i = di.get(b.d[k]);
    if (i === undefined) continue;
    // a reused ticker: forget the old segment's closes
    if (lastSeg !== null && b.seg[k] !== lastSeg) { cc.fill(NaN, 0, i); vv.fill(NaN, 0, i); r.fill(NaN, 0, i); }
    lastSeg = b.seg[k];
    cc[i] = b.c[k]; vv[i] = b.v[k];
    if (k > 0 && b.seg[k] === b.seg[k - 1] && di.get(b.d[k - 1]) === i - 1 && b.c[k - 1] > 0) r[i] = b.c[k] / b.c[k - 1] - 1;
  }
  ret.set(s, r); cls.set(s, cc); volm.set(s, vv);
}
const spy = ret.get("SPY");
const ex = (s) => { const r = ret.get(s), o = new Float64Array(N); for (let i = 0; i < N; i++) o[i] = r[i] - spy[i]; return o; };

const wk = (d) => { const t = new Date(d + "T12:00:00Z"); const day = (t.getUTCDay() + 6) % 7; return new Date(t - day * 864e5).toISOString().slice(0, 10); };
const fridays = [];
for (let i = 0; i < N; i++) if (!dates[i + 1] || wk(dates[i + 1]) !== wk(dates[i])) fridays.push(i);
const F = fridays.filter((i) => dates[i] >= "2017-06-01");
console.log(`fridays: ${F.length} (${dates[F[0]]} → ${dates[F.at(-1)]})`);

const L = 126;
const fundEx = FUNDS.filter((f) => ret.has(f)).map((f) => [f, ex(f)]);
const stocks = universe.filter((s) => ret.has(s) && !FUNDS.includes(s) && !EXTRA.includes(s));
const out = { dates: F.map((i) => dates[i]), funds: fundEx.map(([f]) => f), group: {}, placebo: {}, acc: {}, fundState: {} };
const rng = (seed) => () => { seed |= 0; seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };

const t1 = Date.now();
const grp = {};
for (const s of stocks) {
  const x = ex(s);
  const g = (grp[s] = new Array(F.length).fill(-1));
  for (let w = 0; w < F.length; w++) {
    const end = F[w];
    let best = -1, bestC = 0.3;
    for (let f = 0; f < fundEx.length; f++) {
      const y = fundEx[f][1];
      let n = 0, sx = 0, sy = 0, sxx = 0, syy = 0, sxy = 0;
      for (let i = end - L + 1; i <= end; i++) {
        const a = x[i], b = y[i];
        if (a !== a || b !== b) continue;
        n++; sx += a; sy += b; sxx += a * a; syy += b * b; sxy += a * b;
      }
      if (n < 100) continue;
      const cv = sxy - (sx * sy) / n, va = sxx - (sx * sx) / n, vb = syy - (sy * sy) / n;
      if (va <= 0 || vb <= 0) continue;
      const corr = cv / Math.sqrt(va * vb);
      if (corr > bestC) { bestC = corr; best = f; }
    }
    g[w] = best;
  }
}
console.log(`map: ${stocks.length} stocks, ${((Date.now() - t1) / 1000).toFixed(1)}s`);

const plc = Object.fromEntries(stocks.map((s) => [s, new Array(F.length).fill(-1)]));
for (let w = 0; w < F.length; w++) {
  const R = rng(1000 + w);
  const mapped = stocks.filter((s) => grp[s][w] >= 0);
  const labels = mapped.map((s) => grp[s][w]);
  for (let i = labels.length - 1; i > 0; i--) { const j = Math.floor(R() * (i + 1)); [labels[i], labels[j]] = [labels[j], labels[i]]; }
  mapped.forEach((s, k) => (plc[s][w] = labels[k]));
}
const enc = (a) => a.map((v) => (v < 0 ? "." : String.fromCharCode(65 + v))).join("");
for (const s of stocks) { out.group[s] = enc(grp[s]); out.placebo[s] = enc(plc[s]); }

const retN = (s, i, n) => { const cc = cls.get(s); if (!cc || i - n < 0) return null; const a = cc[i - n], b = cc[i]; return a > 0 && b > 0 ? b / a - 1 : null; };
const rel = (a, b) => (a === null || b === null ? null : (1 + a) / (1 + b) - 1);
const quad = (t, m) => (t === null || m === null ? null : t >= 0 ? (m >= 0 ? "Leading" : "Weakening") : m >= 0 ? "Improving" : "Lagging");

for (const [f] of fundEx) {
  const qs = [], fresh = [], flow = [];
  for (let w = 0; w < F.length; w++) {
    const i = F[w];
    const q = quad(rel(retN(f, i, 63), retN("SPY", i, 63)), rel(retN(f, i, 20), retN("SPY", i, 20)));
    const q4 = w >= 4 ? qs[w - 4] : null;
    qs.push(q);
    fresh.push(q === "Improving" && q4 === "Lagging" ? 1 : 0);
    const cc = cls.get(f), vv = volm.get(f);
    let d20 = 0, d120 = 0, n20 = 0, n120 = 0;
    for (let k = i - 119; k <= i; k++) { if (k < 0 || cc[k] !== cc[k] || vv[k] !== vv[k]) continue; const dv = cc[k] * vv[k]; d120 += dv; n120++; if (k > i - 20) { d20 += dv; n20++; } }
    const ratio = n20 >= 15 && n120 >= 90 ? d20 / n20 / (d120 / n120) : null;
    const r4 = rel(retN(f, i, 20), retN("SPY", i, 20));
    flow.push(ratio === null || r4 === null ? null : Math.round((ratio - 1) * Math.sign(r4) * 1000) / 1000);
  }
  out.fundState[f] = { q: qs.map((q) => (q === "Lagging" ? "G" : q ? q[0] : ".")).join(""), fresh: fresh.join(""), flow };
}

for (const s of stocks) {
  const r = ret.get(s), vv = volm.get(s);
  out.acc[s] = F.map((i) => {
    let up = 0, dn = 0, tot = 0, n = 0;
    for (let k = i - 19; k <= i; k++) { if (k < 0 || r[k] !== r[k] || vv[k] !== vv[k]) continue; n++; tot += vv[k]; if (r[k] > 0) up += vv[k]; else if (r[k] < 0) dn += vv[k]; }
    return n >= 15 && tot > 0 ? Math.round(((up - dn) / tot) * 1000) / 1000 : null;
  });
}
writeFileSync(`${OUT}/map.json`, JSON.stringify(out));

const ext = (await c.runAndReadAll(`SELECT symbol, strftime(date, '%Y-%m-%d') d, close FROM read_parquet('data/parquet/ext_daily.parquet') WHERE symbol IN ('VIX','VIX3M')`)).getRows();
const vix = new Map(), vix3m = new Map();
for (const [s, d, cl] of ext) (s === "VIX" ? vix : vix3m).set(d, Number(cl));
const hyg = cls.get("HYG"), ief = cls.get("IEF");
const stress = F.map((i) => {
  let credit = null;
  if (i >= 50) { let sum = 0, n = 0; for (let k = i - 49; k <= i; k++) { const v = hyg[k] / ief[k]; if (Number.isFinite(v)) { sum += v; n++; } } const now = hyg[i] / ief[i]; if (n >= 45 && Number.isFinite(now)) credit = now < sum / n ? 1 : 0; }
  const v = vix.get(dates[i]), v3 = vix3m.get(dates[i]);
  const curve = v !== undefined && v3 !== undefined ? (v > v3 ? 1 : 0) : null;
  const d = ["XLU", "XLP", "XLV"].map((f) => retN(f, i, 63)), sp = retN("SPY", i, 63);
  const defensive = d.every((x) => x !== null) && sp !== null ? ((d[0] + d[1] + d[2]) / 3 > sp ? 1 : 0) : null;
  const n = [credit, curve, defensive].filter((x) => x !== null);
  return { date: dates[i], credit, curve, defensive, stress: n.length === 3 ? (credit + curve + defensive >= 2 ? 1 : 0) : null };
});
writeFileSync(`${OUT}/stress.json`, JSON.stringify(stress));
const rate = (k) => (stress.filter((x) => x[k] === 1).length / stress.filter((x) => x[k] !== null).length).toFixed(2);
console.log(`stress rates: credit ${rate("credit")}, curve ${rate("curve")}, defensive ${rate("defensive")}, stress ${rate("stress")}`);
const cover = stocks.map((s) => grp[s].filter((v) => v >= 0).length / F.length);
console.log(`mapped share of stock-weeks: ${(cover.reduce((a, b) => a + b, 0) / cover.length).toFixed(2)}`);
