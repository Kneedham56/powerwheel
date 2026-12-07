# Fact-checking the weekly prep report

The goal: `/prep` is the most trustworthy market read Kyle has. The raw numbers (bars, quotes, scans) are good. What
goes wrong is the writing: a number quoted slightly off, the same line named two ways, or one section saying
something another section contradicts. This doc lists the options, what was built, and what's left to decide.

## What can go wrong (found in the Dec 7 report)

| Problem | Example |
| --- | --- |
| Same line, two numbers | SPY "panic low" 689.8 (the lowest *close*) in the levels, but "20-day low near 687" (the lowest *low*, 686.75) in the Chop scenario |
| Close, but not the data | Relief rally says "UUP back under 29.3"; the dollar gauge and its 50-day say 29.2 (29.21) |
| Mislabelled move | Copper "down about 13% in a month": the 4-week move is -10.2%; -13% is from its 20-day high |
| A single-stock move told as a group move | "chip stocks down 8 to 12%"; the chip fund (SMH) fell 6% that day |
| A stale rule level | Tech-bottom "SMH holds above 448", but SMH's 20-day low is 393.88. It can't pass for weeks, and the report also had a "chips panic low" of 400 |
| Plain read vs picks | "Favors" lists health care, energy, industrials, staples, utilities, defense; two of the five picks (AMZN, CCL) are discretionary |
| Copies | `narrative.calendar` and `narrative.watch_levels` are copies of `calendar` and `watch_levels` (the page shows each once; the copies stay in the stored data, nothing reads them) |

## Options

| Option | What it catches | Cost | Built? |
| --- | --- | --- | --- |
| 1. Recompute every number in the prose | Wrong or off-by-a-bit numbers, mislabelled moves, levels not in the data | Free, runs in the build | **Yes** |
| 2. One line, one number | The same level named two ways anywhere in the report | Free | **Yes** |
| 3. Section agreement | Gauge colour vs its own lines; plain read vs the rotation map and the picks; broken "floors"; one likely scenario; calendar in the week, monthly expiration | Free | **Yes** |
| 4. Public-page guard | Account words (positions, cost basis, P&L, leverage) in the prose | Free | **Yes** |
| 5. Second source | Robinhood bars vs FRED: VIX close, S&P 500 and Nasdaq 100 daily moves | Free, 3 web fetches | **Yes** |
| 6. Reviewer pass (one helper agent, red-team prompt) | Story that doesn't hang together, weak picks, outside facts (jobs, Fed, earnings) checked by search | One extra agent run in the routine, a few minutes, no new keys | **Yes, in the runbook** |
| 7. A different model as reviewer (GPT or Gemini) | Same as 6, with a second set of blind spots | An API key in the cloud routine, a small script, cents a week | No: Kyle's call |
| 8. ThetaData / Cboe closes as a second source | Same as 5 for every symbol | Theta only runs on Kyle's PC; Cboe and Stooq block scripts | No |

## What runs now

`npm run prep -- build manifest.json` (and the `--dry-run`) runs the check before saving
([`src/lib/prep-check.ts`](../src/lib/prep-check.ts)):

1. **Fact sheet.** For SPY, QQQ, IWM, RSP, SMH, TLT, HYG, KRE, UUP, USO, CPER, VIX and every watch-level symbol: last
   close, prior close, close a week and 4 weeks ago, 20/50/200-day averages, 20-day low and high (intraday and
   close), and the day, week, 4-week and vs-average moves. It's saved with the report (`facts`) and printed by
   `npm run prep -- context` as `levels_to_quote`.
2. **Every number in the prose** (headline, last week, events, base case, scenarios, gauge readings and flips,
   plain read, level notes, the in-a-hurry block) is tied to the symbol its sentence names and matched against
   the fact sheet and the report's own lines, to the decimals written ("near" allows 0.4%).
   - Within 1.5% of a fact but not it: **error**.
   - A % move that isn't the symbol's day, week, 4-week or vs-average move: warning.
   - A level that isn't anywhere in the data: warning.
   - A number with no market symbol (jobs, rates, company news): listed for the reviewer.
