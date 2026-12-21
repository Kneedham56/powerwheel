# Weekly prep runbook

The Sunday report and the Wednesday check behind `/prep`. A scheduled Claude routine runs this in a checkout of the
repo; anyone can also run it by hand. The numbers come from [`src/lib/rules.ts`](../src/lib/rules.ts) (see
[RULES.md](RULES.md)); the only hand-written part is the narrative.

## Ground rules

- **Robinhood is read-only.** Use only read tools (quotes, history, option chains and quotes, the market scanner,
  the earnings calendar, watchlists). Never place, change or cancel orders, alerts, scans or watchlists.
- **The report is public.** It must not mention any account: no holdings, positions, sizes, leverage, cost basis
  or P&L. Watchlist observations are fine ("most of the watchlist is lagging").
- Work in a scratch folder (e.g. `/tmp/prep`), not in the repo. Don't commit anything.
- **Keep raw data out of the conversation.** Scans, the VIX history, the earnings calendar and option chains often
  come back inline and are long (a single option chain can be 100 strikes). Hand each of those fetches to a helper
  agent that saves the answer exactly as returned (plain JSON) to the scratch folder and replies with only the file
  path. Answers that are saved to files automatically can be passed to the script directly.
- Plain words in every narrative field: short sentences, sentence case, no em dashes, sector names rather than
  tickers where possible. Facts only from the data and from sources you looked up this run.

## Sunday

1. **Watchlist.** `get_watchlists`, then `get_watchlist_items` for each custom list except "Options Watchlist".
   Write `wl.json`: `[{"symbol": "PLTR", "list": "CORE", "target": null}, ...]` (targets: buy prices noted in
   memory, if any; otherwise null). Never record whether a name is held.
2. **Scans.** `npm run prep -- scans --watchlist wl.json` prints two `preview_scan` argument sets. Run both and save
   the answers as `meta.json` (watchlist and funds) and `universe.json` (large-cap leaders on sale).
3. **Daily bars.** `npm run prep -- symbols --watchlist wl.json --scan universe.json` prints batches of 10 symbols
   and a start time. Call `get_equity_historicals` (interval "day", that start_time) for each batch; note each saved
   file. Then `get_index_historicals` for the VIX (instrument id `3b912aa2-88f9-4682-8ae3-e39520bdf4db`, interval
   "day", start about 130 days back) and save it as `vix.json`.
   **Market caps:** `npm run prep -- fundamentals --watchlist wl.json --scan universe.json` prints batches of up to 100
   stocks. Call `get_equity_fundamentals` for each batch and save the answers (`fund1.json`, ...). The scanner's market
   cap column can come back blank (it did for nearly every stock on 2026-12-13); without these the $20B line drops every
   scan name and the picks shrink to CORE names. The build stops with an error when more than a quarter of the stocks
   have no market cap.
4. **Earnings.** `get_earnings_calendar` with `days: 12`, `filter: "high_market_cap"` (no start date). Save it.
5. **Manifest.** Write `manifest.json` next to the files:

   ```json
   {
     "run_date": "YYYY-MM-DD",
     "watchlist": "wl.json",
     "daily": ["<history file 1>", "..."],
     "vix": "vix.json",
     "meta_scan": ["meta.json"],
     "universe_scan": "universe.json",
     "fundamentals": ["fund1.json"],
     "earnings": ["<earnings file>"],
     "options": ["quotes.json"],
     "kyle_options": ["kyle_quotes.json"],
     "narrative": "narrative.json",
     "review": "review.json"
   }
   ```

   `run_date` is today. Add `"through": "YYYY-MM-DD"` (the last close) when running on a trading day, so a
   half-finished bar isn't used. You can list `quotes.json`, `kyle_quotes.json`, `narrative.json` and `review.json` now: files that don't
   exist yet are ignored until they do.
