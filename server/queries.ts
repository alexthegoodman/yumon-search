// Read-only queries behind the monitor's API.
import type { Db } from "./db.ts";

export async function stats(db: Db) {
  const byStatus = await db.query<{ status: string; n: number }>("select status, count(*)::int as n from urls group by status");
  const [agg] = await db.query(
    `select
       (select count(*)::int from pages) as pages,
       (select count(*)::int from domains) as domains,
       (select count(*)::int from domains where next_fetch_at > now() + interval '30 minutes') as parked_domains,
       (select count(*)::int from links) as links,
       (select count(*)::int from fetches where at > now() - interval '1 minute') as fetches_1m,
       (select count(*)::int from fetches where at > now() - interval '1 hour') as fetches_1h,
       (select round(avg(ms))::int from fetches where at > now() - interval '10 minutes' and ms is not null) as avg_ms_10m,
       (select count(*)::int from blacklist) as blacklist`,
  );
  const outcomes = await db.query<{ outcome: string; n: number }>(
    "select outcome, count(*)::int as n from fetches where at > now() - interval '1 hour' group by outcome",
  );
  const codes = await db.query<{ code: string; n: number }>(
    `select coalesce((http_status / 100)::text || 'xx', 'none') as code, count(*)::int as n
     from fetches where at > now() - interval '1 hour' group by 1 order by 1`,
  );
  return {
    urls: Object.fromEntries(byStatus.map((r) => [r.status, r.n])),
    ...agg,
    outcomes1h: Object.fromEntries(outcomes.map((r) => [r.outcome, r.n])),
    codes1h: Object.fromEntries(codes.map((r) => [r.code, r.n])),
  };
}

/** Requests per bucket, split by outcome. */
export async function timeline(db: Db, minutes: number) {
  const bucket = minutes <= 15 ? 15 : minutes <= 60 ? 60 : minutes <= 360 ? 300 : 900;
  const rows = await db.query<{ t: string; outcome: string; n: number; ms: number | null }>(
    `select date_bin(($2::int * interval '1 second'), at, timestamptz '2000-01-01') as t, outcome,
            count(*)::int as n, round(avg(ms))::int as ms
     from fetches where at > now() - ($1::int * interval '1 minute')
     group by 1, 2 order by 1`,
    [minutes, bucket],
  );
  return { bucketSeconds: bucket, rows: rows.map((r) => ({ ...r, t: new Date(r.t).getTime() })) };
}

export async function domains(db: Db, q: string, sort: string, limit: number) {
  const order: Record<string, string> = {
    fetched: "d.fetched desc",
    queued: "queued desc",
    recent: "d.last_fetch_at desc nulls last",
    errors: "d.errors desc",
    name: "d.domain",
  };
  return db.query(
    `select d.domain, d.fetched, d.errors, d.error_streak, d.crawl_delay_ms, d.paused_reason,
            d.last_fetch_at, d.next_fetch_at,
            (select count(*)::int from urls u where u.domain = d.domain and u.status = 'queued') as queued,
            (select count(*)::int from pages p where p.domain = d.domain) as pages,
            (select count(*)::int from fetches f where f.domain = d.domain and f.at > now() - interval '1 hour') as hour_n,
            (select count(*)::int from fetches f where f.domain = d.domain and f.at > now() - interval '1 day') as day_n
     from domains d
     where ($1 = '' or d.domain like '%' || $1 || '%')
     order by ${order[sort] ?? order.queued}, d.domain
     limit $2`,
    [q, limit],
  );
}

export async function pages(db: Db, q: string, domain: string, limit: number, offset: number) {
  const where = `($1 = '' or p.title ilike '%' || $1 || '%' or p.url ilike '%' || $1 || '%' or p.description ilike '%' || $1 || '%')
                 and ($2 = '' or p.domain = $2)`;
  const rows = await db.query(
    `select p.url_id as id, p.url, p.domain, p.title, p.description, p.og_image, p.favicon, p.tags, p.lang,
            p.word_count, p.links_out, p.http_status, p.noindex, p.fetch_ms, p.fetched_at, u.depth
     from pages p join urls u on u.id = p.url_id
     where ${where}
     order by p.fetched_at desc limit $3 offset $4`,
    [q, domain, limit, offset],
  );
  const [{ n }] = await db.query<{ n: number }>(`select count(*)::int as n from pages p where ${where}`, [q, domain]);
  return { total: n, rows };
}

/**
 * Ranked full-text search over indexable pages (`websearch_to_tsquery`: quotes, `or`, `-word`).
 * A title or URL substring match also counts, so queries with no lexemes ("c++", stop words) still
 * find something. `snippet` marks matches with « ».
 */
export async function search(db: Db, q: string, limit: number, offset: number) {
  const t0 = performance.now();
  q = q.trim().slice(0, 200);
  if (!q) return { q, total: 0, ms: 0, rows: [] };
  const like = "%" + q.replace(/[\\%_]/g, (c) => "\\" + c) + "%";
  const where = `not p.noindex and (p.search @@ tq.q or p.title ilike $2 or p.url ilike $2)`;
  const rows = await db.query(
    `with tq as (select websearch_to_tsquery('english', $1) as q),
     hits as (
       select p.url_id, ts_rank_cd(p.search, tq.q, 32) + case when p.title ilike $2 then 0.5 else 0 end as score
       from pages p, tq where ${where}
       order by score desc, p.fetched_at desc limit $3 offset $4)
     select p.url_id as id, p.url, p.domain, p.title, p.description, p.og_image, p.favicon, p.site_name, p.tags,
            p.lang, p.word_count, p.fetched_at, round(h.score::numeric, 4)::float8 as score,
            ts_headline('english', coalesce(nullif(p.description, ''), '') || ' ' || left(coalesce(p.body, ''), 4000), tq.q,
              'StartSel=«, StopSel=», MaxWords=28, MinWords=12, MaxFragments=2, FragmentDelimiter=" … "') as snippet
     from hits h join pages p on p.url_id = h.url_id, tq
     order by h.score desc, p.fetched_at desc`,
    [q, like, limit, offset],
  );
  const [{ n }] = await db.query<{ n: number }>(
    `with tq as (select websearch_to_tsquery('english', $1) as q) select count(*)::int as n from pages p, tq where ${where}`,
    [q, like],
  );
  return { q, total: n, ms: Math.round(performance.now() - t0), rows };
}

export async function page(db: Db, id: string) {
  const [p] = await db.query(
    `select p.*, u.depth, u.source, u.discovered_from, src.url as discovered_from_url
     from pages p join urls u on u.id = p.url_id left join urls src on src.id = u.discovered_from
     where p.url_id = $1`,
    [id],
  );
  if (!p) return null;
  const links = await db.query("select to_url, anchor, nofollow, external from links where from_id = $1 order by external, to_url limit 500", [id]);
  const inbound = await db.query(
    `select u.url, l.anchor from links l join urls u on u.id = l.from_id where l.to_url = $1 limit 50`,
    [p.url],
  );
  return { ...p, links, inbound };
}

export async function queue(db: Db, status: string, domain: string, limit: number) {
  return db.query(
    `select id, url, domain, depth, status, source, attempts, http_status, last_error, not_before, added_at, fetched_at
     from urls where status = $1 and ($2 = '' or domain = $2)
     order by ${status === "queued" ? "depth, id" : "fetched_at desc nulls last"} limit $3`,
    [status, domain, limit],
  );
}

export async function runs(db: Db) {
  return db.query("select * from runs order by id desc limit 20");
}
