# PowerWheel rules

**Version 2026.12.11** · the rules in force. They change often; every change gets a new version and a
line in the changelog at the bottom.

This file is the plain-words half of the ruleset. The other half is [`src/lib/rules.ts`](../src/lib/rules.ts),
which holds the numbers (thresholds, weights) and the math that applies them. Both carry the same version, and
everything that makes a decision reads from them:

- **Sunday prep and the Wednesday check** (`npm run prep`, shown at `/prep`) score and rank the week's puts.
- **The AI-vs-Kyle paper race** trades the same picks with the same sizing.
- Every weekly report and every logged pick records the rules version that produced it, so a rule change can be
  judged by results instead of by feel.

To change a rule: edit both files, bump `RULES_VERSION` in `rules.ts` and the version line above, and add a
changelog line saying what changed and why.

---

## 1. The game

Sell cash-secured puts for weekly premium. Stay mostly in cash; owning shares is a step in the wheel, not the goal.
Margin is for bottoms, not for normal weeks (section 6).

- **Core, about 70% of put collateral:** sector and theme funds that are Leading or Improving on the rotation map,
  or the large leaders inside those groups. Liquid weekly options only.
- **Satellite, about 30%:** large-cap edge names (AI, platforms), market cap of at least $20B. Only on red days and
  only at strikes you'd be fine owning.
- **No new puts on small speculative names.** They can stay on the watchlist to be watched, not sold.
  **Exception: names on Kyle's CORE watchlist in Robinhood**, his high-conviction names. On 2026-12-01 that's TSLA,
  PLTR, SOFI, NBIS, OUST, HOOD, AMD, GOOG and QQQ; of those, only SOFI and OUST are under $20B, so in practice the
  exception covers them (OUST: a swing pattern he trades well, one of his best names in 2026). Every other rule still
  applies: 12% per ticker, the expiration-week close, the 10% backstop. Adding a name to CORE counts as a
  rules change: do it on a calm day, never in the middle of a trade.
- Idle cash sits in a T-bill fund and doubles as put collateral.
- Target about **0.5% of the strike per week**. More than 2% a week means the market knows something: check why
  before selling it.
- **Kyle's goal for 2027: about 0.7% of the strike per week on big, solid names**, up to about 1.5% in
  high-confidence weeks. It's a scorecard, not a rule: it never moves a strike closer than section 5 or exposure past
  section 6. High-confidence pay comes from rich premium (a red day, high IV on a leader), not from more risk. In 2026
  his puts on large names earned about 0.9% a week after buybacks and losses; speculative names paid more per week
  and lost money once their assignments were counted.

## 2. Reading the market

**Rotation map.** Each fund's return relative to SPY over 13 weeks (trend) and 4 weeks (momentum):

| Quadrant | 13-week | 4-week | What to do |
|---|---|---|---|
| Leading | ahead | ahead | Sell puts on pullbacks, full size |
| Improving | behind | ahead | Start small, further-out strikes |
| Weakening | ahead | behind | No new puts; money is leaving |
| Lagging | behind | behind | Wait until it turns Improving |

Trust a quadrant change more when it holds for two or three Sundays.

**Trend stage of a stock or fund** (4- and 13-week return vs SPY, price vs its 50- and 200-day averages):

- **Leader:** ahead on both, above both averages.
- **Leader pulling back:** ahead over 13 weeks, above the 200-day, within 5% of the 50-day.
- **Turning up:** ahead over 4 weeks and back above the 50-day, but not yet a leader.
- **Downtrend:** behind over 13 weeks, and under the 200-day or with the 50-day under the 200-day.
- **Breaking down:** anything else that is losing its trend.

**Never sell puts here:** below the 200-day and on the lower Bollinger band (band position 0.2 or less). In a
backtest of about 15,000 weekly puts (2023 to 2026) it was the only clearly losing zone: premium fell 23% short of
fair, with twice the rate of losses over 10%. Above the 200-day every band zone was about fair, and a pullback toward
the middle band was best.

