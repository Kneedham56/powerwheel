/**
 * Chart "key levels" as a chartist draws them, computed strictly from bars up to a date (no look-ahead).
 *
 * Pure code: no I/O. Give it one split-adjusted series (one `segment` of a ticker) plus the raw closes, and ask for the
 * levels or zones as of any bar index t. Everything it reads sits at index ≤ t:
 *  - swing highs/lows: pivots `pivot` bars each side, so a pivot at j is only known from j + pivot on
 *  - double bottoms/tops: two confirmed swing lows (highs) 10–120 bars apart, within ½ ATR, with a 3-ATR rally (drop)
 *    between them, not broken since
 *  - 20/50/200-day and 20/200-week moving averages (the week in progress counts with its latest close)
 *  - round numbers, in that day's raw dollars (the grid a chart shows: 10s around 150, 50s around 600)
 *  - Fibonacci 38.2/50/61.8/78.6% retracements of the largest swing (highest high vs lowest low) over the last 1–2 years
 * Zones: the levels within `rangePct` of price, grouped from the bottom up while they sit within `zoneAtr` ATRs of the
 * zone's first level. A zone's score is how many kinds of level it holds (a swing high and a swing low count as one
 * kind, each Fib ratio and each moving average as its own).
 *
 * Research only (round 12, the confluence study); nothing in production reads it.
 */

export interface Series {
  date: string[];
  open: number[];
  high: number[];
  low: number[];
  close: number[]; // split-adjusted
  raw: number[]; // raw close (for round numbers)
}

export type LevelKind =
  | "swing"
  | "double"
  | "ma20d"
  | "ma50d"
  | "ma200d"
  | "ma20w"
  | "ma200w"
  | "round"
  | "fib382"
  | "fib50"
  | "fib618"
  | "fib786";

export interface Level {
  kind: LevelKind;
  price: number; // split-adjusted terms, like the series
}

export interface Zone {
  lo: number;
  hi: number;
  mid: number;
  levels: Level[];
  score: number; // distinct kinds
}

export interface LevelOpts {
  pivot: number;
  swingLookback: number;
  fibLookback: number;
  fibMinBars: number;
  fibMinAtr: number;
  zoneAtr: number;
  rangePct: number;
  doubleTolAtr: number;
  doubleMinGap: number;
  doubleMaxGap: number;
  doubleMoveAtr: number;
}

export const LEVEL_DEFAULTS: LevelOpts = {
  pivot: 10,
  swingLookback: 252,
  fibLookback: 504,
  fibMinBars: 252,
  fibMinAtr: 4,
  zoneAtr: 1,
  rangePct: 0.35,
  doubleTolAtr: 0.5,
  doubleMinGap: 10,
  doubleMaxGap: 120,
  doubleMoveAtr: 3,
};

export const FIBS: [LevelKind, number][] = [
  ["fib382", 0.382],
  ["fib50", 0.5],
  ["fib618", 0.618],
  ["fib786", 0.786],
];

/** The round-number step a chart's grid shows at price p: 1s at 15, 5s at 40, 10s at 150, 50s at 600, 100s at 1,500. */
export function roundStep(p: number) {
  const mag = 10 ** Math.floor(Math.log10(p));
  return p / mag < 3 ? mag / 10 : mag / 2;
}

export class LevelBook {
  readonly n: number;
  readonly atr14: number[];
  private cs: number[]; // prefix sums of close
  private pivLo: number[] = []; // pivot indices, ascending
  private pivHi: number[] = [];
  readonly weekEnd: boolean[]; // the last bar of its calendar week (Mon–Sun)
  private wkEndIdx: number[] = [];
  private wkCs: number[] = [0]; // prefix sums of week-end closes
  readonly o: LevelOpts;

