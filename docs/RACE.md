# AI-vs-Kyle race runbook

The paper race behind `/race`. A scheduled Claude routine runs each part in a checkout of the repo, so the AI always
trades the latest [rules](RULES.md) (section 10 is its own playbook) and the latest Sunday report: there is nothing
to update in the routines when a rule changes. Anyone can also run it by hand.

## Ground rules

- **Paper only.** The AI never places, reviews, changes, cancels or exercises an order, and never touches alerts,
  scans or watchlists. Robinhood is read-only: quotes, history, option chains and quotes, the earnings calendar,
  accounts and portfolio values, and the order history the sync reads.
- **Kyle's dollars stay private.** Messages and the `/race` page show his side as percentages only. Never write an
  account number anywhere.
- Work in a scratch folder (e.g. `/tmp/race`), not in the repo. Don't commit anything. If a hook asks you to commit,
  don't: nothing in the repository changed.
- **Keep raw data out of the conversation.** Option chains are long (a single chain can be 100 strikes). Hand the
  quoting to helper agents that save rows to a file and reply with only the path, as in [PREP.md](PREP.md).
- All the trading math is in `src/lib/race.ts` on top of `src/lib/rules.ts`. Don't trade by judgment and don't edit
  the code during a run. If a command prints `REFUSED`, stop and report it.

## Quote rows

Every quote file is compact JSON, one array per symbol (the same shape the prep uses):

```json
{ "XLV": [{ "strike": 178, "expiry": "2026-11-20", "bid": 0.52, "ask": 0.56, "mark": 0.54, "delta": -0.16, "iv": 0.19, "open_interest": 812 }] }
```

Copy `bid_price` as it is (a 0 bid stays 0). Puts and calls go in separate files. A symbol with no contracts that
Friday goes in the manifest's `no_weekly` list.

## Every week trades

A holiday or a failed run must never cost a week: the data can't be had later. `src/lib/market-days.ts` knows the
market's holidays. The entry is on the week's first trading day, options expire on its last one (Thursday when Friday
is a holiday), and that's when the week settles. `npm run race -- today` (and `npm run bots -- today`) says what's due.

## Monday, 7:00am Pacific (30 minutes after the open; Tuesday after a Monday holiday or a missed run)

0. `npm run race -- today`. Go by `entry.do`: **skip** means there's nothing to do (say why in one line and stop: no
   push notification); **run** means carry on; **settle first** means last week was never settled: run section "Friday"
   for these accounts with `entry.date` as the date (in `friday-plan --date` and `friday.json`), then carry on here.
   The routine also fires on Tuesday, as the entry after a Monday holiday and the second try when Monday's run failed.
1. `get_equity_quotes ["SPY"]`. If the last trade isn't from today, the market is closed for a reason the calendar
   doesn't know: stop and report it (Tuesday's run makes the entry).
2. `npm run race -- status` to see the open week, the shares held and the options open.
3. `get_equity_quotes` for every lot; save `spots.json` as `{"SYM": last_trade_price}`.
4. `npm run race -- plan monday --spots spots.json`. It reads this week's Sunday report from the database and lists:
   `puts` (symbol, `min_strike` to `max_strike`), `calls` (covered calls on held shares, strikes at or above
   `min_strike`) and the expiry.
5. Quote them with helper agents (a few symbols each): `get_option_instruments` (chain_symbol, expiration_dates = the
   expiry, type put or call), then `get_option_quotes` for the up to 6 highest put strikes between `min_strike` and
   `max_strike`, or the up to 6 lowest call strikes at or above `min_strike`. Save `puts.json` and `calls.json`.
6. Write `monday.json`: `{"date": "YYYY-MM-DD", "puts": ["puts.json"], "calls": ["calls.json"], "no_weekly": [], "spots": "spots.json"}`.
7. `npm run race -- monday monday.json --dry-run`, then without `--dry-run`.
8. Report (it goes to a phone): each paper sale (symbol, strike, contracts, fill, premium), the exposure, and how
   many picks were skipped and why, in a few words.

## Wednesday, 7:00am Pacific (after the 5am Wednesday prep)

1. `npm run race -- today`: if `trading_day` is false, stop. `npm run race -- status`: if no week is open, stop.
2. `get_equity_quotes` for every open option's name and every lot; save `spots.json`.
3. `npm run race -- plan wednesday --spots spots.json`. It lists the open puts (to re-quote at their own strike), new
   candidates for the freed room, and `bars` (names to fetch daily bars for).
4. `get_equity_historicals` for the `bars` symbols (interval "day", start about 45 days back); note the files. Quote
   the puts as on Monday.
5. Write `wednesday.json`: as Monday plus `"daily": [<history files>]` and `"through": "<yesterday>"` (so the floor
   check uses yesterday's close, not a half-finished bar).
6. `npm run race -- wednesday wednesday.json --dry-run`, then without `--dry-run`. It buys back puts with 50%+ of
   the premium captured or whose name closed below its floor, sells shares that closed below their floor, and
   redeploys up to 1.3x.
7. Report: what was bought back and why, what was sold, the exposure.

## Friday, 1:30pm Pacific (with the bots; Thursday when Friday is a holiday)

The AI settles in the same run as the Skynet bots: follow [BOTS.md](BOTS.md), section "Friday". One routine, one set of
prices, one `friday.json`, one report. The race's own commands there are `npm run race -- friday-plan` and
`npm run race -- friday friday.json`.

There is no weekly written review any more (dropped December 20, 2026). It can still be run by hand: sync Kyle's trades
([SYNC.md](SYNC.md)), then add `--review` to `friday-plan` and `friday` (it grades both sides' finished trades), and
save a narrative with `npm run race -- review review.json`.

## Changing the race

- A rule change goes in `rules.ts` and RULES.md (bump the version); the next run uses it.
- The AI's own playbook is `AI` in `rules.ts` and RULES.md section 10.
- The engine is `src/lib/race.ts`; `scripts/race.ts` is the I/O.