6. **Option quotes.** `npm run prep -- quote-plan manifest.json` lists up to 16 symbols (SPY last, for the baseline)
   with the expiry and a strike window (`min_strike` to `target_strike`). Always use helper agents for this (a few
   symbols each): for each symbol, call `get_option_instruments` (chain_symbol, expiration_dates = that expiry,
   type put), then `get_option_quotes` for the up to 8 highest strikes at or below `target_strike` (and not below
   `min_strike`), and return compact rows. Copy `bid_price` as it is (a 0 bid stays 0; the script treats that as no market). The expiry is already Thursday when
   Friday is a market holiday; never change a row's expiry to match the plan. If a symbol has no contracts at that expiry, use its nearest expiration within 9 days, or skip it. Save every symbol's rows in one
   `quotes.json`:

   ```json
   { "XLV": [{ "strike": 178, "expiry": "2026-11-20", "bid": 0.52, "ask": 0.56, "mark": 0.54, "delta": -0.16, "iv": 0.19, "open_interest": 812 }] }
   ```

   **Kyle's picks.** The same output has a `kyle.symbols` list (up to 45 names: CORE first, then up to 6 earnings
   names, up to 8 boring names, then the rest) with its own
   `min_strike` to `max_strike` window, usually further out than the top picks'. Quote them the same way, at the same
   expiry: every listed put in the window, at most 12 per symbol spread evenly (keep the highest and the lowest).
   Save them in a separate `kyle_quotes.json` (same shape), listed under `kyle_options`. Keep the two files apart:
   the top picks only ever read `quotes.json`, so Kyle's quotes can't change them. If time is short, skip this
   step: the report still builds, and Kyle's list uses whatever `quotes.json` has.

7. **Context.** `npm run prep -- context manifest.json` prints the facts the narrative must match: index moves,
   this week's quadrant changes, the watchlist's stages, the picks and last week's logged results.
   `watchlist_never_sell` lists watchlist names below the 200-day on the lower band: mention them in
   `plain_read.watchlist` as names to leave alone. A stage of "Unknown" means too little price history (a recent
   listing); treat it as not a pick. `levels_to_quote` has every market number you may quote (closes, averages,
   20-day lows and highs, moves); `lines_already_in_report` and `rules_lines` are lines the report already draws;
   `pick_groups` are the groups the picks come from; `reporting_before_friday` are watchlist names with earnings
   before expiry. `week_call` is **the week's call** (see "The week's call" below): computed from the last close,
   never written by you. The story explains it and never argues with it.
8. **Research.** WebSearch (standard mode) for: what moved markets last week and why; the US economic calendar for
   this week (CPI, PPI, jobs, retail sales, PCE, GDP, jobless claims, FOMC decisions and minutes, Fed speakers),
   confirming Fed dates on federalreserve.gov; market holidays and half days; big IPOs and index events. Earnings
   that matter: the watchlist's names, the mega caps and the big banks (from the calendar file).
8b. **Second opinion.** `npm run prep -- outside` prints the newest outside read from the last 8 days (an analyst's
    video, condensed on Kyle's PC by the desktop app's scheduled task "fxevolution-weekly-read", Sundays about
    10am Pacific), or `null` (his PC was off, or no new video). If there is one, add `outside` to the narrative (below). If `null`,
    leave it out and say so in the final message.
