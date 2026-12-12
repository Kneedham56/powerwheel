@AGENTS.md

# PowerWheel — project context

Personal tracking + reporting app for Kyle's options **wheel strategy** (sell CSPs → get assigned → sell CCs → called away).
The AI forecasting / watchlist ideas in `docs/PRD-v1.0.md` are **parked**; current scope is tracking and reporting only.

## What it must handle
- Two Robinhood accounts: **Individual** and **Joint**. (A Roth IRA and an "Agentic" account also exist — not tracked unless Kyle asks.)
- Reporting **streams**, independent of accounts: Individual Wheel, Joint Wheel, Tesla CC (TSLA calls + shares inside Joint).
  Streams are data, not code — new ones are added in Settings; `stream_rules` auto-assign positions.
- Lifecycle events: sell to open, buy back early, roll (close + reopen as one chain), expire worthless, assignment (CSP → shares, CC → called away).
- Performance relative to account value (weekly `snapshots`), YTD / all-time / by-year filters, wins vs losses.
- Previous tracking was a weekly Google Sheet (ticker, call/put strike, qty, premium, potential win, assigned?, return % = premium / collateral).

## Architecture
- Next.js 16 App Router + Tailwind v4 + Recharts; server components + server actions. Runs on localhost (no auth yet — add Supabase Auth before deploying).
- Supabase Postgres. Schema: `supabase/migrations/*.sql`, applied in order with `npm run sql -- -f <file>` (uses `DIRECT_URL`). Schema changes go in a new numbered migration; never edit an applied one. RLS on, no policies; server uses `SUPABASE_SECRET_KEY`.
- Tables: `accounts`, `streams`, `stream_rules`, `positions` (one contract series / stock lot), `transactions` (events), `snapshots`.
  Views: `v_positions` (P&L per position), `v_transactions`.
- DB triggers own the math: `transactions.amount` (signed cash, ×100 for options, net of fees) and `positions.status` / `closed_at`.
- `src/lib/trades.ts` — lifecycle operations, shared by the app and `scripts/sync.ts` (keep it free of Next.js imports).
- `src/lib/reports.ts` — pure reporting functions. "Realized" = roll chains closed in the period; "cash" = option cash flow by date. New metrics go here.
- `src/lib/cycles.ts` — wheel cycles: per account+ticker, first put assignment until assigned shares are gone; total = assigned put premium + covered-call premium while holding + share P&L vs strike.
- `scripts/sync.ts` + `docs/SYNC.md` — Robinhood import (idempotent via leg ids in `transactions.broker_ref`).
- `src/lib/csv-import.ts` + `/import` page + `npm run sync -- csv <file> --account <name> [--dry-run]` — import a Robinhood *Account activity report* CSV (one file = one account; no AI or connector needed, so other people can use it). Pure planner (rolls are guessed from same-day trades; same-day fills of a contract merge into one position) + executor over `trades.ts`. Idempotent via a content hash in `broker_ref`. Cash rows (interest, margin interest, deposits) and share buys not from an assignment aren't tracked. Validated against the order-based sync: contract counts match exactly; win rate / realized P&L within ~1–3% (the CSV includes fees, the order sync doesn't).

