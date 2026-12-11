-- Kyle's picks: the second weekly put list in the Sunday prep (src/lib/kyle-picks.ts, docs/PREP.md).
-- Its own log, so the pick_log readers (the /prep scoreboard, the prep script) never see these rows.
-- Settled at expiration like pick_log. Market data only: nothing here describes an account.

create table kyle_pick_log (
  id              uuid primary key default gen_random_uuid(),
  report_id       uuid not null references prep_reports (id) on delete cascade,
  week_of         date not null,
  kyle_version    text not null,               -- e.g. KYLE-2026.12.11
  rank            int not null,                -- 1-5
  symbol          text not null,
  tier            text not null check (tier in ('top', 'base', 'safe')),
  target          numeric(10, 6) not null,     -- the weekly return the strike had to pay (0.008 = 0.8%)
  strike          numeric(12, 4) not null,
  expiration      date not null,
  premium         numeric(12, 4) not null,     -- per share, the mid when logged
  underlying      numeric(12, 4),              -- price when logged
  delta           numeric(8, 4),
  cushion_em      numeric(8, 2),               -- distance to the strike in expected moves
  close_at_expiry numeric(12, 4),
  outcome         text check (outcome in ('expired', 'assigned')),
  pnl             numeric(12, 2),              -- per contract: premium kept, less (strike - close) when assigned
  roc             numeric(10, 6),              -- pnl / (strike * 100)
  settled_at      timestamptz,
  unique (report_id, symbol)
);

create index kyle_pick_log_open_idx on kyle_pick_log (expiration) where settled_at is null;

alter table kyle_pick_log enable row level security;
