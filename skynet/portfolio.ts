/**
 * Portfolio rulesets (round 9): the account is split into sub-accounts ("sleeves"), each run by its own ruleset on its
 * own share of the money, and put back to the target weights on a schedule. This is the "toolkit" idea: the Sunday
 * data picks the names, each champion is a tool, and a portfolio decides how much of the account each tool gets.
 *
 * Every sleeve is simulated on its own $100k account through the same weeks (so its trades, margin and interest are
 * its own); the portfolio then holds sleeve k as a sub-account worth h_k and moves money between sleeves only on
 * rebalance weeks, paying `cost` per dollar moved. Weights may add up to more than 1 (borrowing, at the T-bill + the
 * margin spread) or less (the rest earns the T-bill). With `volTarget`, the weights are scaled each rebalance by
 * target ÷ the portfolio's trailing realized volatility (capped), using only weeks before the rebalance.
 *
 * Weights are fixed in the ruleset: a portfolio never looks at results to choose them while it runs.
 */
import type { Trade } from "../src/lib/race";
import type { RunWeek, Holding } from "./results";
import type { Ruleset } from "./rulesets";

export interface PortfolioSleeve {
  /** a ruleset key from RULESETS (e.g. "jhin") */
  ruleset: string;
  /** --set style overrides on that ruleset */
  set?: string[];
  /** share of the account (1 = all of it) */
  weight: number;
  /** short label for notes and trade tags; default the ruleset key */
  label?: string;
}

export interface PortfolioLevers {
  sleeves: PortfolioSleeve[];
  /** how often sub-accounts go back to their weights (default "monthly" = every 4 weeks) */
  rebalance?: "weekly" | "monthly" | "quarterly" | "yearly";
  /** cost per $ moved between sleeves at a rebalance (default 0.001) */
  cost?: number;
  /** scale all weights by target ÷ trailing annualized vol (lookback weeks, default 26), clamped to [floor, cap] */
  volTarget?: { target: number; cap: number; floor?: number; lookback?: number };
}

interface SleeveOut {
  weeks: RunWeek[];
  trades: Trade[];
  interest: number;
}

const EVERY = { weekly: 1, monthly: 4, quarterly: 13, yearly: 52 } as const;

/**
 * Combine finished sleeve runs into the portfolio's weeks. `ratePct(date)` is the 3-month T-bill in percent;
 * `marginSpread` is what borrowing pays on top. Returns the portfolio's weeks, its trades (each sleeve's, tagged, at
 * the sleeve's own $100k size) and notes.
 */
