-- Outside reads: an outside analyst's latest video, condensed into short notes on Kyle's PC (YouTube's transcript)
-- and read by the Sunday prep as a second opinion (`npm run prep -- outside`). Market commentary only.

create table outside_reads (
  id bigint generated always as identity primary key,
  source text not null,
  title text not null,
  url text not null unique,
  published date not null,
  notes jsonb not null,
  created_at timestamptz not null default now()
);

create index outside_reads_published on outside_reads (published desc);

alter table outside_reads enable row level security;
