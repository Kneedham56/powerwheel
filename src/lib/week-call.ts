/**
 * The week's call: how hard to push Kyle's weekly put targets, from what the market shows at the last close.
 * Not a forecast. It reads four things anyone can see (S&P 500 vs its 50- and 200-day, the VIX, junk bonds vs
 * their 50-day) and maps them to Kyle's pay targets. Pure, no I/O. Its own version tag, like Kyle's picks: it
 * doesn't touch docs/RULES.md or src/lib/rules.ts, and the race and the bots never read it.
 *
 * Caveat (keep it in view): Skynet never found a timing rule that beat a random one on 2018-2025, so the call is
 * for sizing and survival, not for edge. The delta caps in Kyle's picks still hold at every level. Graded weekly.
 */
import { techAt, type Bar } from "./rules";

export const WEEK_CALL_VERSION = "WEEK-2026.12.13.1";

export type WeekCallLevel = "mega_green" | "green" | "neutral" | "red" | "mega_red";

/** Kyle's pay targets (premium ÷ strike per weekly put) at each level, best first. */
export const WEEK_CALL = {
  levels: {
    mega_green: { label: "Mega green", roc: 0.015, note: "1.5% only on quality names (CORE or $100B+); 1% on the rest. Delta caps still hold." },
    green: { label: "Slightly green", roc: 0.01, note: "Aim for 1% a week." },
    neutral: { label: "Neutral", roc: 0.008, note: "Aim for 0.8% a week." },
    red: { label: "Slightly red", roc: 0.0065, note: "Aim for 0.6 to 0.7% a week: further out." },
    mega_red: { label: "Mega red", roc: 0.002, note: "Sit out, or 0.2% at most, far out on quality names only." },
  } satisfies Record<WeekCallLevel, { label: string; roc: number; note: string }>,
  vix: { calm: 14, green: 18, elevated: 20, high: 25, panic: 30 },
  nearHigh: 0.01, // mega green: S&P 500 within 1% of its 20-day high
} as const;

const ORDER: WeekCallLevel[] = ["mega_red", "red", "neutral", "green", "mega_green"];

export interface WeekCall {
  version: string;
  as_of: string;
  level: WeekCallLevel;
  label: string;
  roc: number;
  note: string;
  why: string[]; // the facts behind it, one line each
  change: string[]; // what would move it a step
  inputs: { spy: number; spy50: number | null; spy200: number | null; vix: number | null; hyg: number | null; hyg50: number | null; spyHigh20: number | null };
}

const px = (n: number) => (n >= 100 ? n.toFixed(0) : n.toFixed(2));
/** 0.0065 → "0.65%", 0.008 → "0.8%", 0.01 → "1%" */
export const rocText = (r: number) => `${+(r * 100).toFixed(2)}%`;

