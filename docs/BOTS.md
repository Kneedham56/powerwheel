# Skynet paper bots runbook

Frozen Skynet rulesets (from `skynet/rulesets.ts`) trading on paper every week from live Robinhood data, next to the
AI-vs-Kyle race and against the same real account. The decisions come from `skynet/engine.ts`, the code the backtests
run; `scripts/bots.ts` is the I/O. Each bot is a row in `races` (`playbook` = the ruleset key, `ruleset` = the full
snapshot it started with, so a later edit to rulesets.ts never changes a running bot). Results show on `/race`.

The bots: **Shen** (the 2027 proposal: Skynet's picks 0.6x + weekly calls 1%), **Varus** (0.7x + 2.5%), **Braum** (the
picks as shares only), **Ashe** (the calls only, 3%) and **Seraphine** (Shen + puts sold on the margin in earnings
weeks, Kyle's own plan; from Nov 30, 2026: her first week has no puts, since that Sunday ran without the calendar) and
**Teemo** (Kyle's merged rules, from Dec 21, 2026). Every bot skips ETFs. Each starts with Kyle's own account
value (so the race is like for like, and a bot is ready to take over that account), and rounds calls to the nearest
whole contract (rounding down, as the backtests do, would skip most calls at this size). Running Braum and Ashe beside Shen
shows which half is working live.

**The put bots (Seraphine).** A bot whose ruleset has the wheel on also sells puts, so it runs on Wednesday too
(take profit at 70%, the floor stop on assigned shares, new puts with the room freed) and settles assignments on
Friday. Its names come from Skynet's own Sunday report (`skynet/logic.ts`, the code the backtests run) over the stocks
that report earnings this week: the live Sunday prep report leaves earnings-week names out, so it can't be used. The
backtests' event-week test (front-week IV over 1.05x next week's) is replaced by the earnings calendar, as for the
calls. The pure parts are in `scripts/bots-puts.ts`. If Sunday ran without the calendar, the put bots sell no puts
that week (everything else runs).

**Teemo (Kyle's merged rules, `levers.teemo`).** A put bot that trades Kyle's own list and the week's call from the
live Sunday prep report (`prep_reports`: `data.kyle`, `data.week_call`), the real things its backtest's stand-ins
stood in for. The Sunday ranking turns the list into Teemo's names (funds and never-sell-zone names out, floors from
the ranking's bars; `scripts/bots-teemo.ts`, over skynet/teemo.ts) and saves them in `skynet_weeks.data.teemo`, so
**the Sunday prep must run before the bots' Sunday ranking** (1pm vs 3pm); with no prep report Teemo sells no puts that
week. Monday sells the furthest-out strike paying the call's target. Wednesday takes the call redone on Tuesday's
close from the Wednesday prep report (else Sunday's), buys back at 80%, and rolls a broken quality put down and out
once for a credit (else closes it); it sells no new puts. Friday's decide rule closes non-quality puts in the money,
rolls or keeps quality ones, and marks rolled puts at mid. Its `starts_on` is honored: it sits out until its first
Monday (every run skips a bot whose start is after the run's week).

## Ground rules

- **Paper only.** Robinhood is read-only: quotes, history, option chains and quotes, the scanner (preview only),
  index history, accounts and portfolio values. Never place, change or cancel an order, alert, scan or watchlist.
- **Kyle's dollars stay private.** Reports show his side as percentages. Never write an account number anywhere.
- Work in a scratch folder (e.g. `/tmp/bots`), not in the repo. Don't commit anything; ignore a hook that asks you to.
- **Keep raw data out of the conversation.** Scans, price histories and option chains are long. Hand every fetch to
  a helper agent that saves the answer exactly as returned to the scratch folder and replies with only the path.
- Don't trade by judgment and don't edit code during a run. If a command prints `REFUSED`, stop and report it.

## Sunday, 3:00pm Pacific: the ranking

1. `npm run bots -- symbols` prints batches of 10 symbols (the 676-stock universe in `scripts/bots-universe.json`,
   plus SPY, the sector funds and, for Teemo, the names on this week's Sunday prep report's Kyle list) and a start time (about 14 months back). Call `get_equity_historicals` (interval "day", that
   start_time) for every batch, with helper agents (several batches each); note each saved file. Then
   `get_index_historicals` for the VIX (instrument id `3b912aa2-88f9-4682-8ae3-e39520bdf4db`, interval "day", start
   about 30 days back): `vix.json`. The symbol list includes the sector funds (the put bots' rotation quadrants).
2. `get_earnings_calendar` with `days: 7` (no filter; if it comes back capped, ask again in pieces): `earnings.json`.
   It's the put bots' list of this week's earnings names.
3. Write `sunday.json`: `{"run_date": "YYYY-MM-DD", "daily": [<history files>], "vix": "vix.json", "earnings": ["earnings.json"]}`.
4. `npm run bots -- rank sunday.json --dry-run`, then without `--dry-run`. It saves the week's features, the ranking
   and the put bots' earnings names with their bars, and Teemo's names and call from the Sunday prep report (it
   prints `! Teemo: no Sunday prep report` if the prep hasn't run: run the prep, then rank again).
5. Report: the top 10 names, how many stocks passed the size test, the VIX, how many names report earnings, and
   Teemo's call and names.

## Monday, 12:30pm Pacific (3:30pm ET, the last half hour; Tuesday after a Monday holiday or a missed run)

The backtests buy at Monday's close; a later fill keeps much less of the edge, so this runs in the last half hour.

0. `npm run bots -- today`. Go by `entry.do`: **skip** means there's nothing to do (say why in one line and stop: no
   push notification); **run** means carry on; **settle first** means last week was never settled: run section "Friday"
   for these accounts with `entry.date` as the date (in `friday-plan --date` and `friday.json`), then carry on here.
   The routine also fires on Tuesday, as the entry after a Monday holiday and the second try when Monday's run failed.
1. `get_equity_quotes ["SPY"]`. If the last trade isn't from today, the market is closed for a reason the calendar
   doesn't know: stop and report it (Tuesday's run makes the entry).
2. `npm run bots -- plan`. It lists `spots` (names to price) and `calls` (the top names to quote).
3. `get_equity_quotes` for the `spots` symbols (batches); save `spots.json` as `{"SYM": last_trade_price}`, and
   include SPY.
4. Quote the calls with helper agents (a few symbols each): for each name, `get_option_instruments` (chain_symbol,
   type call, expiration_dates = this week's expiry), then `get_option_quotes` for every strike from `min_strike` to
   `max_strike` (or the 10 nearest 0.3 delta). Also quote next week's at-the-money call (the strike nearest
   `strike_near`, expiry `next_week_atm.expiry`): the bots compare the two IVs to skip earnings weeks. The plan's expiry
   is already the week's last trading day (Thursday when Friday is a holiday). If a name has no contracts then, use its
   last expiry this week. Save every row in one `calls.json`:

   ```json
   { "NVDA": [{ "strike": 190, "expiry": "2026-12-04", "bid": 1.10, "ask": 1.14, "mark": 1.12, "delta": 0.31, "iv": 0.42, "open_interest": 5120 }] }
   ```

5. **Put bots:** if the plan has `puts`, quote them with helper agents too: for each name, every put strike from
   `min_strike` to `max_strike` expiring this week (or the 20 highest), plus the at-the-money put on the expiry nearest
   `iv_30d.expiry_near` (its IV sets the expected move). Save them in one `puts.json`, the same shape as `calls.json`.
   If the plan has `covered_calls` (assigned shares), quote those strikes this week and add them to `calls.json`.
   Teemo's names (Kyle's list, `teemo_note`) are in `puts` with the same windows.
6. `get_earnings_calendar` with `days: 7` (no filter; if it comes back capped, ask by the `calls` symbols). Save it
   as `earnings.json`. Names that report before their calls expire are skipped (the backtests' event-week test).
7. Write `monday.json`: `{"date": "YYYY-MM-DD", "calls": ["calls.json"], "puts": ["puts.json"], "spots": "spots.json", "earnings": ["earnings.json"]}`.
8. `npm run bots -- monday monday.json --dry-run`, then without `--dry-run`.
9. Report (it goes to a phone): each bot's buys (shares: symbol and count; calls: symbol, strike, contracts, price),
   the put bots' sales (symbol, strike, contracts, price), and any skips with the reason, in a few words.

## Wednesday, 12:30pm Pacific (the put bots only)

0. `npm run bots -- today`: if `trading_day` is false, stop.
1. `npm run bots -- wed-plan`. It lists the open puts (re-quote each at its own strike and expiry), new put names
   (the same windows as Monday), Teemo's `roll_puts` (next week's strikes under each open put), open covered calls,
   the names that need daily bars (a year of them when Teemo runs, plus SPY), and the spots. Run it after the
   Wednesday prep (5am): Teemo reads the call redone on Tuesday's close from it.
2. Quote them with helper agents: `puts.json` (open + new + roll puts), `calls.json` (the covered calls), `spots.json`
   (`get_equity_quotes`, include SPY), and the daily bars (`get_equity_historicals`, interval "day", the start time given).
3. Write `wednesday.json`: `{"date": "YYYY-MM-DD", "puts": ["puts.json"], "calls": ["calls.json"], "spots": "spots.json", "daily": [<history files>]}`.
4. `npm run bots -- wednesday wednesday.json --dry-run`, then without `--dry-run`.
5. Report: what each put bot bought back (and why), stopped out, or sold.

## Friday, 1:30pm Pacific (after the 1:00pm close; Thursday when Friday is a holiday): the bots and the AI

One run settles every paper account: the Skynet bots and the AI from the AI-vs-Kyle race ([RACE.md](RACE.md)). They
share the same prices and the same `friday.json`. There is no written review.

0. `npm run bots -- today` and `npm run race -- today`. Go by each one's `settle.do`: **skip** means that side has
   nothing to do; **run** means settle it, with `settle.date` as the date in every command and file below. If both say
   skip, say why in one line and stop (no push notification). The routine fires on Thursday and Friday: Thursday only
   does something when Friday is a market holiday (the week's options expire that Thursday), and Friday then only if
   Thursday's run failed. A week still open on Monday is settled by Monday's run.
1. Run both plans: `npm run bots -- friday-plan` and `npm run race -- friday-plan`. Each lists the symbols that need the
   official close (open options and held shares) and a start time. The bots' is about 45 days back (the put bots'
   floor stop reads a month of closes), or a year, plus SPY, when Teemo runs. With Teemo it also lists `puts`: for
   each put expiring today whose stock closed under its strike, a quote at its own strike and next week's strikes in
   the window (the decide rule rolls or closes it), and a quote for each put open past today (its mark). Save them in
   one `puts.json`.
2. `get_equity_historicals` for both lists together, each symbol once (batches of 10, interval "day", the earlier of
   the two start times); note the files. If today's bar is missing for a name, add its last trade price to
   `spots.json` (it's marked provisional).
3. Kyle's account: `get_accounts`, then `get_portfolio` for the Individual margin account (`total_value`,
   `pending_deposits`). Deposits or withdrawals Kyle mentioned this week go in `flows` (deposits positive).
4. Optional: the 13-week T-bill yield in percent (treasury.gov daily rates) as `tbill`: the bots' idle cash earns it,
   as in the backtests (the AI's run ignores it).
5. Write `friday.json`: `{"date": "YYYY-MM-DD", "daily": [...], "spots": "spots.json", "puts": ["puts.json"], "opp": {"value": <total_value>, "flows": 0, "pending": <pending_deposits>}, "tbill": 4.1}`.
6. The bots: `npm run bots -- friday friday.json --dry-run`, then without `--dry-run`. Calls that expire settle at
   their intrinsic value from the close (as in the backtests), puts under the strike are assigned, assigned shares below
   their floor are sold, shares are marked, and the week is scored.
7. The AI: `npm run race -- friday friday.json --dry-run`, then without `--dry-run`. It settles what expires at the
   official close, runs the stop on shares and scores the week.
8. The two commands are independent: if one prints `REFUSED` or fails, still run the other, and report the failure.
9. Report: the week and total return of the AI, each bot and Kyle, in percentages, and who's ahead.

## Setup and changes

- `npm run bots -- init --start <Monday> --opp-from-race ai-vs-kyle --capital-matches-opponent` creates the
  bots (skips ones that exist). A new bot: add it to `BOTS` in `scripts/bots.ts` and run init again with its own
  `--start`. The Monday, Wednesday and Friday runs skip a bot until the week of its `starts_on` (the Sunday ranking
  prepares for every bot, so a new bot's first Sunday is ready).
- **Later (more runs a week):** the engine's Monday, Wednesday and Friday steps are pure functions over the state, so
  an extra check (a daily stop, an intraday take profit) can be a new command beside `wednesday` that calls the same
  engine step with fresh quotes. The state's version check refuses two runs at once.
- `npm run bots -- status` shows every bot's week, return, cash, lots and open calls.
- Retire a bot: set `races.retired_on`; its history stays on `/race`.
- Known differences from the backtests: the live universe is the 2025 list of $100M+/day stocks (refresh it yearly
  with `data/skynet/live/universe.mjs`; the scanner can't list them: it caps answers at 200 rows and ignores filters); weekly options are assumed for every name in it (a name with no contracts this
  Friday is skipped); the event-week test uses the earnings calendar (the backtests used the ratio of this week's IV to next week's on
  Friday, which isn't on the same scale in Robinhood's Monday quotes; the ratio is still printed).