## 3. What qualifies as a pick

A name is a pick when all of these hold:

1. Trend stage is Leader or Leader pulling back, or Turning up while above the 200-day (small size, far strike).
2. It is not in the never-sell zone.
3. It has weekly options with a real market at the strike: a bid above zero, a bid/ask spread no wider than 20% of
   the mid (or $0.10 for cheap options), and at least 100 contracts open.
4. No earnings before the expiration (earnings on expiration day after the close is fine).
5. Funds of any size, but only while Leading or Improving on the rotation map; stocks only at $20B market cap or
   more (a stock's group quadrant counts in its score instead).

Picks that can be sold rank first, by score. Names with a good trend that can't be sold this week (earnings, no
weeklies, no real market, too small) come next, then everything else.

## 4. Scoring and ranking

Every pick gets a score from 0 to 100. The top 5 are the week's picks, with at most 2 from the same sector so one
theme can't fill the list.

| Part | Points | Best when |
|---|---|---|
| Trend | 30 | Leader pulling back (30), Leader (26), Turning up above the 200-day (15) |
| Rotation | 15 | Its group is Leading (15) or Improving (10); Weakening scores 3, Lagging 0 |
| Location | 25 | Band position 0.2 to 0.6, a pullback toward the middle band (25); 0.6 to 0.8 (18); above 0.8 (10); below 0.2 while above the 200-day (12) |
| Premium | 20 | Weekly premium at or above the 0.5% target (live quote), or a high IV rank when there is no quote |
| Liquidity | 10 | Tight spread and busy options at the strike |

Over 2% a week costs 10 points and gets a "check why" flag.

## 5. Choosing the strike

The old habit was a strike just under the floor (the recent swing low). That farms premium, but it gets you assigned
exactly when support breaks, because everyone's stops sit there too.

- **Start one expected move below the price**: price × implied volatility × √(days ÷ 365), which is about a
  0.16-delta put, the strike the backtest used.
- **Then stay out of the danger zone.** If that strike lands just under the floor (within one average daily range,
  ATR, below it), move it down to *floor minus 1 ATR*. Above the floor is fine: the stock has to break support first.
- Use the listed strike at or just under the target that has a real market (section 3).
- The floor is the lowest low of the last 20 trading days.

## 6. Sizing

- **Assigned exposure** (shares held plus every short put's strike × 100) stays **about 1.0x account value in normal
  markets**: premium, not borrowing. **Up to 1.5x only when the section 8 checklist is mostly true.** Margin is for
  bottoms, and the bottom you're sure of is usually early (October 2026 was about two months early). Hard ceiling 1.5x.
- **Over the ceiling:** no new puts in that account until it's back under. Covered calls on what it already holds are
  fine, and the other account keeps selling puts within its own room.
- At most about 12% of account value per ticker, and 25 to 30% per theme (a fund and the stocks inside it count as
  one theme; mega-cap tech and AI count as one).
- Deploy about 60% of put room on Monday into 3 to 4 top picks; keep about 40% for red days and roll defense.

## 7. Managing the trade

- **Profit velocity:** if you have captured X% of the premium in well under X% of the time, close it, especially with
  earnings or a headline ahead.
- **Buy back at 80%:** once 80% or more of the premium is captured, buy the put back and free the collateral. The
  last 20% isn't worth a week of risk.
- **First close below the floor:** close or roll that put the same day. Don't wait for expiration.
- **Expiration week, below the strike:** a put that closes below its strike in its expiration week gets closed (or
  rolled) that day. Assignment is a choice made before Friday, never a default: only on a name that still
  qualifies (section 3), and only if exposure after the assignment stays within section 6. In 2026, 65 of the 78
  assigned puts had closed below the strike at least once before expiration day.
- **Rolls:** only for a net credit, down and out. There's no cap on how many times a trade rolls (the one-roll limit
  was dropped in 2026.12.11). Every roll still has to pass the same test: a net credit, down and out.
