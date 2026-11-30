// Blacklist patterns, kept in the database and mirrored in memory so every enqueue and claim
// can check them without a query.
//   example.com       -> example.com and every subdomain
//   *.example.com     -> same as above
//   example.com/tag/  -> any URL whose host (www. stripped) + path starts with this
import type { Db } from "./db.ts";

export interface BlacklistEntry {
  id: number;
  pattern: string;
  reason: string | null;
  hits: number;
  added_at: string;
}

export const DEFAULT_BLACKLIST: [string, string][] = [
  ["doubleclick.net", "ads"],
  ["googletagmanager.com", "tracking"],
  ["google-analytics.com", "tracking"],
  ["facebook.com/sharer", "share endpoint"],
  ["twitter.com/intent", "share endpoint"],
  ["x.com/intent", "share endpoint"],
  ["linkedin.com/sharearticle", "share endpoint"],
  ["pinterest.com/pin/create", "share endpoint"],
  ["reddit.com/submit", "share endpoint"],
  ["news.ycombinator.com/submitlink", "share endpoint"],
  ["bsky.app/intent", "share endpoint"],
  ["mastodonshare.com", "share endpoint"],
  ["wa.me", "share endpoint"],
  ["t.me/share", "share endpoint"],
];

export function cleanPattern(raw: string): string | null {
  let p = raw.trim().toLowerCase();
  p = p.replace(/^[a-z]+:\/\//, "").replace(/^\*\./, "").replace(/^www\./, "");
  if (!p || /\s/.test(p) || p.startsWith("/")) return null;
  return p;
}

export function matches(pattern: string, url: string): boolean {
  const u = new URL(url);
  const host = u.hostname.toLowerCase();
  if (!pattern.includes("/")) return host === pattern || host.endsWith("." + pattern);
  const hp = host.replace(/^www\./, "") + u.pathname.toLowerCase() + u.search.toLowerCase();
  return hp.startsWith(pattern);
}

export class Blacklist {
  entries: BlacklistEntry[] = [];
  private db: Db;
  private pendingHits = new Map<number, number>();

  constructor(db: Db) {
    this.db = db;
  }

  async load(seedDefaults: boolean) {
    if (seedDefaults) {
      const [{ n }] = await this.db.query<{ n: number }>("select count(*)::int as n from blacklist");
      if (n === 0) {
        for (const [p, reason] of DEFAULT_BLACKLIST) {
          await this.db.query("insert into blacklist (pattern, reason) values ($1, $2) on conflict do nothing", [
            cleanPattern(p),
            reason,
          ]);
        }
      }
    }
    this.entries = await this.db.query<BlacklistEntry>("select * from blacklist order by pattern");
  }

  /** The matching entry, or undefined. Counts the hit (flushed in batches). */
  check(url: string): BlacklistEntry | undefined {
    for (const e of this.entries) {
      if (matches(e.pattern, url)) {
        this.pendingHits.set(e.id, (this.pendingHits.get(e.id) ?? 0) + 1);
        e.hits++;
        return e;
      }
    }
    return undefined;
  }

  async flushHits() {
    const hits = [...this.pendingHits];
    this.pendingHits.clear();
    for (const [id, n] of hits) await this.db.query("update blacklist set hits = hits + $2 where id = $1", [id, n]);
  }

  /** Adds a pattern and marks queued URLs it covers as blocked. Returns how many were blocked. */
  async add(raw: string, reason: string | null): Promise<{ entry: BlacklistEntry; blocked: number }> {
    const pattern = cleanPattern(raw);
    if (!pattern) throw new Error(`not a usable pattern: ${raw}`);
    const [entry] = await this.db.query<BlacklistEntry>(
      `insert into blacklist (pattern, reason) values ($1, $2)
       on conflict (pattern) do update set reason = coalesce(excluded.reason, blacklist.reason)
       returning *`,
      [pattern, reason],
    );
    await this.load(false);
    return { entry, blocked: await this.blockQueued(pattern) };
  }

  async remove(id: number) {
    await this.db.query("delete from blacklist where id = $1", [id]);
    await this.load(false);
  }

  private async blockQueued(pattern: string): Promise<number> {
    const reason = `blacklist: ${pattern}`;
    if (!pattern.includes("/")) {
      const rows = await this.db.query(
        `update urls set status = 'blocked', last_error = $2
         where status = 'queued' and (host = $1 or host like '%.' || $1) returning id`,
        [pattern, reason],
      );
      return rows.length;
    }
    const rows = await this.db.query(
      `update urls set status = 'blocked', last_error = $2
       where status = 'queued'
         and lower(regexp_replace(url, '^https?://(www\\.)?([^/:]+)(:\\d+)?', '\\2')) like $1 || '%' returning id`,
      [pattern.replace(/[%_\\]/g, (c) => "\\" + c), reason],
    );
    return rows.length;
  }
}
