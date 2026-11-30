import { useEffect, useRef, useState } from 'react'

export type CrawlState = 'idle' | 'running' | 'paused' | 'stopping'

export interface Settings {
  concurrency: number
  domainDelayMs: number
  domainMaxPerHour: number
  domainMaxPerDay: number
  domainMaxTotal: number
  maxDepth: number
  followExternal: boolean
  maxLinksPerPage: number
  maxFetchesPerRun: number
  requestTimeoutMs: number
  maxBytes: number
  maxRetries: number
  errorStreakPause: number
  respectRobots: boolean
  userAgent: string
}

export interface Status {
  state: CrawlState
  runId: number | null
  runFetches: number
  runErrors: number
  inFlight: { domain: string; url: string; ms: number }[]
  settings: Settings
}

export interface Stats {
  urls: Record<string, number>
  pages: number
  domains: number
  parked_domains: number
  links: number
  fetches_1m: number
  fetches_1h: number
  avg_ms_10m: number | null
  blacklist: number
  outcomes1h: Record<string, number>
  codes1h: Record<string, number>
}

export interface LogLine {
  at: number
  level: 'info' | 'warn' | 'error' | 'debug'
  msg: string
  domain?: string
  url?: string
}

export interface DomainRow {
  domain: string
  fetched: number
  errors: number
  error_streak: number
  crawl_delay_ms: number | null
  paused_reason: string | null
  last_fetch_at: string | null
  next_fetch_at: string
  queued: number
  pages: number
  hour_n: number
  day_n: number
}

export interface PageRow {
  id: string
  url: string
  domain: string
  title: string | null
  description: string | null
  og_image: string | null
  favicon: string | null
  tags: string[]
  lang: string | null
  word_count: number
  links_out: number
  http_status: number
  noindex: boolean
  fetch_ms: number
  fetched_at: string
  depth: number
}

export interface PageDetail extends PageRow {
  final_url: string
  canonical: string | null
  body: string | null
  og_title: string | null
  og_type: string | null
  site_name: string | null
  author: string | null
  published_at: string | null
  modified_at: string | null
  headings: { level: number; text: string }[]
  feeds: { url: string; type: string; title: string | null }[]
  jsonld_types: string[]
  meta: Record<string, string>
  content_type: string
  bytes: number
  source: string
  discovered_from_url: string | null
  links: { to_url: string; anchor: string; nofollow: boolean; external: boolean }[]
  inbound: { url: string; anchor: string }[]
}

export interface QueueRow {
  id: string
  url: string
  domain: string
  depth: number
  status: string
  source: string
  attempts: number
  http_status: number | null
  last_error: string | null
  not_before: string | null
  added_at: string
  fetched_at: string | null
}

export interface BlacklistEntry {
  id: number
  pattern: string
  reason: string | null
  hits: number
  added_at: string
}

export interface Timeline {
  bucketSeconds: number
  rows: { t: number; outcome: string; n: number; ms: number | null }[]
}

export async function api<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(path, {
    method,
    headers: body !== undefined ? { 'content-type': 'application/json' } : undefined,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  })
  const json = await res.json().catch(() => ({ error: `HTTP ${res.status}` }))
  if (!res.ok) throw new Error(json.error ?? `HTTP ${res.status}`)
  return json as T
}

/** Polls `path` every `ms` while mounted. `deps` re-fetch immediately. */
export function usePoll<T>(path: string | null, ms: number, deps: unknown[] = []) {
  const [data, setData] = useState<T | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [tick, setTick] = useState(0)
  useEffect(() => {
    if (!path) return
    let alive = true
    const load = () =>
      api<T>('GET', path)
        .then((d) => alive && (setData(d), setError(null)))
        .catch((e: Error) => alive && setError(e.message))
    load()
    const id = setInterval(load, ms)
    return () => {
      alive = false
      clearInterval(id)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [path, ms, tick, ...deps])
  return { data, error, reload: () => setTick((t) => t + 1) }
}

export interface Live {
  connected: boolean
  status: Status | null
  stats: Stats | null
  log: LogLine[]
  blacklistVersion: number
  /** Requests seen on the stream in the last 60 s, newest last. */
  recent: { at: number; outcome: string }[]
}

/** One EventSource for the whole app: state, stats every 2 s, log lines, fetch events. */
export function useLive(): Live {
  const [live, setLive] = useState<Live>({ connected: false, status: null, stats: null, log: [], blacklistVersion: 0, recent: [] })
  const buf = useRef<Live>(live)
  useEffect(() => {
    const es = new EventSource('/api/events')
    let pending = false
    const commit = () => {
      if (pending) return
      pending = true
      requestAnimationFrame(() => {
        pending = false
        setLive({ ...buf.current })
      })
    }
    es.onopen = () => ((buf.current.connected = true), commit())
    es.onerror = () => ((buf.current.connected = false), commit())
    es.onmessage = (ev) => {
      const e = JSON.parse(ev.data)
      const b = buf.current
      if (e.type === 'hello') {
        b.status = e.status
        b.log = e.log
      } else if (e.type === 'state') {
        const { type: _t, ...status } = e
        b.status = status
      } else if (e.type === 'stats') {
        b.stats = e.stats
        b.status = e.status
      } else if (e.type === 'log') {
        b.log = b.log.length >= 1000 ? [...b.log.slice(-800), e.line] : [...b.log, e.line]
      } else if (e.type === 'fetch') {
        const cut = Date.now() - 60_000
        b.recent = [...b.recent.filter((r) => r.at > cut), { at: e.at, outcome: e.outcome }]
      } else if (e.type === 'blacklist') {
        b.blacklistVersion++
      }
      commit()
    }
    return () => es.close()
  }, [])
  return live
}

export const fmt = {
  n: (n: number | null | undefined) => (n == null ? '-' : n.toLocaleString()),
  ms: (n: number | null | undefined) => (n == null ? '-' : n >= 10_000 ? `${(n / 1000).toFixed(0)} s` : n >= 1000 ? `${(n / 1000).toFixed(1)} s` : `${n} ms`),
  ago(iso: string | number | null) {
    if (iso == null) return '-'
    const s = Math.round((Date.now() - new Date(iso).getTime()) / 1000)
    return s < 0 ? fmt.until(iso) : s < 60 ? `${s}s ago` : s < 3600 ? `${Math.round(s / 60)}m ago` : `${Math.round(s / 3600)}h ago`
  },
  until(iso: string | number) {
    const s = Math.round((new Date(iso).getTime() - Date.now()) / 1000)
    if (s <= 0) return 'now'
    return s < 60 ? `in ${s}s` : s < 3600 ? `in ${Math.round(s / 60)}m` : `in ${(s / 3600).toFixed(1)}h`
  },
  time: (t: number) => new Date(t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false }),
}

/** Hash routes: #/domains, #/queue?domain=example.com */
export function go(tab: string, params: Record<string, string> = {}) {
  const q = new URLSearchParams(params).toString()
  location.hash = `/${tab}${q ? '?' + q : ''}`
}
