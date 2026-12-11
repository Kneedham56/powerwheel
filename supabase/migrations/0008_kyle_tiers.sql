-- Kyle's picks, KYLE-2026.12.11.2: the list grows to 30 ranked names and logs all of them (rank 1-30), with two
-- more tiers: stretch (0.8% at delta 0.20-0.25) and boring (0.6% on a low-IV big name at delta up to 0.30).

alter table kyle_pick_log drop constraint kyle_pick_log_tier_check;
alter table kyle_pick_log add constraint kyle_pick_log_tier_check check (tier in ('top', 'base', 'stretch', 'safe', 'boring'));

comment on column kyle_pick_log.rank is '1-5 the top picks, 6-30 the rest of the ranked list';
