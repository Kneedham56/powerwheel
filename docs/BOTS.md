# Skynet paper bots runbook

Frozen Skynet rulesets (from `skynet/rulesets.ts`) trading on paper every week from live Robinhood data, next to the
AI-vs-Kyle race and against the same real account. The decisions come from `skynet/engine.ts`, the code the backtests
run; `scripts/bots.ts` is the I/O. Each bot is a row in `races` (`playbook` = the ruleset key, `ruleset` = the full
snapshot it started with, so a later edit to rulesets.ts never changes a running bot). Results show on `/race`.

The bots: **Shen** (the 2027 proposal: Skynet's picks 0.6x + weekly calls 1%), **Varus** (0.7x + 2.5%), **Braum** (the
picks as shares only), **Ashe** (the calls only, 3%) and **Seraphine** (Shen + puts sold on the margin in earnings
weeks, Kyle's own plan; from Nov 30, 2026: her first week has no puts, since that Sunday ran without the calendar). Every bot skips ETFs. Each starts with Kyle's own account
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
   plus SPY) and a start time (about 14 months back). Call `get_equity_historicals` (interval "day", that
   start_time) for every batch, with helper agents (several batches each); note each saved file. Then
   `get_index_historicals` for the VIX (instrument id `3b912aa2-88f9-4682-8ae3-e39520bdf4db`, interval "day", start
   about 30 days back): `vix.json`. The symbol list includes the sector funds (the put bots' rotation quadrants).
2. `get_earnings_calendar` with `days: 7` (no filter; if it comes back capped, ask again in pieces): `earnings.json`.
   It's the put bots' list of this week's earnings names.
3. Write `sunday.json`: `{"run_date": "YYYY-MM-DD", "daily": [<history files>], "vix": "vix.json", "earnings": ["earnings.json"]}`.
4. `npm run bots -- rank sunday.json --dry-run`, then without `--dry-run`. It saves the week's features, the ranking
   and the put bots' earnings names with their bars.
5. Report: the top 10 names, how many stocks passed the size test, the VIX, and how many names report earnings.

## Monday, 12:30pm Pacific (3:30pm ET, the last half hour)

The backtests buy at Monday's close; a later fill keeps much less of the edge, so this runs in the last half hour.

1. `get_equity_quotes ["SPY"]`. If the last trade isn't from today (a holiday), stop: the bots skip the week.
2. `npm run bots -- plan`. It lists `spots` (names to price) and `calls` (the top names to quote).
3. `get_equity_quotes` for the `spots` symbols (batches); save `spots.json` as `{"SYM": last_trade_price}`, and
   include SPY.
4. Quote the calls with helper agents (a few symbols each): for each name, `get_option_instruments` (chain_symbol,
   type call, expiration_dates = this week's expiry), then `get_option_quotes` for every strike from `min_strike` to
   `max_strike` (or the 10 nearest 0.3 delta). Also quote next week's at-the-money call (the strike nearest
   `strike_near`, expiry `next_week_atm.expiry`): the bots compare the two IVs to skip earnings weeks. If a name has
   no contracts this Friday, use this week's last expiry. Save every row in one `calls.json`:

   ```json
   { "NVDA": [{ "strike": 190, "expiry": "2026-12-04", "bid": 1.10, "ask": 1.14, "mark": 1.12, "delta": 0.31, "iv": 0.42, "open_interest": 5120 }] }
   ```

5. **Put bots:** if the plan has `puts`, quote them with helper agents too: for each name, every put strike from
   `min_strike` to `max_strike` expiring this week (or the 20 highest), plus the at-the-money put on the expiry nearest
   `iv_30d.expiry_near` (its IV sets the expected move). Save them in one `puts.json`, the same shape as `calls.json`.
   If the plan has `covered_calls` (assigned shares), quote those strikes this week and add them to `calls.json`.
6. `get_earnings_calendar` with `days: 7` (no filter; if it comes back capped, ask by the `calls` symbols). Save it
   as `earnings.json`. Names that report before their calls expire are skipped (the backtests' event-week test).
7. Write `monday.json`: `{"date": "YYYY-MM-DD", "calls": ["calls.json"], "puts": ["puts.json"], "spots": "spots.json", "earnings": ["earnings.json"]}`.
8. `npm run bots -- monday monday.json --dry-run`, then without `--dry-run`.
9. Report (it goes to a phone): each bot's buys (shares: symbol and count; calls: symbol, strike, contracts, price),
   the put bots' sales (symbol, strike, contracts, price), and any skips with the reason, in a few words.

## Wednesday, 12:30pm Pacific (the put bots only)

1. `npm run bots -- wed-plan`. It lists the open puts (re-quote each at its own strike and expiry), new put names
   (the same windows as Monday), open covered calls, the names that need daily bars, and the spots.
2. Quote them with helper agents: `puts.json` (open + new puts), `calls.json` (the covered calls), `spots.json`
   (`get_equity_quotes`, include SPY), and the daily bars (`get_equity_historicals`, interval "day", the start time given).
3. Write `wednesday.json`: `{"date": "YYYY-MM-DD", "puts": ["puts.json"], "calls": ["calls.json"], "spots": "spots.json", "daily": [<history files>]}`.
4. `npm run bots -- wednesday wednesday.json --dry-run`, then without `--dry-run`.
5. Report: what each put bot bought back (and why), stopped out, or sold.

## Friday, 1:30pm Pacific (after the 1:00pm close)

1. `npm run bots -- friday-plan` lists the symbols that need the official close (open options and held shares),
   with about 45 days of bars (the put bots' floor stop reads a month of closes).
2. `get_equity_historicals` for those (interval "day", the start time given); note the files. If today's bar is
   missing for a name, add its last trade price to `spots.json` (it's marked provisional).
3. Kyle's account: `get_portfolio` for the Individual account (`total_value`, `pending_deposits`), as in RACE.md's
   Friday step. Deposits or withdrawals Kyle mentioned this week go in `flows`.
4. Optional: the 13-week T-bill yield in percent (treasury.gov daily rates) as `tbill`: idle cash earns it, as in the
   backtests.
5. Write `friday.json`: `{"date": "YYYY-MM-DD", "daily": [...], "spots": "spots.json", "opp": {"value": <total_value>, "flows": 0, "pending": <pending_deposits>}, "tbill": 4.1}`.
6. `npm run bots -- friday friday.json --dry-run`, then without `--dry-run`. Calls that expire settle at their
   intrinsic value from the close (as in the backtests), puts under the strike are assigned, assigned shares below
   their floor are sold, shares are marked, and the week is scored.
7. Report: each bot's week and total return, and Kyle's, in percentages.

## Setup and changes

- `npm run bots -- init --start <Monday> --opp-from-race ai-vs-kyle --capital-matches-opponent` creates the
  bots (skips ones that exist). A new bot: add it to `BOTS` in `scripts/bots.ts` and run init again with its own
  `--start`. Note: every active bot trades from the next Monday run, whatever `--start` says (the runs don't read it), so start a new bot on the coming Monday.
- **Later (more runs a week):** the engine's Monday, Wednesday and Friday steps are pure functions over the state, so
  an extra check (a daily stop, an intraday take profit) can be a new command beside `wednesday` that calls the same
  engine step with fresh quotes. The state's version check refuses two runs at once.
- `npm run bots -- status` shows every bot's week, return, cash, lots and open calls.
- Retire a bot: set `races.retired_on`; its history stays on `/race`.
- Known differences from the backtests: the live universe is the 2025 list of $100M+/day stocks (refresh it yearly
  with `data/skynet/live/universe.mjs`; the scanner can't list them: it caps answers at 200 rows and ignores filters); weekly options are assumed for every name in it (a name with no contracts this
  Friday is skipped); the event-week test uses the earnings calendar (the backtests used the ratio of this week's IV to next week's on
  Friday, which isn't on the same scale in Robinhood's Monday quotes; the ratio is still printed).