## Rules and weekly prep
- **One ruleset, two halves:** `docs/RULES.md` (plain words) and `src/lib/rules.ts` (thresholds, weights, indicator math, scoring). Same `RULES_VERSION` in both. Every decision-maker reads them: the weekly prep now, the AI-vs-Kyle race next. Change a rule → edit both, bump the version, add a changelog line.
- **Weekly prep:** `src/lib/prep.ts` (pure builder) + `scripts/prep.ts` (`npm run prep -- …`, I/O and DB) + `docs/PREP.md` (the runbook the Sunday and Wednesday routines follow). Reports go to `prep_reports` (jsonb), the top 5 picks plus an SPY baseline to `pick_log`, settled at expiry the next Sunday.
- **Kyle's picks:** a second list in the Sunday report (`kyle` in `prep_reports.data`, `src/lib/kyle-picks.ts`, own version `KYLE-…`, not RULES): the furthest-out strike paying Kyle's 0.8% / 1% / 0.6% weekly targets at delta ≤ 0.20, in five tiers (top, 0.8%, stretch to delta 0.25, safe, boring low-IV quality names at 0.6% to delta 0.30), up to 30 ranked by tier then cushion in expected moves (top 5 + 25 more; drops in a collapsed list). Built from `quotes` + `kyle_quotes.json` (`kyleQuotes`, up to 45 names) after the live picks are final; every ranked name logged to `kyle_pick_log` (0007, 0008). The race and the bots never read it. Runbook section in `docs/PREP.md`.
- **Prep fact-check:** `src/lib/prep-check.ts` (pure) runs in every `npm run prep -- build`: each number in the prose vs the bars (`facts`), one number per line, sections agreeing (gauges, levels, plain read vs rotation and picks), VIX/S&P/Nasdaq vs FRED; errors block the save. Plus a reviewer helper agent each Sunday. Proposal and options: `docs/PREP-FACTCHECK.md`. The page leads with the "In a hurry" block (`brief`, built by `buildBrief`).
- **`/prep` is public** (exempted in `src/proxy.ts`): market and watchlist data only. Never put anything about an account in a report (holdings, sizes, leverage, P&L).