3. **One line, one number.** All the report's lines (gauge flip levels, watch levels, the rules' tech-bottom
   levels, scenario signs) are compared per symbol. Two numbers within 1% of each other are the same line said two
   ways: **error** (a 50-day and a 200-day that happen to be close are left alone).
4. **Agreement.** Gauge colour vs its own lines (**error**); a pick in a group the plain read says to avoid
   (**error**); favored groups that are lagging, avoided groups that are leading, pick groups missing from
   "favors", never-sell names missing from the watchlist line, not exactly one likely scenario (warnings); a
   "floor" that's already broken (warning); the rules' SMH 448 when SMH is below it (note for Kyle).
5. **Second source.** The script fetches FRED's VIXCLS, SP500 and NASDAQ100 and compares the last 10 days: VIX
   closes within 0.3%, daily moves within 0.25 points. Off: **error**. No network: noted, not an error.

Errors stop the save. `--force` saves anyway and the page shows them. The result is stored as
`fact_check` and shown at the bottom of `/prep` ("Fact-check: 59 numbers, 0 problems").
`npm run prep -- check [--week YYYY-MM-DD]` re-checks a saved report from its stored facts.

Run on the Dec 7 report, the check finds exactly the problems in the table above and nothing else.

## The reviewer pass (recommended: option 6)

**Recommendation: one reviewer helper agent with a red-team prompt, in the same routine.** It costs one extra agent
run (a few minutes) and needs no new keys or secrets. The deterministic checks already catch the number problems,
so the reviewer's job is the part code can't do: does the report tell one story, are the picks sensible this week,
and are the outside facts (jobs numbers, the Fed, earnings dates) right.

Option 7 (a different model) adds a second set of blind spots, which matters most for judgement calls. It needs an
API key stored in the cloud routine, a small script to call it, and costs cents a week. Worth trying if the reviewer
pass misses things for a month. **Kyle decides.**

How it runs (step 11 of the Sunday routine in [PREP.md](PREP.md)):

1. `npm run prep -- review-pack manifest.json > pack.json` (the story, the in-a-hurry block, gauges, levels, picks,
   calendar, the fact-check's findings and the outside claims).
2. A helper agent that didn't write the report gets `pack.json` and this prompt:

   > You're checking a weekly market report before it's published. You didn't write it; assume it has mistakes.
   > Read pack.json and reply with JSON only: `{"verdict": "one story" | "fixes needed", "summary": "...",
   > "fixed": [], "open": ["field: problem → fix", ...]}`.
   > 1. One story: do the headline, base case, the likely scenario, the gauges, the plain read, the in-a-hurry plan
   >    and the picks point the same way? List every place two parts disagree.
   > 2. Attack each pick: the strongest reason it's a bad put this week (an event before expiry, its group, a level
   >    just under the strike).
   > 3. Check every outside claim in `fact_check.outside_claims` with WebSearch. List any you can't confirm.
   > 4. What would a reader with 30 seconds get wrong from the in-a-hurry block?
   > Be specific: name the field and the fix. Don't rewrite the report.

3. The writer fixes what's right, rebuilds with `--dry-run`, and saves `review.json` (verdict after the fixes, what
   was fixed, what's still open, with reasons) next to the manifest as `"review": "review.json"`. It's stored in
   `fact_check.review` and shown on the page.

## For Kyle to decide

- **A second model** as reviewer (option 7): **decided Dec 7, not now.** Kyle is fine without one while the
  deterministic checks and the reviewer pass hold up.
- **The rules' SMH 448 level.** RULES section 8 says "SMH holds a higher low above its early-November low (448)".
  SMH broke under it (low 393.88 on Nov 25, and traded under 448 again on Dec 4), so the check needs 20 sessions
  with no low under 448: early January at the earliest, even if chips recover now. Reset it to the new low (about
  394) or keep 448 as the line to win back? (A rules change: RULES.md + rules.ts + version.)
- **Earnings and event weeks:** no size cut (decided Dec 7; "half size in earnings weeks" was dropped in rules
  2026.12.07). The in-a-hurry block only shows rule-based sizing.