9. **Narrative.** Write `narrative.json`:

   ```json
   {
     "headline": "One sentence: the week in a line.",
     "last_week": {
       "summary": "2 to 4 sentences: what happened and why, with the index and sector moves from the context.",
       "events": [{ "title": "October CPI", "result": "Hotter than expected at 0.4%; yields rose." }]
     },
     "this_week": {
       "base_case": "2 to 3 sentences: what most likely happens, and why.",
       "scenarios": [
         { "name": "Relief rally", "likelihood": "likely", "what": "...", "signals": "QQQ back above its 50-day" },
         { "name": "Chop", "likelihood": "possible", "what": "...", "signals": "..." },
         { "name": "Second leg down", "likelihood": "less likely", "what": "...", "signals": "..." }
       ]
     },
     "calendar": [
       { "date": "YYYY-MM-DD", "time": "8:30 AM", "title": "Retail sales", "kind": "macro", "importance": "high", "note": "Why it matters, one sentence.", "watchlist": false }
     ],
     "gauges": [
       { "id": "vix", "status": "yellow", "reading": "One or two sentences on what it did.", "flip": "One sentence naming the levels.", "good_level": null, "bad_level": 20 }
     ],
     "plain_read": {
       "favors": "Data favors ...",
       "avoid": "Data says avoid ...",
       "watchlist": "What this means for the watchlist names, e.g. most of them are lagging."
     },
     "watch_levels": [
       { "label": "Junk bonds floor", "symbol": "HYG", "level": 76.8, "good_when": "above", "why": "A close below says credit is cracking." }
     ],
     "brief": {
       "plan": ["Sell puts on pullbacks in energy, staples and health care: AMZN, CVX and KO lead the picks.", "Wait for the Fed decision Wednesday before adding new puts."],
       "avoid": ["Chips and AI names until SMH is back above its 50-day.", "Regional banks and anything reporting before Friday."],
       "danger": ["Junk bonds floor", "S&P 500 low", "Regional banks floor", "Fear gauge"],
       "new": "Energy and industrials moved into the lead while regional banks fell to lagging."
     },
     "outside": {
       "source": "FX Evolution",
       "title": "(from the outside read)",
       "url": "(from the outside read)",
       "date": "YYYY-MM-DD",
       "reads": ["3 to 6 short lines: what they see, in plain words."],
       "agrees": "One or two sentences: where it matches this report's own data.",
       "differs": "One or two sentences: where it doesn't, or what only they can see (dark pools, credit default swaps, options walls)."
     }
   }
   ```

   **One story of the week.** The headline and `base_case` say the week's call in plain words (e.g. "Slightly red:
   aim lower and further out") and why, from `week_call.why`. `brief.plan`'s first bullet is the target ("Aim for
   0.65% a week on new puts"). When there's an outside read, blend it in: the base case may say where the analyst
   agrees or what only they see, in words. Keep **their numbers inside `outside` only** (the fact-check holds every
   other field to our bars); in `outside` their numbers are fine and are labelled as theirs on the page.

   - `kind`: macro, fed, earnings, opex, market, holiday, ipo or other. `importance`: high, medium or low.
     `watchlist: true` when it touches a watchlist name. Times are Eastern. Cover Monday to Friday; add next Monday
     if something big lands then. Include monthly options expiration (third Friday) when it's this week.
   - `gauges`: all nine ids, `vix`, `tlt`, `hyg`, `kre`, `iwm_spy`, `rsp_spy`, `uup`, `uso`, `cper`. Status is
     green, yellow or red as of the last close. `good_level` and `bad_level` are prices that would flip the read
     (VIX: bad_level only; the two ratio gauges: both null).
   - `watch_levels`: the specific market levels worth watching this week (the report already adds the 50- and
     200-day averages of SPY, QQQ, IWM and SMH, and the SMH low a higher low has to hold). Market symbols only.
   - Scenarios: say "likely", "possible" or "less likely"; never promise an outcome. Exactly one is "likely", and
     it's the base case.
   - `brief` is the "In a hurry" block at the top of `/prep`, for a reader with 30 seconds. `plan`: 2 or 3 short
     bullets on what to do (the groups and the top picks, and any waiting for an event). `avoid`: 2 or 3 short
     bullets. `danger`: the labels of 3 or 4 `watch_levels` that would change the plan (add a VIX level with
     symbol "VIX" if the fear gauge is one of them). `new`: one sentence, the one thing that's new this week. The
     page adds the rotation groups, the picks with their puts, the rules' sizing notes and the key dates from the
     data, so don't repeat those as lists.

   **One story.** Every part points the same way, and the fact-check enforces it:
   - **One line, one number.** Quote market numbers from `levels_to_quote`, to their decimals or with "near". The
     20-day low is the lowest *low*; say "lowest close" when you mean the close, and pick one per line. Two numbers
     within 1% for the same symbol anywhere in the report are an error.
   - **The checklist's lines are the gauges' lines.** The tech-bottom checklist (rules section 8) watches the HYG
     and TLT 50-day averages: when a gauge's "better" line is near one of them, use the 50-day itself
     (`rules_lines` in the context).
   - **Scenario signs use the report's lines**: the gauges' flip levels and `watch_levels`. If a sign needs a new
     line, add it to `watch_levels` too.
   - **A floor that already broke is a line to win back**: say so in the label ("SMH 50-day, win back").
   - **Moves:** use the context's week and 4-week numbers ("in a month" means the 4-week number). A move of single
     stocks isn't the fund's move: say "some chip stocks fell 8 to 12%", not "chips fell".
   - **Plain read vs picks:** `favors` names every group in `pick_groups`; `avoid` never names a group a pick is
     in, and names only lagging or weakening groups (or event risk).
