import "server-only";
import { connection } from "next/server";
import { createAdminClient } from "./supabase";
import type { SundayReport, WednesdayReport } from "./prep";

export interface LogRow {
  week_of: string;
  rules_version: string;
  rank: number | null;
  is_baseline: boolean;
  symbol: string;
  score: number | null;
  strike: number;
  expiration: string;
  premium: number;
  underlying: number | null;
  close_at_expiry: number | null;
  outcome: "expired" | "assigned" | null;
  pnl: number | null;
  roc: number | null;
}

/** Kyle's picks as logged and settled (kyle_pick_log, migrations 0007 and 0008). */
export interface KyleLogRow {
  week_of: string;
  rank: number | null;
  symbol: string;
  tier: string;
  target: number;
  strike: number;
  expiration: string;
  premium: number;
  outcome: "expired" | "assigned" | null;
  pnl: number | null;
  roc: number | null;
}

/** The Sunday report for a week (latest when none given), its Wednesday check, the week list and the pick log. */
export async function loadPrep(week?: string) {
  await connection();
  const client = createAdminClient();
  const empty = { sunday: null, wednesday: null, weeks: [] as string[], log: [] as LogRow[], kyleLog: [] as KyleLogRow[] };

  const weeksRes = await client.from("prep_reports").select("week_of").eq("kind", "sunday").order("week_of", { ascending: false }).limit(52);
  if (weeksRes.error) return empty; // tables not set up yet (e.g. the demo database)
  const weeks = (weeksRes.data ?? []).map((r) => r.week_of as string);
  const target = week && weeks.includes(week) ? week : weeks[0];
  if (!target) return { ...empty, weeks };

  const [s, w, l, k] = await Promise.all([
    client.from("prep_reports").select("data").eq("kind", "sunday").eq("week_of", target).single(),
    client.from("prep_reports").select("data").eq("kind", "wednesday").eq("week_of", target).maybeSingle(),
    client.from("pick_log").select("*").order("week_of", { ascending: false }).limit(500),
    client.from("kyle_pick_log").select("week_of, rank, symbol, tier, target, strike, expiration, premium, outcome, pnl, roc").order("week_of", { ascending: false }).limit(500),
  ]);
  // the table may not exist yet (migration 0007): then there's simply no Kyle log
  const kyleLog = (k.error ? [] : (k.data ?? [])).map((r) => ({
    ...r,
    target: Number(r.target),
    strike: Number(r.strike),
    premium: Number(r.premium),
    pnl: r.pnl === null ? null : Number(r.pnl),
    roc: r.roc === null ? null : Number(r.roc),
  })) as KyleLogRow[];
  const log = (l.data ?? []).map((r) => ({
    ...r,
    strike: Number(r.strike),
    premium: Number(r.premium),
    underlying: r.underlying === null ? null : Number(r.underlying),
    close_at_expiry: r.close_at_expiry === null ? null : Number(r.close_at_expiry),
    pnl: r.pnl === null ? null : Number(r.pnl),
    roc: r.roc === null ? null : Number(r.roc),
  })) as LogRow[];
  return {
    sunday: (s.data?.data as SundayReport) ?? null,
    wednesday: (w.data?.data as WednesdayReport) ?? null,
    weeks,
    log,
    kyleLog,
  };
}

/** Skynet's weekly picks (skynet_weeks, written by `npm run bots -- rank`): market data only, safe for the public page. */
export interface SkynetPicks {
  week_of: string;
  as_of: string;
  vix: number | null;
  passed: number;
  top: { symbol: string; smooth: number | null; mom12: number | null; price: number }[];
}

export async function loadSkynetPicks(week?: string): Promise<SkynetPicks | null> {
  const db = createAdminClient();
  let q = db.from("skynet_weeks").select("week_of, as_of, data").order("week_of", { ascending: false }).limit(1);
  if (week) q = db.from("skynet_weeks").select("week_of, as_of, data").lte("week_of", week).order("week_of", { ascending: false }).limit(1);
  const { data, error } = await q.maybeSingle();
  if (error || !data) return null;
  const d = data.data as { vix?: number | null; big?: string[]; top?: SkynetPicks["top"] };
  return { week_of: data.week_of, as_of: data.as_of, vix: d.vix ?? null, passed: d.big?.length ?? 0, top: (d.top ?? []).slice(0, 15) };
}