  constructor(
    readonly s: Series,
    opts: Partial<LevelOpts> = {},
  ) {
    this.o = { ...LEVEL_DEFAULTS, ...opts };
    const n = (this.n = s.close.length);
    const tr = s.close.map((_, i) =>
      i === 0 ? s.high[i] - s.low[i] : Math.max(s.high[i] - s.low[i], Math.abs(s.high[i] - s.close[i - 1]), Math.abs(s.low[i] - s.close[i - 1])),
    );
    this.atr14 = new Array(n).fill(NaN);
    let sum = 0;
    for (let i = 0; i < n; i++) {
      sum += tr[i];
      if (i >= 14) sum -= tr[i - 14];
      if (i >= 13) this.atr14[i] = sum / 14;
    }
    this.cs = [0];
    for (let i = 0; i < n; i++) this.cs.push(this.cs[i] + s.close[i]);
    const L = this.o.pivot;
    for (let j = L; j + L < n; j++) {
      let lo = true;
      let hi = true;
      for (let k = 1; k <= L && (lo || hi); k++) {
        if (!(s.low[j] < s.low[j - k] && s.low[j] <= s.low[j + k])) lo = false;
        if (!(s.high[j] > s.high[j - k] && s.high[j] >= s.high[j + k])) hi = false;
      }
      if (lo) this.pivLo.push(j);
      if (hi) this.pivHi.push(j);
    }
    const wk = s.date.map(mondayOf);
    this.weekEnd = s.date.map((_, i) => i === n - 1 || wk[i + 1] !== wk[i]);
    for (let i = 0; i < n; i++)
      if (this.weekEnd[i]) {
        this.wkEndIdx.push(i);
        this.wkCs.push(this.wkCs[this.wkCs.length - 1] + s.close[i]);
      }
  }

  atr(t: number) {
    return this.atr14[t];
  }

  /** Simple moving average of the last n closes through t, or NaN. */
  sma(t: number, n: number) {
    return t + 1 >= n ? (this.cs[t + 1] - this.cs[t + 1 - n]) / n : NaN;
  }

  /** Weekly SMA through t: the n−1 completed weeks before t's week plus t's close. */
  weeklySma(t: number, n: number) {
    // completed week-ends strictly before t (a week-end before t is always in an earlier week)
    let lo = 0;
    let hi = this.wkEndIdx.length;
    while (lo < hi) {
      const m = (lo + hi) >> 1;
      if (this.wkEndIdx[m] < t) lo = m + 1;
      else hi = m;
    }
    const k = lo; // count of week-ends < t
    if (k < n - 1) return NaN;
    return (this.wkCs[k] - this.wkCs[k - (n - 1)] + this.s.close[t]) / n;
  }

  /** Confirmed pivots (index ≥ from) known by t. */
  private pivots(list: number[], t: number, from: number) {
    const out: number[] = [];
    for (const j of list) {
      if (j < from) continue;
      if (j + this.o.pivot > t) break;
      out.push(j);
    }
    return out;
  }

  /** The largest swing over the Fib lookback: { lo, hi, loIdx, hiIdx, up } (up = the low came first), or undefined. */
  fibSwing(t: number) {
    const W = Math.min(this.o.fibLookback, t + 1);
    if (W < this.o.fibMinBars) return undefined;
    let hiIdx = t - W + 1;
    let loIdx = hiIdx;
    for (let i = t - W + 1; i <= t; i++) {
      if (this.s.high[i] > this.s.high[hiIdx]) hiIdx = i;
      if (this.s.low[i] < this.s.low[loIdx]) loIdx = i;
    }
    const hi = this.s.high[hiIdx];
    const lo = this.s.low[loIdx];
    if (!(hi - lo >= this.o.fibMinAtr * this.atr14[t])) return undefined;
    return { lo, hi, loIdx, hiIdx, up: loIdx < hiIdx };
  }

  /** Fib retracement levels of the largest swing: measured down from the high after an up move, up from the low after a down move. */
  fibLevels(t: number): Level[] {
    const sw = this.fibSwing(t);
    if (!sw) return [];
    const r = sw.hi - sw.lo;
    return FIBS.map(([kind, f]) => ({ kind, price: sw.up ? sw.hi - f * r : sw.lo + f * r }));
  }

