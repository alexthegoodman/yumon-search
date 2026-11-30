import type { Db } from "./db.ts";

export interface Settings {
  /** Requests in flight at once, across all domains. Never more than one per domain. */
  concurrency: number;
  /** Minimum gap between two requests to the same domain. robots.txt Crawl-delay can raise it. */
  domainDelayMs: number;
  domainMaxPerHour: number;
  domainMaxPerDay: number;
  /** Pages per domain, ever. Keeps one big site from eating the crawl. */
  domainMaxTotal: number;
  /** Link hops from a seed. */
  maxDepth: number;
  followExternal: boolean;
  /** Links enqueued from one page (after dedupe and filtering). */
  maxLinksPerPage: number;
  /** Stop the run after this many fetches; 0 = no limit. */
  maxFetchesPerRun: number;
  requestTimeoutMs: number;
  maxBytes: number;
  maxRetries: number;
  /** Consecutive errors on one domain before it is paused for an hour. */
  errorStreakPause: number;
  respectRobots: boolean;
  userAgent: string;
}

export const DEFAULT_SETTINGS: Settings = {
  concurrency: 4,
  domainDelayMs: 10_000,
  domainMaxPerHour: 40,
  domainMaxPerDay: 300,
  domainMaxTotal: 1000,
  maxDepth: 3,
  followExternal: true,
  maxLinksPerPage: 150,
  maxFetchesPerRun: 0,
  requestTimeoutMs: 15_000,
  maxBytes: 2_000_000,
  maxRetries: 2,
  errorStreakPause: 5,
  respectRobots: true,
  userAgent: "YumonSearchBot/0.1",
};

const LIMITS: Partial<Record<keyof Settings, [number, number]>> = {
  concurrency: [1, 32],
  domainDelayMs: [1000, 600_000],
  domainMaxPerHour: [1, 10_000],
  domainMaxPerDay: [1, 100_000],
  domainMaxTotal: [1, 1_000_000],
  maxDepth: [0, 20],
  maxLinksPerPage: [0, 5000],
  maxFetchesPerRun: [0, 10_000_000],
  requestTimeoutMs: [1000, 120_000],
  maxBytes: [10_000, 50_000_000],
  maxRetries: [0, 10],
  errorStreakPause: [1, 1000],
};

/** Merges a partial update onto `base`, dropping unknown keys and clamping numbers. */
export function mergeSettings(base: Settings, patch: Record<string, unknown>): Settings {
  const out: Settings = { ...base };
  for (const key of Object.keys(DEFAULT_SETTINGS) as (keyof Settings)[]) {
    if (!(key in patch)) continue;
    const v = patch[key];
    const def = DEFAULT_SETTINGS[key];
    if (typeof def === "number") {
      const n = Number(v);
      if (!Number.isFinite(n)) continue;
      const [lo, hi] = LIMITS[key] ?? [0, Infinity];
      (out as any)[key] = Math.round(Math.min(hi, Math.max(lo, n)));
    } else if (typeof def === "boolean") (out as any)[key] = Boolean(v);
    else if (typeof v === "string" && v.trim()) (out as any)[key] = v.trim().slice(0, 200);
  }
  return out;
}

export async function loadSettings(db: Db): Promise<Settings> {
  const rows = await db.query<{ value: Record<string, unknown> }>("select value from settings where key = 'crawler'");
  return mergeSettings(DEFAULT_SETTINGS, rows[0]?.value ?? {});
}

export async function saveSettings(db: Db, s: Settings) {
  await db.query(
    "insert into settings (key, value) values ('crawler', $1) on conflict (key) do update set value = excluded.value",
    [JSON.stringify(s)],
  );
}