10. **Build and fact-check.** `npm run prep -- build manifest.json --dry-run`. It fact-checks the report first
    ([PREP-FACTCHECK.md](PREP-FACTCHECK.md)): every number in the prose against the data, one number per line,
    the sections against each other, and VIX, S&P 500 and Nasdaq 100 against FRED. Fix every error in
    `narrative.json` (never in the data) and read every warning: fix it, or leave it if it's right (say why in
    `review.json`). Run the dry run again until it shows no errors.
11. **Review.** `npm run prep -- review-pack manifest.json > pack.json`, then hand `pack.json` to a helper agent
    that didn't write the report, with the reviewer prompt in [PREP-FACTCHECK.md](PREP-FACTCHECK.md). Fix what it
    gets right, rebuild with `--dry-run`, and write `review.json`:
    `{"verdict": "one story", "summary": "One or two sentences.", "fixed": ["..."], "open": ["what you left and why"]}`.
12. **Save.** `npm run prep -- build manifest.json` (no `--dry-run`). It settles last week's logged picks (both
    lists), saves the report with its fact-check and logs this week's picks (`pick_log`) and Kyle's picks
    (`kyle_pick_log`). It refuses to save with fact-check errors; `--force`
    saves anyway and shows them on the page, so use it only for a check you're sure is wrong, and say so in the
    final message.
13. **Report.** Finish with a short message (it goes to a phone): the headline, the week's call and its target, whether
    a second opinion was added, the top picks with strike and premium,
    Kyle's picks (strike, % out, pay a week, tier),
    the 2 or 3 biggest calendar items, the fact-check line (numbers checked, errors, warnings, reviewer verdict) and
    anything that failed.

## Kyle's picks

A second list beside the top picks, never instead of them, for how Kyle actually wins: names that move, sold far out
for real premium. The top picks, their scoring, `pick_log`, the AI-vs-Kyle race and the Skynet bots don't read it.
Code: [`src/lib/kyle-picks.ts`](../src/lib/kyle-picks.ts) (pure, its own version tag `KYLE-…`, not `RULES_VERSION`);
it doesn't touch `docs/RULES.md` or `src/lib/rules.ts`, only borrows their indicator math.

- **Pay targets** (premium ÷ strike, per weekly put): **0.8%** by default, **1%+** on a top-tier setup, **0.6%** for a
  safe week or a boring name.
- **The strike:** for each name, the furthest-out put that still pays the target, with a real market (live rules'
  test), at **delta 0.20 or less** (0.25 for the 1% strike on a top-tier setup), never within 1 ATR under the 20-day
  low (the floor danger zone). Shown with its % out of the money, delta, and cushion in expected moves (one week, from
  the 30-day IV) and ATRs.
- **Tiers**, best first: **Top** (1% on a top-tier setup, delta ≤ 0.25), **0.8%** (delta ≤ 0.20), **Stretch** (0.8%
  only at delta 0.20 to 0.25: names like AMZN in a quiet week), **Safe** (0.6% at delta ≤ 0.20) and **Boring** (a
  quality name with 30-day IV at most 30% that pays 0.6% at delta ≤ 0.30: the safe, dull choice).
- **Ranking:** by tier, then by the cushion, in expected moves, of the 0.8% strike. The further out a name can be sold
  and still pay, the better. The top 5 come only from the Top and 0.8% tiers, at most 2 per sector; the rest are ranked
  6 to 30 below them in sections (More at 0.8%, Stretch, Safe weeks, Boring). Past 30 a name is dropped as "past".
- **Drops off by itself:** a name that can only pay near the money (low-IV defensives such as KO or JNJ when 0.6%
  needs delta above 0.30). Every dropped name and why sits in a collapsed "Not on the list" section under the table.
- **Names:** CORE watchlist names (any size) and $20B+ stocks from the watchlist and the scan; no sector funds, no
  small speculative names off CORE. "Quality" = CORE or $100B+.