- **Assigned shares:** exit on a close-based stop (a close below the prior day's low after the bounce stalls, or a
  close below the floor), then sell puts lower if the setup is still good. Shares in a Downtrend two Sundays in a row
  get sold on the next green day.
- **Hard backstop: a close 10% under the cost sells the shares**, in any market, bottom or not. If the bottom call
  was right, the shares rarely close 10% under; if they do, the call was early. Replaying every 2026 assignment, this
  one rule would have cut the share losses by about a third, and selling the day after assignment by almost half
  (the latter also gives up the winners, so it's the tool for names that no longer qualify).
- **Legacy holdings:** shares bought before these rules existed (version 2026.11.16) are outside the stop, the 10%
  backstop and the two-Sunday downtrend sale. They're held as a recovery plan, chosen as the names most likely to win back the margin
  over a couple of months, and they join the wheel or get sold once that plan is done. Everything assigned from here
  on follows the rules above: take the small loss.
- **Covered calls:** only on stable names, at or above net cost, above the next resistance and outside the expected
  move. Skip them on volatile names: a stop does the hedging job better.
- **Wash sales:** after selling at a loss, no new shares or assignable puts on the same ticker in any account (Roth
  included) for 31 days. A similar company in the same theme is fine.

## 8. Tech-bottom checklist

Tech is a trend to ride again (closer-to-the-money puts on the leaders) only when most of these are true. Until then,
tech rallies are bounces to sell premium into.

- SMH makes a higher low: its lowest low of the last 20 sessions is above its lowest low of the 40 sessions before.
- SMH closes above its 50-day average two days in a row.
- Junk bonds (HYG) close above their 50-day average two days in a row.
- Long bonds (TLT) close above their 50-day average two days in a row.
- Chips (SMH) move into Improving or Leading on the rotation map.

Every line moves with the chart, so the checklist never goes stale. Two closes, not one, because a single close over
a line is often a head-fake; intraday moves don't count. The report's gauges use the same lines.

## 9. Trusting the machine

The weekly top 5, with the exact put, are logged every Sunday and settled at expiration, next to a plain baseline
(an SPY put one expected move below the price). Judge the picks on win rate, return on collateral and worst loss over
8 to 12 weeks before giving them real size. Review the weights monthly, not weekly.

## 10. The AI's playbook (paper race)

The AI in the [AI-vs-Kyle race](RACE.md) plays this same game: sections 1 to 9 apply, and it reads the Sunday
report's scored candidates every week, so a rule change reaches it on its next run. Where Kyle's personal habits
are a choice rather than a rule, the AI makes its own choice and the race shows which works better. The numbers are
`AI` in `rules.ts`.

- **Every eligible candidate, not only the top 5.** Best score first, until a cap is hit.
- **Exposure:** about 1.1x after Monday, up to 1.3x after Wednesday, hard ceiling 1.5x. The Monday reserve is
  for the Wednesday redeploy.
- **Size:** up to 15% of account value per ticker (one contract may reach 20%), 30% per theme.
- **Strike:** one expected move below the price, the Sunday report's target (section 5). For a name scoring 75 or
  more in a Leading group, 0.8 of an expected move, unless that lands at or under the floor.
- **Premium:** at least 0.5% of the strike for the week, aiming for about 1% on the best setups. Less than that
  doesn't pay for an assignment.
- **Fills:** sell at the mid minus 25% of the spread, buy back at the mid plus 25%. A real market as in section 3.
- **Wednesday:** buy back any put with 50% or more of its premium captured, close any put whose name closed below
  its floor, then redeploy into the week's candidates.
- **Assigned shares:** sold on a close below the floor (section 7's stop), but fresh assignments get a week first: the
  stop starts 7 days after the assignment, so the shares get one week of covered calls. Otherwise a covered call at or
  above both the cost and one expected move over the price, when it pays 0.2% or more. Kyle mostly skips covered calls;
  the AI uses them so the race can show whether they help.
- **Section 7's 2026.12.01 additions are Kyle's** (the expiration-week close, the 10% backstop). The AI
  doesn't roll and keeps the floor stop above, so the race shows whether they help.

---

## Changelog

- **2026.12.11:** dropped "one roll per trade, then close" (section 7), on Kyle's call. Rolls still need a net
  credit, down and out, but a trade may roll as often as that holds. A Skynet replay of 2018–2026 (Kyle's Friday rule:
  roll an in-the-money put that fails Sunday's checks, else close) found no difference beyond noise between allowing
  0, 1, 2, 3 or unlimited rolls; the first roll is where nearly all rolls happen. Nothing in `rules.ts` changed but
  the version.
- **2026.12.07.1:** the tech-bottom checklist (section 8) moves with the chart. The fixed levels from mid-November
  (SMH 448, HYG 77.50, TLT 80.20) went stale: SMH broke 448, so its check couldn't pass until January even on a
  recovery. Now: a higher low on SMH (last 20 sessions vs the 40 before), and SMH, HYG and TLT closing above their
  50-day average two days in a row.
- **2026.12.07:** dropped "half size in earnings weeks" (section 6). Kyle never set it (a chat proposed it), and
  earnings weeks are where an option seller's best premium is. Earnings risk is still handled by section 3 (no
  earnings before the expiration for the Sunday picks) and section 7 (profit velocity).
- **2026.12.01.1:** names on Kyle's CORE watchlist are an exception to "no new puts on small speculative names"
  (section 1), on Kyle's call: his high-conviction names (today that matters for SOFI and OUST). All other limits
  still apply to them, and adding a name to CORE counts as a rules change. The Sunday picks are unchanged (they still
  require $20B or more).
- **2026.12.01:** from Kyle's review of all his 2026 trades. The puts themselves won about 83% of the time, but the
  average loss was about 6 times the average win, and assigned shares lost more than all the premium earned. The
  losses came from speculative small caps (their assigned shares lost more than twice the premium they paid) and from
  a pile of assignments in October 2026, about two months before the bottom. Changes: exposure about 1.0x in normal
  markets, up to 1.5x only when the section 8 checklist is mostly true, and no new puts in an account over the
  ceiling (section 6); close a put that closes below its strike in its expiration week, so assignment is a choice;
  one roll per trade instead of two; a hard 10% backstop on assigned shares (section 7); Kyle's 2027 goal of about
  0.7% a week on big names (section 1). Adopted on Kyle's call; the stop and roll numbers come from replaying his own
  2026 trades, not a backtest. Nothing in `rules.ts` changed but the version.
- **2026.11.22:** from the race's week 3 review. The AI skips puts paying under 0.5% of the strike (was 0.25%):
  MRK and XLU puts at about 0.4% and 0.3% earned too little to cover an assignment. Fresh assignments get a week of covered
  calls before the AI's stop applies (MRK and MET were stopped out the day they were assigned). Kyle buys back at 80%
  captured (section 7), as with NVDA and OUST. Section 7 now says shares bought before the rules are outside the stop
  and the downtrend sale. Section 1 records Kyle's goal of 1% of account value a week. Adopted
  without a backtest, on Kyle's call.

- **2026.11.16.1:** section 10, the AI's playbook for the paper race: every eligible candidate, 1.1x after Monday
  and up to 1.3x after Wednesday, 15% per ticker, 0.8 of an expected move on top-scored names in Leading groups, a
  Wednesday take-profit at 50%, a stop on assigned shares, and covered calls. Kyle let the AI choose where his habits
  are choices rather than rules, so the race can show which works better.
- **2026.11.16:** first version in the repo. Consolidates the Sunday Market Prep rules (rotation map, trend stages,
  the backtest's never-sell zone, picks with weeklies and a real market, no earnings before expiry), the sizing
  framework, profit velocity, close-or-roll on the first close below the floor, the strike rule (one expected move
  below the price, pushed to 1 ATR under the floor when it lands just under it) and the stop-instead-of-covered-call
  change. New: the 0 to 100 score and the top 5 with at most 2 per sector.