## AI-vs-Kyle race
- A paper AI plays the same ruleset with its own playbook (`AI` in `rules.ts`, RULES.md section 10) against the real Individual account. **Paper only**: it never places, changes or cancels an order.
- `src/lib/race.ts` (pure engine: Monday entry, Wednesday take-profit and redeploy, Friday settlement, the review that grades both sides' trades) + `scripts/race.ts` (`npm run race -- …`, I/O and DB) + `docs/RACE.md` (the runbook the Monday, Wednesday and Friday routines follow). It trades the week's Sunday report from `prep_reports`, so rule changes reach it on the next run.
- Tables: `races`, `race_state` (engine state, version-pinned), `race_weeks`, `race_trades`, `race_reviews`, `race_lessons` (proposed rule changes; nothing changes a rule until Kyle adopts it). `/race` is private; Kyle's side shows returns and per-trade results, never his account value.

## Skynet paper bots
- Frozen Skynet rulesets trading on paper every week next to the race, against the same real account: Shen, Varus, Braum, Ashe and Seraphine (all skip ETFs; Seraphine also sells puts in earnings weeks, so she runs Wednesdays too, from `scripts/bots-puts.ts`). Each is a `races` row with `playbook` (the ruleset key) and `ruleset` (the pinned snapshot); decisions come from `skynet/engine.ts`, the code the backtests run.
- `scripts/bots.ts` (`npm run bots -- …`, I/O and DB) + `docs/BOTS.md` (the Sunday ranking, Monday 3:30pm ET entry, Wednesday put-bot run, Friday settlement routines). The Sunday ranking goes to `skynet_weeks`; the universe is `scripts/bots-universe.json` (676 stocks that traded $100M+/day in 2025; the Robinhood scanner can't list them). `/race?race=skynet-shen` etc. shows each bot; the races table at the top compares them.
- Paper only, like the race. Never put an account value anywhere but the database.

## Skynet (backtest research)
- A research bot that replays rulesets over historical data. It's kept **separate from production**: it never changes `rules.ts`, prep or the race; Kyle adopts a Skynet ruleset explicitly.
- Skynet rulesets are named after random League of Legends champions, never reused. Sweep variants hang under a parent, like "Ahri · delta 0.22".
- `skynet/` holds the code. Data: `skynet/data.ts` (`npm run skynet -- …`) pulls ThetaData (through the local Theta Terminal) plus Cboe and FRED into `data/skynet.duckdb`, which is gitignored and licensed personal-use only: never commit or share it. Runbook: `docs/SKYNET-DATA.md`.
- Decisions inside a backtest run are pure code. An AI can't unlearn market history, so it only works between runs.
- Backtest: `npm run skynet -- backtest --ruleset kindred [--from --to --symbols]` (runbook `docs/SKYNET-BACKTEST.md`). Rulesets are frozen copies in `skynet/rulesets.ts` (Kindred = live rules 2026.11.16.1; the live rules have moved on since; Nasus = Kindred + SPY 175-day gate, 25% covered calls, 70% take profit; Azir = Nasus + a reworked Sunday report via `levers.prep`; Veigar = Azir + no names with 60-day vol above 80%; Talon = swing trading only, no options, from Azir's report (`levers.swing`, `skynet/swing.ts`); Zed = Azir with no covered calls + a 0.3x Talon swing book; Braum = buy and hold only, 10 stocks by steady up weeks + 12-month momentum, sold only for a better name each quarter (`levers.hold`, `skynet/hold.ts`); Ornn = Braum's book on the cash + Azir's wheel on the margin above 1x; Jhin = weekly long calls only, 3% of the account a week on 5 steady-momentum stocks (`levers.longs`, `skynet/longs.ts`; `npm run skynet -- longs-study` grades every name's weekly call and put first); Xayah = Azir with no covered calls + Jhin's calls at 2%; Zilean = Azir with 45-day puts at 0.30 delta, bought back at 21 days left (`levers.dte`, needs `npm run skynet -- cache --long`); Lux = LEAPS calls only, 5 steady-momentum stocks at 0.70 delta about 400 days out, 1x exposure, rolled at 120 days left (`levers.leaps`, `skynet/leaps.ts`; the long-dated wheel and long puts lost); Taric = Azir with no covered calls + Lux's book beside it; Ashe = Jhin skipping event weeks (front-week IV ÷ next week's > 1.05); Varus = Braum's book at 0.7x + Ashe's calls at 2.5% in one account, the round-9 toolkit champion; Shen = Braum's book 0.6x + Ashe's calls 1%, no ETFs (`ETFS`, `exclude`), the round-10 live proposal for 2027; Seraphine = Shen + Azir's puts on the margin only in event weeks (`levers.prep.filters.term` ≥ 1.05), assignment allowed: Kyle's own plan, round 11 (event-week puts beat random puts; the margin buys about what a bigger share book buys); Kayle = Azir + Kyle's fear meter and hot-tape lock from his 2026 trades (`levers.fear`; no better than a random skip on 2018–25); Morgana = Azir at Kyle's full buying power (2x every week, half size on risk-off weeks instead of stopping); his 1% ROC targets (`levers.rocTiers`) lost to Azir's strike, and `levers.fill` (index puts for leftover power) and `otherCap` were within noise; Nami = Azir trading Kyle's picks (`levers.kyle`, `skynet/kyle.ts`: the live `kyle-picks.ts` list rebuilt each Sunday with market-cap and earnings stand-ins); `levers.maxRolls` caps the Friday decide rule's rolls per put (0 to unlimited were within noise, so the live one-roll rule was dropped in 2026.12.11); round 15 (`levers.groups`, `stress`, `volSize`, `sellAssigned`, `whales`, `hold.maxPerGroup`; inputs built by `skynet/groups-map.mjs` and `skynet/options-flow.mjs`) tested sector rotation, options flow and crash signals, and none beat its placebo; `levers.portfolio` (`skynet/portfolio.ts`) splits the account into sub-accounts run by other rulesets); variants use `--set` and Skynet-only `levers`, and `npm run skynet -- sweep --jobs <file>` runs many in one process; `npm run skynet -- picks` grades every Sunday candidate (check a ranking idea there first, then backtest it on the full universe plus random 80% slices, because single runs of a ranking change are mostly noise); `levers.prep.adapt` makes the report switch or blend two rankings on regime features (`npm run skynet -- regime`), and every timing rule tried so far did no better than a random switch, so always test one against a placebo (`coin`, `u`, `crash.lag`, `rand`); `skynet/logic.ts` + `skynet/engine.ts` mirror the RULES-reading parts of rules/prep/race with the ruleset passed in, and `npm run skynet -- parity` must pass after any change to rules.ts, prep.ts or race.ts. Results go to `data/backtests/` (gitignored); the local `/skynet` page (`src/app/skynet`, `src/lib/skynet-runs.ts`) shows them; its Study tab reads `data/skynet/study.json` (local), the hand-picked runs Kyle should read: update it when a round ends. Nautilus is a side study, not a ruleset: TSLA covered calls on shares never let go (`npm run skynet -- cc-study`, `skynet/cc-study.ts`; results and its 2026 pre-registration in `data/skynet/cc/`). The Study tab opens with Skynet's report (study.json `report`, `src/app/skynet/Report.tsx`; rebuilt by `data/skynet/toolkit/mix/build-report.js` + `compose-report.js`). Round 10's picks study and live-trading studies (execution, risk, ops plan) are local in `data/skynet/picks/` and `data/skynet/live/`. Round 9's holdout files, overfitting audit, tools study and mixer are local in `data/skynet/toolkit/` (2017 was used once as a holdout, and so was 2026 (Nov 29, graded against `PREREG-2026.md`): the runner, pooled grades and weekly curves are local in `data/skynet/exam26/` (read its README), and the Study tab opens with the result. 2026 is now training data; the only clean test left is live paper weeks). Every run trades the same account: $100k, margin capped at 2x the account value (`ACCOUNT`); rulesets choose how much of it to use.
- **Research plan: `docs/SKYNET-PLAN.md`** (phases, levers, logging, guardrails); read it first in any Skynet chat. The run ledger and the research journal are local in `data/skynet/` (`ledger.jsonl`, `JOURNAL.md`): read the journal's current state before starting, and add a dated entry before a chat retires.

## Auth & demo
- `src/lib/auth.ts` + `src/proxy.ts`: single-password gate (`APP_PASSWORD`, `AUTH_SECRET`); login/logout are route handlers under `src/app/auth/`. Server actions re-check via `requireWrite()` in `app/actions.ts`.
- `DEMO_MODE=true`: no login, read-only, banner. The demo uses a separate Supabase project filled by `scripts/demo-seed.ts` (made-up data; run with `ENV_FILE=.env.demo`, and it refuses to target the project in .env.local).
- The repo is **public**: never commit account numbers, keys, project refs or real P&L figures (including in PR descriptions).

## Win / loss
- The win rate is a plain count (wins ÷ closed trades) with the W–L shown under it. It judges the quality of the guesses, not dollars: **wheel cycles are the authority on dollars**.
- A trade's score is its net premium (all legs of a roll chain); a positive score is a win, negative a loss. Rolling for a net credit is a win. A buyback at a net loss is a loss.
- If it was assigned, mark it against the stock's close on expiration day (`positions.underlying_close`): CSP minus (strike − close), called-away CC minus (close − strike), per share × 100 × contracts, **net of premium**. Only a move bigger than the premium kept is a loss. A missing close falls back to premium only (`npm run sync -- closes`).

## Conventions
- Premium/price is **per share** (as quoted); cash = price × contracts × 100.
- Dates from forms are stored at 12:00 UTC; reports bucket by US/Eastern date; weeks start Monday.
- Never commit `.env.local`. Never print key values.
- Only use **read** tools on the Robinhood connector. Never place, cancel, or modify orders.

## Commands
- `npm run dev` — app at http://localhost:3000
- `npm run typecheck`, `npm run lint`, `npm run build`
- `npm run sync -- status` / `npm run sync -- import <file.json>`
- `npm run sql -- "<sql>"` for ad-hoc queries

## Data notes
- History was backfilled on 2026-09-27 from Robinhood (Individual from Oct 2025, Joint from Nov 2025). Weekly realized option P&L was checked against `get_realized_pnl`; see the end of docs/SYNC.md.
- The Robinhood data supersedes the Google Sheet history. The sheet was only used to settle Individual expirations before 2025-11-03.
- Share lots exist only for shares that came from assignments. The TSLA shares in Joint predate tracking, so Tesla CC capital comes from stream snapshots.
