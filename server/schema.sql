-- Yumon Search crawler schema. Idempotent: runs on every server start.

-- Politeness is tracked per registrable domain (eTLD+1, so a.github.io and b.github.io are
-- separate sites but blog.example.com and example.com share one budget).
create table if not exists domains (
  domain text primary key,
  added_at timestamptz not null default now(),
  last_fetch_at timestamptz,
  next_fetch_at timestamptz not null default now(),
  fetched integer not null default 0,
  errors integer not null default 0,
  error_streak integer not null default 0,
  crawl_delay_ms integer,
  paused_reason text
);

create table if not exists urls (
  id bigserial primary key,
  url text not null unique,
  domain text not null,
  host text not null,
  depth integer not null default 0,
  -- queued | fetching | done | error | skipped | blocked
  status text not null default 'queued',
  source text not null default 'link',
  discovered_from bigint,
  attempts integer not null default 0,
  not_before timestamptz,
  http_status integer,
  last_error text,
  added_at timestamptz not null default now(),
  fetched_at timestamptz
);
create index if not exists urls_frontier on urls (domain, status, depth, id);
create index if not exists urls_status on urls (status);

create table if not exists pages (
  url_id bigint primary key references urls (id) on delete cascade,
  url text not null,
  final_url text not null,
  canonical text,
  domain text not null,
  http_status integer,
  content_type text,
  lang text,
  title text,
  description text,
  body text,
  word_count integer,
  og_image text,
  og_title text,
  og_type text,
  site_name text,
  favicon text,
  tags jsonb not null default '[]',
  author text,
  published_at text,
  modified_at text,
  headings jsonb not null default '[]',
  feeds jsonb not null default '[]',
  jsonld_types jsonb not null default '[]',
  meta jsonb not null default '{}',
  noindex boolean not null default false,
  content_hash text,
  links_out integer not null default 0,
  bytes integer,
  fetch_ms integer,
  fetched_at timestamptz not null default now()
);
create index if not exists pages_domain on pages (domain);
create index if not exists pages_fetched on pages (fetched_at desc);
-- Full-text search for /api/search: title A, url/description/tags/OG B, headings C, body D.
alter table pages add column if not exists search tsvector generated always as (
  setweight(to_tsvector('english', coalesce(title, '')), 'A') ||
  setweight(to_tsvector('english', url || ' ' || coalesce(description, '') || ' ' || coalesce(og_title, '') || ' ' || coalesce(site_name, '') || ' ' || tags::text), 'B') ||
  setweight(to_tsvector('english', headings::text), 'C') ||
  setweight(to_tsvector('english', coalesce(body, '')), 'D')
) stored;
create index if not exists pages_search on pages using gin (search);

create table if not exists links (
  from_id bigint not null references urls (id) on delete cascade,
  to_url text not null,
  anchor text,
  nofollow boolean not null default false,
  external boolean not null default false,
  primary key (from_id, to_url)
);
create index if not exists links_to on links (to_url);

-- Every request we make, robots.txt included. The rate limits count rows here.
create table if not exists fetches (
  id bigserial primary key,
  run_id bigint,
  url_id bigint,
  url text not null,
  domain text not null,
  at timestamptz not null default now(),
  http_status integer,
  -- ok | redirect | not_html | error | http_error | robots
  outcome text not null,
  ms integer,
  bytes integer,
  error text
);
create index if not exists fetches_domain_at on fetches (domain, at);
create index if not exists fetches_at on fetches (at);

create table if not exists robots (
  origin text primary key,
  status integer,
  body text,
  fetched_at timestamptz not null default now()
);

create table if not exists blacklist (
  id serial primary key,
  pattern text not null unique,
  reason text,
  hits integer not null default 0,
  added_at timestamptz not null default now()
);

create table if not exists runs (
  id bigserial primary key,
  started_at timestamptz not null default now(),
  ended_at timestamptz,
  status text not null default 'running',
  fetched integer not null default 0,
  errors integer not null default 0
);

create table if not exists settings (
  key text primary key,
  value jsonb not null
);
