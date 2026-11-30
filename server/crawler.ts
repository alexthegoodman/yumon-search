// The crawl loop. One process, a DB-backed frontier, and these politeness rules:
//  - at most one request in flight per registrable domain
//  - at least `domainDelayMs` (or robots Crawl-delay, whichever is longer) between requests
//  - rolling caps per domain: per hour, per day, and pages ever
//  - domains take turns: the least recently fetched eligible domain goes next
//  - 429/503 back the whole domain off (Retry-After honoured); repeated errors pause it an hour
//  - redirects are enqueued, not followed inline, so the target pays its own domain's budget
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Db } from "./db.ts";
import type { Bus } from "./events.ts";
import { Blacklist } from "./blacklist.ts";
import { extract, type ExtractedLink } from "./extract.ts";
import { errorText, httpGet, isHtml } from "./fetcher.ts";
import { RobotsCache, allowed, crawlDelayMs } from "./robots.ts";
import { DEFAULT_SETTINGS, loadSettings, mergeSettings, saveSettings, type Settings } from "./settings.ts";
import { domainOf, hostOf, normalizeUrl, skipReason } from "./urls.ts";

export type CrawlState = "idle" | "running" | "paused" | "stopping";

interface UrlRow {
  id: string;
  url: string;
  domain: string;
  depth: number;
  attempts: number;
}

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const SEED_FILE = process.env.SEED_FILE ?? path.join(HERE, "..", "docs", "product-urls.json");

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export class Crawler {
  state: CrawlState = "idle";
  settings: Settings = DEFAULT_SETTINGS;
  runId: number | null = null;
  runFetches = 0;
  runErrors = 0;
  inFlight = new Map<string, { url: string; since: number }>(); // domain -> request
  readonly blacklist: Blacklist;
  private robots: RobotsCache;
  private loop: Promise<void> | null = null;
  private db: Db;
  private bus: Bus;

  constructor(db: Db, bus: Bus) {
    this.db = db;
    this.bus = bus;
    this.blacklist = new Blacklist(db);
    this.robots = new RobotsCache(db);
  }

  async init() {
    this.settings = await loadSettings(this.db);
    await this.blacklist.load(true);
    // A previous process may have died mid-request.
    await this.db.query("update urls set status = 'queued' where status = 'fetching'");
    await this.db.query("update runs set status = 'interrupted', ended_at = now() where status in ('running', 'paused')");
  }

  async updateSettings(patch: Record<string, unknown>) {
    this.settings = mergeSettings(this.settings, patch);
    await saveSettings(this.db, this.settings);
    this.bus.log("info", "settings updated");
    this.emitState();
    return this.settings;
  }

  // ---- control ------------------------------------------------------------------------------

  async start() {
    if (this.state === "running") return;
    if (this.state === "paused") return this.resume();
    if (this.state === "stopping") throw new Error("still stopping, try again in a moment");
    const seeded = await this.seedFromFile();
    const [run] = await this.db.query<{ id: string }>("insert into runs default values returning id");
    this.runId = Number(run.id);
    this.runFetches = 0;
    this.runErrors = 0;
    this.state = "running";
    this.bus.log("info", `run #${this.runId} started (${seeded} new seed URLs)`);
    this.emitState();
    this.loop = this.run();
  }

  pause() {
    if (this.state !== "running") return;
    this.state = "paused";
    this.bus.log("info", `paused (${this.inFlight.size} requests finishing)`);
    this.db.query("update runs set status = 'paused' where id = $1", [this.runId]).catch(() => {});
    this.emitState();
  }

  resume() {
    if (this.state !== "paused") return;
    this.state = "running";
    this.bus.log("info", "resumed");
    this.db.query("update runs set status = 'running' where id = $1", [this.runId]).catch(() => {});
    this.emitState();
  }

  async stop(status = "stopped") {
    if (this.state === "idle" || this.state === "stopping") return;
    this.state = "stopping";
    this.emitState();
    this.bus.log("info", `stopping (${this.inFlight.size} requests finishing)`);
    await this.loop;
    while (this.inFlight.size) await sleep(100);
    await this.flushRun(status);
    this.bus.log("info", `run #${this.runId} ${status}: ${this.runFetches} requests, ${this.runErrors} errors`);
    this.state = "idle";
    this.loop = null;
    this.emitState();
  }

  status() {
    return {
      state: this.state,
      runId: this.runId,
      runFetches: this.runFetches,
      runErrors: this.runErrors,
      inFlight: [...this.inFlight].map(([domain, r]) => ({ domain, url: r.url, ms: Date.now() - r.since })),
      settings: this.settings,
    };
  }

  private emitState() {
    this.bus.send("state", this.status());
  }

  // ---- seeds --------------------------------------------------------------------------------

  async seedFromFile(): Promise<number> {
    const list = JSON.parse(await fs.readFile(SEED_FILE, "utf8")) as { url?: string | null; repo?: string | null }[];
    let added = 0;
    for (const item of list) for (const raw of [item.url, item.repo]) if (raw && (await this.addSeed(raw))) added++;
    return added;
  }

  /** True when the URL was new to the frontier. */
  async addSeed(raw: string): Promise<boolean> {
    const url = normalizeUrl(raw);
    if (!url) throw new Error(`not an http(s) URL: ${raw}`);
    const bl = this.blacklist.check(url);
    if (bl) {
      this.bus.log("warn", `seed ${url} is blacklisted (${bl.pattern})`);
      return false;
    }
    const domain = domainOf(url);
    await this.db.query("insert into domains (domain) values ($1) on conflict do nothing", [domain]);
    const rows = await this.db.query(
      `insert into urls (url, domain, host, depth, source) values ($1, $2, $3, 0, 'seed')
       on conflict (url) do nothing returning id`,
      [url, domain, hostOf(url)],
    );
    return rows.length > 0;
  }

  // ---- loop ---------------------------------------------------------------------------------

  private async run() {
    let idleChecks = 0;
    let lastFlush = Date.now();
    while (this.state === "running" || this.state === "paused") {
      if (this.state === "running") {
        try {
          const started = await this.fill();
          if (started === 0 && this.inFlight.size === 0) {
            // Nothing eligible right now. Done only when nothing is left to wait for.
            if (++idleChecks % 20 === 0) {
              const [{ n }] = await this.db.query<{ n: number }>("select count(*)::int as n from urls where status = 'queued'");
              if (n === 0) {
                this.bus.log("info", "frontier is empty");
                void this.stop("finished");
                return;
              }
            }
          } else idleChecks = 0;
        } catch (err) {
          this.bus.log("error", `scheduler: ${errorText(err)}`);
          await sleep(2000);
        }
        const max = this.settings.maxFetchesPerRun;
        if (max > 0 && this.runFetches >= max) {
          this.bus.log("info", `reached ${max} requests for this run`);
          void this.stop("finished");
          return;
        }
      }
      if (Date.now() - lastFlush > 5000) {
        lastFlush = Date.now();
        await this.flushRun().catch(() => {});
      }
      await sleep(250);
    }
  }

  private async flushRun(status?: string) {
    if (this.runId == null) return;
    await this.blacklist.flushHits();
    if (status)
      await this.db.query("update runs set fetched = $2, errors = $3, status = $4, ended_at = now() where id = $1", [
        this.runId,
        this.runFetches,
        this.runErrors,
        status,
      ]);
    else
      await this.db.query("update runs set fetched = $2, errors = $3 where id = $1", [this.runId, this.runFetches, this.runErrors]);
  }

  /** Claims work for free worker slots. Returns how many requests were started. */
  private async fill(): Promise<number> {
    const s = this.settings;
    const free = s.concurrency - this.inFlight.size;
    if (free <= 0) return 0;
    const candidates = await this.db.query<{ domain: string; hour_n: number; day_n: number; hour_oldest: string | null; day_oldest: string | null }>(
      // Shallowest work first (seeds before the sites they link to, so newly discovered domains
      // can't starve the ones already being crawled), then least recently fetched.
      `with ready as (
         select d.domain, d.last_fetch_at,
           (select min(u.depth) from urls u where u.domain = d.domain and u.status = 'queued'
              and (u.not_before is null or u.not_before <= now())) as min_depth
         from domains d
         where d.next_fetch_at <= now()
           and d.fetched < $1
           and not (d.domain = any($2::text[]))),
       cand as (
         select domain from ready where min_depth is not null
         order by min_depth, last_fetch_at asc nulls first, domain
         limit $3)
       select c.domain,
         (select count(*)::int from fetches f where f.domain = c.domain and f.at > now() - interval '1 hour') as hour_n,
         (select count(*)::int from fetches f where f.domain = c.domain and f.at > now() - interval '1 day') as day_n,
         (select min(at) from fetches f where f.domain = c.domain and f.at > now() - interval '1 hour') as hour_oldest,
         (select min(at) from fetches f where f.domain = c.domain and f.at > now() - interval '1 day') as day_oldest
       from cand c`,
      [s.domainMaxTotal, [...this.inFlight.keys()], free * 3],
    );
    let started = 0;
    for (const c of candidates) {
      if (started >= free || this.state !== "running") break;
      // Rolling-window caps: park the domain until its oldest request in the window ages out.
      const capped =
        c.day_n >= s.domainMaxPerDay ? [c.day_oldest, "1 day", "day"] : c.hour_n >= s.domainMaxPerHour ? [c.hour_oldest, "1 hour", "hour"] : null;
      if (capped) {
        await this.db.query(`update domains set next_fetch_at = $2::timestamptz + interval '${capped[1]}' where domain = $1`, [c.domain, capped[0]]);
        this.bus.log("info", `${c.domain} hit its per-${capped[2]} cap, parked`, { domain: c.domain });
        continue;
      }
      const [row] = await this.db.query<UrlRow>(
        `update urls set status = 'fetching', attempts = attempts + 1
         where id = (select id from urls where domain = $1 and status = 'queued'
                     and (not_before is null or not_before <= now()) order by depth, id limit 1)
         returning id, url, domain, depth, attempts`,
        [c.domain],
      );
      if (!row) continue;
      this.inFlight.set(row.domain, { url: row.url, since: Date.now() });
      started++;
      void this.work(row);
    }
    return started;
  }

  // ---- one URL ------------------------------------------------------------------------------

  private async work(row: UrlRow) {
    const s = this.settings;
    let requested = false;
    let ok = true;
    let backoffMs = 0;
    try {
      const bl = this.blacklist.check(row.url);
      if (bl) {
        await this.finish(row.id, "blocked", null, `blacklist: ${bl.pattern}`);
        return;
      }
      if (s.respectRobots) {
        let rb = await this.robots.cached(row.url);
        if (!rb) {
          requested = true;
          rb = await this.fetchRobots(row);
        }
        const delay = crawlDelayMs(rb, s.userAgent);
        await this.db.query("update domains set crawl_delay_ms = $2 where domain = $1", [row.domain, delay]);
        if (!rb.robot) {
          // robots.txt unreachable: retry this URL later rather than guess.
          await this.retryLater(row, `robots.txt unavailable (${rb.status || "network error"})`, 3600_000);
          ok = false;
          return;
        }
        if (!allowed(rb, row.url, s.userAgent)) {
          await this.finish(row.id, "skipped", null, "disallowed by robots.txt");
          this.bus.log("debug", `robots.txt disallows ${row.url}`, { domain: row.domain, url: row.url });
          return;
        }
        if (requested) {
          // The robots.txt request was this domain's turn; the page waits for the next one.
          await this.db.query("update urls set status = 'queued', attempts = attempts - 1 where id = $1", [row.id]);
          return;
        }
      }

      requested = true;
      let res;
      try {
        res = await httpGet(row.url, { userAgent: s.userAgent, timeoutMs: s.requestTimeoutMs, maxBytes: s.maxBytes });
      } catch (err) {
        ok = false;
        const msg = errorText(err);
        await this.logFetch(row, { outcome: "error", error: msg });
        await this.retryOrFail(row, msg, 60_000);
        return;
      }

      const ct = res.contentType.split(";")[0].trim();
      if (res.status >= 300 && res.status < 400 && res.location) {
        const target = normalizeUrl(res.location, row.url);
        await this.logFetch(row, { outcome: "redirect", status: res.status, ms: res.ms });
        const n = target && target !== row.url ? await this.enqueue([{ url: target, anchor: "", nofollow: false }], row, row.depth, true) : 0;
        await this.finish(row.id, "done", res.status, target ? `redirect -> ${target}${n ? "" : " (not queued)"}` : "bad redirect");
        return;
      }
      if (res.status === 429 || res.status === 503) {
        ok = false;
        backoffMs = retryAfterMs(res.headers.get("retry-after")) ?? 10 * 60_000;
        await this.logFetch(row, { outcome: "http_error", status: res.status, ms: res.ms });
        this.bus.log("warn", `${row.domain} answered ${res.status}, backing off ${Math.round(backoffMs / 1000)} s`, { domain: row.domain });
        await this.retryOrFail(row, `HTTP ${res.status}`, backoffMs);
        return;
      }
      if (res.status >= 400) {
        ok = res.status < 500; // a 404 is the page's problem, not the server's
        await this.logFetch(row, { outcome: "http_error", status: res.status, ms: res.ms });
        if (res.status >= 500) await this.retryOrFail(row, `HTTP ${res.status}`, 5 * 60_000);
        else await this.finish(row.id, "error", res.status, `HTTP ${res.status}`);
        return;
      }
      if (!isHtml(ct)) {
        await this.logFetch(row, { outcome: "not_html", status: res.status, ms: res.ms, bytes: res.bytes });
        await this.finish(row.id, "skipped", res.status, `not html: ${ct || "no content-type"}`);
        return;
      }

      const page = extract(res.body, row.url, res.headers.get("x-robots-tag") ?? "");
      await this.logFetch(row, { outcome: "ok", status: res.status, ms: res.ms, bytes: res.bytes });
      await this.db.query(
        `insert into pages (url_id, url, final_url, canonical, domain, http_status, content_type, lang, title, description,
           body, word_count, og_image, og_title, og_type, site_name, favicon, tags, author, published_at, modified_at,
           headings, feeds, jsonld_types, meta, noindex, content_hash, links_out, bytes, fetch_ms, fetched_at)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26,$27,$28,$29,$30, now())
         on conflict (url_id) do update set final_url = excluded.final_url, canonical = excluded.canonical,
           http_status = excluded.http_status, content_type = excluded.content_type, lang = excluded.lang,
           title = excluded.title, description = excluded.description, body = excluded.body,
           word_count = excluded.word_count, og_image = excluded.og_image, og_title = excluded.og_title,
           og_type = excluded.og_type, site_name = excluded.site_name, favicon = excluded.favicon, tags = excluded.tags,
           author = excluded.author, published_at = excluded.published_at, modified_at = excluded.modified_at,
           headings = excluded.headings, feeds = excluded.feeds, jsonld_types = excluded.jsonld_types, meta = excluded.meta,
           noindex = excluded.noindex, content_hash = excluded.content_hash, links_out = excluded.links_out,
           bytes = excluded.bytes, fetch_ms = excluded.fetch_ms, fetched_at = now()`,
        [
          row.id, row.url, row.url, page.canonical, row.domain, res.status, ct, page.lang,
          page.title, page.description, page.noindex ? null : page.body, page.wordCount,
          page.ogImage, page.ogTitle, page.ogType, page.siteName, page.favicon,
          JSON.stringify(page.tags), page.author, page.publishedAt, page.modifiedAt,
          JSON.stringify(page.headings), JSON.stringify(page.feeds), JSON.stringify(page.jsonldTypes),
          JSON.stringify(page.meta), page.noindex, page.contentHash, page.links.length, res.bytes, res.ms,
        ],
      );
      await this.storeLinks(row, page.links);
      let queued = 0;
      if (!page.nofollow && row.depth < s.maxDepth)
        queued = await this.enqueue(page.links.filter((l) => !l.nofollow), row, row.depth + 1, false);
      await this.finish(row.id, "done", res.status, res.truncated ? `truncated at ${s.maxBytes} bytes` : null);
      this.bus.send("page", { id: row.id, url: row.url, domain: row.domain, title: page.title, favicon: page.favicon });
      this.bus.log("info", `${res.status} ${row.url} - ${page.links.length} links, ${queued} new${page.noindex ? ", noindex" : ""}`, {
        domain: row.domain,
        url: row.url,
      });
    } catch (err) {
      ok = false;
      this.bus.log("error", `${row.url}: ${errorText(err)}`, { domain: row.domain, url: row.url });
      await this.finish(row.id, "error", null, errorText(err)).catch(() => {});
    } finally {
      await this.releaseDomain(row.domain, requested, ok, backoffMs).catch((err) =>
        this.bus.log("error", `release ${row.domain}: ${errorText(err)}`),
      );
      this.inFlight.delete(row.domain);
    }
  }

  private async fetchRobots(row: UrlRow) {
    const s = this.settings;
    const robotsUrl = new URL("/robots.txt", row.url).toString();
    try {
      // Follow up to 5 redirects for robots.txt itself (RFC 9309 2.3.1.2).
      let target = robotsUrl;
      for (let hop = 0; hop < 5; hop++) {
        const res = await httpGet(target, { userAgent: s.userAgent, timeoutMs: s.requestTimeoutMs, maxBytes: 500_000, accept: "text/plain,*/*" });
        await this.logFetch({ ...row, id: null as any, url: target }, { outcome: "robots", status: res.status, ms: res.ms, bytes: res.bytes });
        if (res.status >= 300 && res.status < 400 && res.location) {
          target = new URL(res.location, target).toString();
          continue;
        }
        return await this.robots.store(row.url, res.status, res.body);
      }
      return await this.robots.store(row.url, 404, "");
    } catch (err) {
      await this.logFetch({ ...row, id: null as any, url: robotsUrl }, { outcome: "robots", error: errorText(err) });
      return await this.robots.store(row.url, 0, "");
    }
  }

  // ---- frontier writes ----------------------------------------------------------------------

  /** Filters and inserts links into the frontier. Returns how many were new. */
  private async enqueue(links: ExtractedLink[], from: UrlRow, depth: number, isRedirect: boolean): Promise<number> {
    const s = this.settings;
    const urls: string[] = [];
    const domains: string[] = [];
    const hosts: string[] = [];
    for (const l of links) {
      if (urls.length >= s.maxLinksPerPage && !isRedirect) break;
      if (skipReason(l.url)) continue;
      const d = domainOf(l.url);
      if (!s.followExternal && d !== from.domain && !isRedirect) continue;
      if (this.blacklist.check(l.url)) continue;
      urls.push(l.url);
      domains.push(d);
      hosts.push(hostOf(l.url));
    }
    if (!urls.length) return 0;
    await this.db.query("insert into domains (domain) select distinct unnest($1::text[]) on conflict do nothing", [domains]);
    const rows = await this.db.query(
      `insert into urls (url, domain, host, depth, source, discovered_from)
       select u, d, h, $4, $5, $6 from unnest($1::text[], $2::text[], $3::text[]) as t(u, d, h)
       on conflict (url) do nothing returning id`,
      [urls, domains, hosts, depth, isRedirect ? "redirect" : "link", from.id],
    );
    return rows.length;
  }

  private async storeLinks(from: UrlRow, links: ExtractedLink[]) {
    if (!links.length) return;
    const capped = links.slice(0, 1000);
    await this.db.query(
      `insert into links (from_id, to_url, anchor, nofollow, external)
       select $1, u, a, n, e from unnest($2::text[], $3::text[], $4::boolean[], $5::boolean[]) as t(u, a, n, e)
       on conflict do nothing`,
      [
        from.id,
        capped.map((l) => l.url),
        capped.map((l) => l.anchor),
        capped.map((l) => l.nofollow),
        capped.map((l) => domainOf(l.url) !== from.domain),
      ],
    );
  }

  private async finish(id: string, status: string, httpStatus: number | null, note: string | null) {
    await this.db.query("update urls set status = $2, http_status = $3, last_error = $4, fetched_at = now() where id = $1", [
      id,
      status,
      httpStatus,
      note,
    ]);
  }

  private async retryOrFail(row: UrlRow, msg: string, delayMs: number) {
    if (row.attempts > this.settings.maxRetries) {
      await this.finish(row.id, "error", null, `${msg} (gave up after ${row.attempts} attempts)`);
      this.bus.log("warn", `gave up on ${row.url}: ${msg}`, { domain: row.domain, url: row.url });
    } else {
      await this.retryLater(row, msg, delayMs * row.attempts);
    }
  }

  private async retryLater(row: UrlRow, msg: string, delayMs: number) {
    await this.db.query(
      `update urls set status = 'queued', last_error = $2, not_before = now() + ($3::int * interval '1 millisecond') where id = $1`,
      [row.id, msg, Math.round(delayMs)],
    );
    this.bus.log("warn", `${row.url}: ${msg}, retry in ${Math.round(delayMs / 1000)} s`, { domain: row.domain, url: row.url });
  }

  private async logFetch(
    row: UrlRow,
    f: { outcome: string; status?: number; ms?: number; bytes?: number; error?: string },
  ) {
    this.runFetches++;
    if (f.outcome === "error" || (f.status ?? 0) >= 500 || f.status === 429) this.runErrors++;
    await this.db.query(
      "insert into fetches (run_id, url_id, url, domain, http_status, outcome, ms, bytes, error) values ($1,$2,$3,$4,$5,$6,$7,$8,$9)",
      [this.runId, row.id, row.url, row.domain, f.status ?? null, f.outcome, f.ms ?? null, f.bytes ?? null, f.error ?? null],
    );
    this.bus.send("fetch", { at: Date.now(), url: row.url, domain: row.domain, outcome: f.outcome, status: f.status ?? null, ms: f.ms ?? null });
  }

  private async releaseDomain(domain: string, requested: boolean, ok: boolean, backoffMs: number) {
    if (!requested) return; // nothing was sent, the domain owes no delay
    const s = this.settings;
    const [d] = await this.db.query<{ crawl_delay_ms: number | null; error_streak: number }>(
      "select crawl_delay_ms, error_streak from domains where domain = $1",
      [domain],
    );
    const delay = Math.max(s.domainDelayMs, d?.crawl_delay_ms ?? 0, backoffMs);
    const streak = ok ? 0 : (d?.error_streak ?? 0) + 1;
    let pause: string | null = null;
    let wait = delay;
    if (streak >= s.errorStreakPause) {
      pause = `${streak} errors in a row`;
      wait = Math.max(wait, 3600_000);
      this.bus.log("warn", `${domain}: ${pause}, pausing it for an hour`, { domain });
    }
    await this.db.query(
      `update domains set last_fetch_at = now(), next_fetch_at = now() + ($2::int * interval '1 millisecond'),
         fetched = fetched + $3, errors = errors + $4, error_streak = $5, paused_reason = $6
       where domain = $1`,
      [domain, Math.round(wait), ok ? 1 : 0, ok ? 0 : 1, streak, pause],
    );
  }
}

function retryAfterMs(h: string | null): number | null {
  if (!h) return null;
  const secs = Number(h);
  if (Number.isFinite(secs)) return Math.min(Math.max(secs * 1000, 1000), 6 * 3600_000);
  const at = Date.parse(h);
  return Number.isFinite(at) ? Math.min(Math.max(at - Date.now(), 1000), 6 * 3600_000) : null;
}