- **Top-tier setup:** a quality name 25%+ off its 20-day high, or chips (SMH) under their 50-day.
- **Earnings before Friday are allowed** (Kyle's spinoff rules prefer them on quality names) and flagged.
- **Grading:** every ranked name (1 to 30) goes to `kyle_pick_log` (migrations 0007 and 0008: `rank` and the five
  tiers) and settles at expiry like `pick_log`. The page shows the running count for the top 5 and for the whole list. Wednesday's check shows how each is doing against Tuesday's close.
- **Caveat (keep it in view):** in Skynet's 2018 to 2025 backtests a fixed 1%-a-week target lost to Azir's
  distance-based strike on all 11 stock lists (`data/kyle-style/SKYNET-TEST.md`, round 2): higher-paying names carry
  more risk, not more edge. That's why the list ranks by cushion, caps delta and filters names instead of chasing
  premium. Judge it over 8 to 12 weeks against the top picks.

## The week's call

How hard to push Kyle's pay targets this week, read from the last close ([`src/lib/week-call.ts`](../src/lib/week-call.ts),
its own version tag `WEEK-…`, not `RULES_VERSION`). Not a forecast: Skynet never found a timing rule that beat a
random one, so it sets how far out to sell, not whether the week will be up. Kyle's picks' delta caps hold at every
level. Worst match wins:

| Call | When (last close) | Target a week |
| --- | --- | --- |
| Mega red | VIX 30+, or SPY under its 200-day with VIX 25+ | sit out, or 0.2% far out on quality |
| Slightly red | SPY under its 200-day, or VIX 25+, or SPY under its 50-day with VIX 20+ or HYG under its 50-day | 0.6 to 0.7% |
| Neutral | anything else | 0.8% |
| Slightly green | SPY over its 50- and 200-day, VIX under 18, HYG not under its 50-day | 1% |
| Mega green | slightly green, plus VIX under 14, HYG over its 50-day and SPY within 1% of its 20-day high | 1.5% on quality names only, 1% on the rest |

Wednesday redoes it on Tuesday's close: same call = on track; worse = get safer (lower target, close or roll any put
that closes under its strike); better = room to add at the new target. Graded weekly next to Kyle's picks.

## Wednesday

Run Wednesday morning before the open (the routine fires at 5am Pacific), so it's ready before the bell. Prices
are through Tuesday's close.

1. `npm run prep -- wed-symbols` prints the batches (indices, HYG, every rotation fund, the watch-level symbols, Sunday's
   picks, Kyle's picks and the watchlist). Fetch daily bars for each batch as on Sunday, plus the VIX as on Sunday
   (save it as `vix.json`; the week's call needs it).
2. Write `wed.json`: `{"run_date": "YYYY-MM-DD", "through": "YYYY-MM-DD", "daily": [...files], "vix": "vix.json", "narrative": "wed-narrative.json"}`.
   `run_date` is today (Wednesday); `through` is the last close (Tuesday, or earlier after a holiday), so a premarket
   bar for today isn't used.
3. `npm run prep -- wed-context wed.json` prints how the indices, the watched levels, Sunday's picks and the rotation
   map moved since Sunday, the biggest watchlist moves and what's left on the calendar.
4. WebSearch what happened Monday and Tuesday (data releases, earnings, Fed talk), overnight and premarket news
   (futures, earnings before the bell), and what's still ahead, starting with today.
5. Write `wed-narrative.json`:

   ```json
   {
     "headline": "One sentence: how the week is going.",
     "so_far": "2 to 3 sentences: what happened since Sunday (including overnight), and which levels held or broke.",
     "whats_left": "1 to 2 sentences: the events still ahead and why they matter.",
     "outlook": "1 to 2 sentences: is Sunday's call on track (the context's week_call line: on track, get safer, or room to add), and what would change it into Friday.",
     "calendar_additions": []
   }
   ```

6. `npm run prep -- wednesday wed.json --dry-run`, then without `--dry-run`.
7. Finish with a short message: the headline, the week's call check (on track, get safer, room to add), any level
   that broke or was reclaimed, and anything that failed.
