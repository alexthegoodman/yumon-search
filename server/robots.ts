// robots.txt per origin: fetched once a day, cached in memory and in the robots table.
// 4xx = no restrictions (RFC 9309 2.3.1.3); 5xx / network failure = assume disallow for now
// and retry after an hour (2.3.1.4).
import robotsParser from "robots-parser";
import type { Db } from "./db.ts";

type Robot = ReturnType<typeof robotsParser>;

interface Entry {
  robot: Robot | null; // null = unreachable, treat as disallow
  status: number;
  fetchedAt: number;
}

const DAY = 24 * 3600_000;
const HOUR = 3600_000;

export class RobotsCache {
  private mem = new Map<string, Entry>();
  private db: Db;

  constructor(db: Db) {
    this.db = db;
  }

  /** Cached entry for this URL's origin, or undefined when it must be (re)fetched. */
  async cached(url: string): Promise<Entry | undefined> {
    const origin = new URL(url).origin;
    let e = this.mem.get(origin);
    if (!e) {
      const [row] = await this.db.query("select status, body, fetched_at from robots where origin = $1", [origin]);
      if (row) {
        e = this.build(origin, row.status, row.body, new Date(row.fetched_at).getTime());
        this.mem.set(origin, e);
      }
    }
    if (!e) return undefined;
    const ttl = e.robot ? DAY : HOUR;
    return Date.now() - e.fetchedAt < ttl ? e : undefined;
  }

  async store(url: string, status: number, body: string) {
    const origin = new URL(url).origin;
    const e = this.build(origin, status, body, Date.now());
    this.mem.set(origin, e);
    await this.db.query(
      `insert into robots (origin, status, body, fetched_at) values ($1, $2, $3, now())
       on conflict (origin) do update set status = excluded.status, body = excluded.body, fetched_at = now()`,
      [origin, status, body.slice(0, 500_000)],
    );
    return e;
  }

  private build(origin: string, status: number, body: string, fetchedAt: number): Entry {
    const robotsUrl = origin + "/robots.txt";
    if (status >= 200 && status < 300) return { robot: robotsParser(robotsUrl, body), status, fetchedAt };
    if (status >= 400 && status < 500) return { robot: robotsParser(robotsUrl, ""), status, fetchedAt };
    return { robot: null, status, fetchedAt };
  }
}

export function allowed(e: Entry, url: string, ua: string): boolean {
  if (!e.robot) return false;
  return e.robot.isAllowed(url, uaToken(ua)) !== false;
}

export function crawlDelayMs(e: Entry, ua: string): number | null {
  const d = e.robot?.getCrawlDelay(uaToken(ua));
  return typeof d === "number" && d > 0 ? Math.min(d * 1000, 300_000) : null;
}

/** "YumonSearchBot/0.1 (+...)" -> "YumonSearchBot" for matching User-agent groups. */
function uaToken(ua: string) {
  return ua.split(/[/\s]/)[0];
}