export function weekCall(bars: Record<string, Bar[]>, vix: Bar[] | null | undefined): WeekCall | null {
  const spyBars = bars.SPY;
  if (!spyBars?.length) return null;
  const spy = techAt(spyBars)!;
  const hyg = bars.HYG?.length ? techAt(bars.HYG) : null;
  const v = vix?.length ? vix[vix.length - 1].close : null;
  const high20 = Math.max(...spyBars.slice(-20).map((b) => b.close));
  const T = WEEK_CALL.vix;

  const above50 = spy.sma50 !== null && spy.last > spy.sma50;
  const above200 = spy.sma200 !== null && spy.last > spy.sma200;
  const hygOk = hyg?.sma50 != null ? hyg.last > hyg.sma50 : null;
  const nearHigh = spy.last >= high20 * (1 - WEEK_CALL.nearHigh);

  let level: WeekCallLevel;
  if ((v !== null && v >= T.panic) || (!above200 && v !== null && v >= T.high)) level = "mega_red";
  else if (!above200 || (v !== null && v >= T.high) || (!above50 && ((v !== null && v >= T.elevated) || hygOk === false))) level = "red";
  else if (above50 && above200 && v !== null && v < T.green && hygOk !== false) level = v < T.calm && nearHigh && hygOk === true ? "mega_green" : "green";
  else level = "neutral";

  const why = [
    spy.sma200 !== null ? `S&P 500 (SPY) ${px(spy.last)} is ${above200 ? "above" : "below"} its 200-day (${px(spy.sma200)}).` : "S&P 500 200-day: not enough history.",
    spy.sma50 !== null ? `SPY is ${above50 ? "above" : "below"} its 50-day (${px(spy.sma50)}).` : "SPY 50-day: not enough history.",
    v !== null ? `Fear gauge (VIX) at ${v.toFixed(2)}: ${v >= T.panic ? "panic" : v >= T.high ? "high" : v >= T.elevated ? "elevated" : v >= T.green ? "normal" : v >= T.calm ? "calm" : "very calm"}.` : "VIX: no data.",
    hyg?.sma50 != null ? `Junk bonds (HYG) ${hyg.last.toFixed(2)} are ${hygOk ? "above" : "below"} their 50-day (${hyg.sma50.toFixed(2)}).` : "HYG: no data.",
  ];

  // what would move it one step either way, in lines anyone can watch
  const change: string[] = [];
  const up = (s: string) => change.push(`Better: ${s}`);
  const down = (s: string) => change.push(`Worse: ${s}`);
  if (level === "mega_red") {
    if (v !== null && v >= T.panic) up(`VIX back under ${T.panic}.`);
    if (!above200 && spy.sma200 !== null) up(`SPY back above ${px(spy.sma200)} (200-day).`);
  } else if (level === "red") {
    if (!above200 && spy.sma200 !== null) up(`SPY back above ${px(spy.sma200)} (200-day).`);
    if (!above50 && spy.sma50 !== null) up(`SPY back above ${px(spy.sma50)} (50-day)${v !== null && v >= T.elevated ? ` with VIX under ${T.elevated}` : ""}.`);
    if (v !== null && v >= T.high) up(`VIX under ${T.high}.`);
    if (hygOk === false && hyg?.sma50 != null) up(`HYG back above ${hyg.sma50.toFixed(2)}.`);
    down(`VIX at ${T.panic}+${above200 ? "" : `, or ${T.high}+ with SPY under its 200-day`}.`);
  } else if (level === "neutral") {
    if (spy.sma50 !== null && !above50) up(`SPY back above ${px(spy.sma50)} (50-day).`);
    if (v !== null && v >= T.green) up(`VIX under ${T.green}.`);
    if (spy.sma50 !== null && above50) down(`SPY closes under ${px(spy.sma50)} (50-day) with VIX ${T.elevated}+ or HYG under its 50-day.`);
    down(`VIX at ${T.high}+.`);
  } else if (level === "green") {
    up(`VIX under ${T.calm} with SPY within 1% of its 20-day high (${px(high20)}).`);
    if (spy.sma50 !== null) down(`SPY under ${px(spy.sma50)} (50-day), or VIX at ${T.green}+.`);
  } else {
    down(`VIX at ${T.calm}+, or SPY more than 1% off its 20-day high (${px(high20)}).`);
  }

  const L = WEEK_CALL.levels[level];
  return {
    version: WEEK_CALL_VERSION,
    as_of: spy.date,
    level,
    label: L.label,
    roc: L.roc,
    note: L.note,
    why,
    change,
    inputs: { spy: spy.last, spy50: spy.sma50, spy200: spy.sma200, vix: v, hyg: hyg?.last ?? null, hyg50: hyg?.sma50 ?? null, spyHigh20: high20 },
  };
}

/** Wednesday: the same call on Tuesday's close, against Sunday's. */
export interface WeekCallCheck {
  sunday: WeekCallLevel;
  now: WeekCall;
  verdict: "on_track" | "safer" | "press";
  say: string;
}

export function weekCallCheck(sunday: WeekCall | undefined, now: WeekCall | null): WeekCallCheck | null {
  if (!sunday || !now) return null;
  const d = ORDER.indexOf(now.level) - ORDER.indexOf(sunday.level);
  if (d === 0) return { sunday: sunday.level, now, verdict: "on_track", say: `Still ${now.label.toLowerCase()}: Sunday's call holds. Keep the ${rocText(now.roc)} target.` };
  if (d < 0)
    return {
      sunday: sunday.level,
      now,
      verdict: "safer",
      say: `Worse than Sunday (${WEEK_CALL.levels[sunday.level].label.toLowerCase()} → ${now.label.toLowerCase()}). New puts aim at ${rocText(now.roc)} or less, and close or roll any put that closes under its strike.`,
    };
  return {
    sunday: sunday.level,
    now,
    verdict: "press",
    say: `Better than Sunday (${WEEK_CALL.levels[sunday.level].label.toLowerCase()} → ${now.label.toLowerCase()}). Room to add: new puts can aim at ${rocText(now.roc)}, inside the delta caps.`,
  };
}