export function combinePortfolio(
  rs: Ruleset,
  sleeves: SleeveOut[],
  capital: number,
  ratePct: (date: string) => number,
  marginSpread: number,
): { weeks: RunWeek[]; trades: Trade[]; interest: number; notes: string[] } {
  const P = rs.levers!.portfolio!;
  const n = Math.min(...sleeves.map((s) => s.weeks.length));
  const K = sleeves.length;
  const labels = P.sleeves.map((s) => s.label ?? s.ruleset);
  for (let t = 0; t < n; t++) {
    const d = sleeves[0].weeks[t].date;
    if (sleeves.some((s) => s.weeks[t].date !== d)) throw new Error(`portfolio ${rs.name}: sleeves disagree on week ${t} (${d})`);
  }
  const ret = (k: number, t: number) => {
    const w = sleeves[k].weeks;
    const prev = t === 0 ? capital : w[t - 1].ai_value;
    return w[t].ai_value / prev - 1;
  };
  const every = EVERY[P.rebalance ?? "monthly"];
  const cost = P.cost ?? 0.001;
  const base = P.sleeves.map((s) => s.weight);
  let h = new Array<number>(K).fill(0);
  let c = capital;
  let V = capital;
  let peak = capital;
  let maxDd = 0;
  let interest = 0;
  let moved = 0;
  const plain: number[] = []; // the unscaled weights' weekly return, for vol targeting
  const weeks: RunWeek[] = [];
  for (let t = 0; t < n; t++) {
    const date = sleeves[0].weeks[t].date;
    let scale = 1;
    if (t % every === 0) {
      if (P.volTarget) {
        const L = P.volTarget.lookback ?? 26;
        const hist = plain.slice(Math.max(0, t - L), t);
        if (hist.length >= 8) {
          const m = hist.reduce((a, b) => a + b, 0) / hist.length;
          const sd = Math.sqrt(hist.reduce((a, b) => a + (b - m) ** 2, 0) / (hist.length - 1)) * Math.sqrt(52);
          scale = sd > 0 ? Math.min(P.volTarget.cap, Math.max(P.volTarget.floor ?? 0, P.volTarget.target / sd)) : 1;
        }
      }
      const nh = base.map((w) => w * scale * V);
      const mv = nh.reduce((s, x, k) => s + Math.abs(x - h[k]), 0);
      moved += mv;
      h = nh;
      c = V - h.reduce((a, b) => a + b, 0) - mv * cost;
    }
    const wsum = h.reduce((a, b) => a + b, 0);
    plain.push(wsum > 0 ? h.reduce((s, x, k) => s + x * ret(k, t), 0) / wsum : 0);
    for (let k = 0; k < K; k++) h[k] *= 1 + ret(k, t);
    const rate = (c >= 0 ? ratePct(date) / 100 : ratePct(date) / 100 + marginSpread) / 52;
    interest += c * rate;
    c *= 1 + rate;
    const prevV = V;
    V = h.reduce((a, b) => a + b, 0) + c;
    peak = Math.max(peak, V);
    const dd = V / peak - 1;
    maxDd = Math.min(maxDd, dd);
    // the week row: sleeve 0's benchmark columns, the portfolio's own value columns
    const rows = sleeves.map((s) => s.weeks[t]);
    const share = (k: number) => h[k] / Math.max(1e-9, rows[k].ai_value); // sub-account size ÷ the sleeve run's size
    const counts: Record<string, number> = {};
    for (const [k, r] of rows.entries()) for (const [key, x] of Object.entries(r.counts ?? {})) counts[key] = (counts[key] ?? 0) + x * share(k);
    for (const key of Object.keys(counts)) counts[key] = Math.round(counts[key] * 10) / 10;
    const holdings = new Map<string, Holding>();
    for (const [k, r] of rows.entries())
      for (const x of r.holdings ?? []) {
        const e = holdings.get(x.symbol) ?? { symbol: x.symbol, shares: 0, price: x.price };
        e.shares += x.shares * share(k);
        holdings.set(x.symbol, e);
      }
    weeks.push({
      ...rows[0],
      ai_value: V,
      ai_return: V / capital - 1,
      ai_week_return: V / prevV - 1,
      ai_drawdown: dd,
      ai_max_drawdown: maxDd,
      premium: rows.reduce((s, r, k) => s + (r.premium ?? 0) * share(k), 0),
      exposure: rows.reduce((s, r, k) => s + (r.exposure ?? 0) * share(k), 0),
      leverage: V > 0 ? rows.reduce((s, r, k) => s + (r.exposure ?? 0) * share(k), 0) / V : 0,
      counts,
      note: `${labels.map((l, k) => `${l} ${Math.round((h[k] / V) * 100)}%`).join(", ")}${scale !== 1 ? ` (vol scale ${scale.toFixed(2)})` : ""}`,
      rules_version: rs.name,
      holdings: [...holdings.values()].map((x) => ({ ...x, shares: Math.round(x.shares * 1000) / 1000 })).sort((a, b) => b.shares * b.price - a.shares * a.price),
    });
    if (V <= 0) break;
  }
  const trades: Trade[] = sleeves.flatMap((s, k) =>
    s.trades.map((tr) => ({
      ...tr,
      id: `${k}:${tr.id}`,
      position_id: tr.position_id ? `${k}:${tr.position_id}` : tr.position_id,
      note: `[${labels[k]}] ${tr.note ?? ""}`,
      rules_version: rs.name,
    })),
  ).sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  const notes = [
    `Portfolio of ${K} sub-accounts: ${P.sleeves.map((s, k) => `${labels[k]} ${Math.round(s.weight * 100)}%`).join(", ")}; back to weights ${P.rebalance ?? "monthly"}${P.volTarget ? `, scaled to ${Math.round(P.volTarget.target * 100)}% vol (cap ${P.volTarget.cap}x)` : ""}.`,
    `Trades are listed at each sleeve's own size (a $100k account), not scaled to its share; the weekly values are the portfolio's. Money moved between sleeves: ${Math.round(moved / capital)}x the start, at ${(cost * 100).toFixed(2)}% a dollar.`,
  ];
  return { weeks, trades, interest: interest + sleeves.reduce((s, x) => s + x.interest, 0) / K, notes };
}
