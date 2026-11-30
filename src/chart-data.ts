import type { Timeline } from './api.ts'

/** Outcome groups, in fixed categorical order. Errors take the reserved critical status color. */
export const GROUPS = [
  { key: 'pages', label: 'Pages', color: 'var(--series-1)', outcomes: ['ok'] },
  { key: 'robots', label: 'robots.txt', color: 'var(--series-2)', outcomes: ['robots'] },
  { key: 'other', label: 'Redirect / not HTML', color: 'var(--series-3)', outcomes: ['redirect', 'not_html'] },
  { key: 'errors', label: 'Errors', color: 'var(--status-critical)', outcomes: ['error', 'http_error'] },
] as const

export interface Bucket {
  t: number
  counts: Record<string, number>
  total: number
  ms: number | null
}

export function bucketize(tl: Timeline | null, minutes: number): Bucket[] {
  if (!tl) return []
  const step = tl.bucketSeconds * 1000
  const end = Math.floor(Date.now() / step) * step
  const start = end - minutes * 60_000 + step
  const map = new Map<number, Bucket>()
  for (let t = start; t <= end; t += step) map.set(t, { t, counts: {}, total: 0, ms: null })
  const msAcc = new Map<number, [number, number]>()
  for (const r of tl.rows) {
    const b = map.get(r.t)
    if (!b) continue
    const g = GROUPS.find((g) => (g.outcomes as readonly string[]).includes(r.outcome))?.key ?? 'other'
    b.counts[g] = (b.counts[g] ?? 0) + r.n
    b.total += r.n
    if (r.ms != null) {
      const [s, n] = msAcc.get(r.t) ?? [0, 0]
      msAcc.set(r.t, [s + r.ms * r.n, n + r.n])
    }
  }
  for (const [t, [s, n]] of msAcc) map.get(t)!.ms = Math.round(s / n)
  return [...map.values()]
}