  /** Every level as of bar t. */
  levels(t: number): Level[] {
    const s = this.s;
    const o = this.o;
    const atr = this.atr14[t];
    const out: Level[] = [];
    if (!(atr > 0)) return out;
    const from = t - o.swingLookback + 1;
    const lows = this.pivots(this.pivLo, t, from);
    const highs = this.pivots(this.pivHi, t, from);
    for (const j of lows) out.push({ kind: "swing", price: s.low[j] });
    for (const j of highs) out.push({ kind: "swing", price: s.high[j] });
    // double bottoms / tops
    const minAfter = (j: number) => {
      let m = Infinity;
      for (let i = j + 1; i <= t; i++) m = Math.min(m, s.low[i]);
      return m;
    };
    const maxAfter = (j: number) => {
      let m = -Infinity;
      for (let i = j + 1; i <= t; i++) m = Math.max(m, s.high[i]);
      return m;
    };
    for (let x = 0; x < lows.length; x++)
      for (let y = x + 1; y < lows.length; y++) {
        const a = lows[x];
        const b = lows[y];
        const gap = b - a;
        if (gap < o.doubleMinGap || gap > o.doubleMaxGap) continue;
        if (Math.abs(s.low[a] - s.low[b]) > o.doubleTolAtr * atr) continue;
        let top = -Infinity;
        for (let i = a; i <= b; i++) top = Math.max(top, s.high[i]);
        const base = Math.min(s.low[a], s.low[b]);
        if (top - Math.max(s.low[a], s.low[b]) < o.doubleMoveAtr * atr) continue;
        if (minAfter(b) < base - o.doubleTolAtr * atr) continue; // broken
        out.push({ kind: "double", price: (s.low[a] + s.low[b]) / 2 });
      }
    for (let x = 0; x < highs.length; x++)
      for (let y = x + 1; y < highs.length; y++) {
        const a = highs[x];
        const b = highs[y];
        const gap = b - a;
        if (gap < o.doubleMinGap || gap > o.doubleMaxGap) continue;
        if (Math.abs(s.high[a] - s.high[b]) > o.doubleTolAtr * atr) continue;
        let bot = Infinity;
        for (let i = a; i <= b; i++) bot = Math.min(bot, s.low[i]);
        const top = Math.max(s.high[a], s.high[b]);
        if (Math.min(s.high[a], s.high[b]) - bot < o.doubleMoveAtr * atr) continue;
        if (maxAfter(b) > top + o.doubleTolAtr * atr) continue;
        out.push({ kind: "double", price: (s.high[a] + s.high[b]) / 2 });
      }
    // moving averages
    const mas: [LevelKind, number][] = [
      ["ma20d", this.sma(t, 20)],
      ["ma50d", this.sma(t, 50)],
      ["ma200d", this.sma(t, 200)],
      ["ma20w", this.weeklySma(t, 20)],
      ["ma200w", this.weeklySma(t, 200)],
    ];
    for (const [kind, p] of mas) if (p > 0) out.push({ kind, price: p });
    // round numbers in raw dollars
    const k = s.raw[t] / s.close[t];
    const p = s.raw[t];
    const step = roundStep(p);
    for (let r = Math.ceil((p * (1 - o.rangePct)) / step) * step; r <= p * (1 + o.rangePct); r += step) if (r > 0) out.push({ kind: "round", price: r / k });
    out.push(...this.fibLevels(t));
    return out;
  }

  /** Levels within rangePct of the close, grouped into zones no wider than zoneAtr ATRs, lowest first. */
  zones(t: number): Zone[] {
    const c = this.s.close[t];
    const atr = this.atr14[t];
    const lv = this.levels(t)
      .filter((l) => l.price > c * (1 - this.o.rangePct) && l.price < c * (1 + this.o.rangePct))
      .sort((a, b) => a.price - b.price);
    const out: Zone[] = [];
    let cur: Level[] = [];
    const flush = () => {
      if (!cur.length) return;
      const lo = cur[0].price;
      const hi = cur[cur.length - 1].price;
      out.push({ lo, hi, mid: cur.reduce((a, l) => a + l.price, 0) / cur.length, levels: cur, score: new Set(cur.map((l) => l.kind)).size });
      cur = [];
    };
    for (const l of lv) {
      if (cur.length && l.price - cur[0].price > this.o.zoneAtr * atr) flush();
      cur.push(l);
    }
    flush();
    return out;
  }
}

export function mondayOf(d: string) {
  const x = new Date(`${d}T12:00:00Z`);
  const dow = (x.getUTCDay() + 6) % 7;
  x.setUTCDate(x.getUTCDate() - dow);
  return x.toISOString().slice(0, 10);
}
