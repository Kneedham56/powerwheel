-- Skynet paper bots: frozen Skynet rulesets (skynet/rulesets.ts) racing on paper beside the AI-vs-Kyle race.
-- Written by `npm run bots` (see docs/BOTS.md); shown at /race (private). Paper only: nothing here places an order.

-- A race is either the live-rules AI (playbook null, src/lib/race.ts) or a Skynet bot: `playbook` is the ruleset key
-- and `ruleset` the full snapshot it was started with, so later edits to skynet/rulesets.ts never change a running bot.
alter table races add column playbook text;
alter table races add column ruleset  jsonb;
-- a race that stopped trading (kept for its history)
alter table races add column retired_on date;

-- The Sunday ranking the bots trade: every liquid stock's features, ranked by the ruleset's ranking (steady up weeks
-- + 12-month momentum), plus the market regime. One row per trading week. Market data only (no account data).
create table skynet_weeks (
  week_of       date primary key,              -- the Monday of the trading week
  as_of         date not null,                 -- the last close the numbers use
  data          jsonb not null,
  created_at    timestamptz not null default now()
);

alter table skynet_weeks enable row level security;
