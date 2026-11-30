import { useEffect, useState } from 'react'
import { api, fmt, useLive, usePoll, type Live, type Timeline } from './api.ts'
import { bucketize } from './chart-data.ts'
import { HBars, LatencyChart, ThroughputChart } from './charts.tsx'
import { BlacklistView, DomainsView, LogView, PagesView, QueueView, SettingsView } from './views.tsx'
import './App.css'

const TABS = ['overview', 'domains', 'pages', 'queue', 'blacklist', 'settings'] as const
type Tab = (typeof TABS)[number]

function readHash(): { tab: Tab; params: URLSearchParams } {
  const [t, q] = location.hash.replace(/^#\/?/, '').split('?')
  return { tab: (TABS as readonly string[]).includes(t) ? (t as Tab) : 'overview', params: new URLSearchParams(q) }
}

export default function App() {
  const live = useLive()
  const [route, setRoute] = useState(readHash)
  useEffect(() => {
    const on = () => setRoute(readHash())
    addEventListener('hashchange', on)
    return () => removeEventListener('hashchange', on)
  }, [])

  return (
    <div className="shell">
      <header className="topbar">
        <div className="brand">
          <span className="brand-mark" aria-hidden>
            ◎
          </span>
          Yumon Search <span className="muted">crawler</span>
        </div>
        <Controls live={live} />
      </header>
      <nav className="tabs" aria-label="Sections">
        {TABS.map((t) => (
          <a key={t} href={`#/${t}`} className={route.tab === t ? 'active' : ''} aria-current={route.tab === t ? 'page' : undefined}>
            {t}
          </a>
        ))}
      </nav>
      <main className="content">
        {route.tab === 'overview' && <Overview live={live} />}
        {route.tab === 'domains' && <DomainsView />}
        {route.tab === 'pages' && <PagesView params={route.params} />}
        {route.tab === 'queue' && <QueueView params={route.params} />}
        {route.tab === 'blacklist' && <BlacklistView version={live.blacklistVersion} />}
        {route.tab === 'settings' && live.status && <SettingsView settings={live.status.settings} />}
      </main>
    </div>
  )
}

function Controls({ live }: { live: Live }) {
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const st = live.status?.state ?? 'idle'
  const act = (what: string) => async () => {
    setBusy(true)
    setErr(null)
    try {
      await api('POST', `/api/crawl/${what}`)
    } catch (e) {
      setErr((e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="controls">
      {!live.connected && <span className="pill pill-critical">⚠ API offline - run npm run crawler</span>}
      <span className={`pill pill-${st}`} data-testid="crawl-state">
        <span className="dot" aria-hidden />
        {st}
        {live.status?.runId != null && st !== 'idle' && <span className="muted"> · run #{live.status.runId}</span>}
      </span>
      {(st === 'idle' || st === 'paused') && (
        <button className="btn primary" disabled={busy || !live.connected} onClick={act('start')}>
          {st === 'paused' ? 'Resume' : 'Start crawl'}
        </button>
      )}
      {st === 'running' && (
        <button className="btn" disabled={busy} onClick={act('pause')}>
          Pause
        </button>
      )}
      {(st === 'running' || st === 'paused') && (
        <button className="btn danger" disabled={busy} onClick={act('stop')}>
          Stop
        </button>
      )}
      {err && <span className="error-text">{err}</span>}
    </div>
  )
}

const RANGES = [
  { m: 15, label: '15 min' },
  { m: 60, label: '1 hour' },
  { m: 360, label: '6 hours' },
  { m: 1440, label: '24 hours' },
]

function Overview({ live }: { live: Live }) {
  const [minutes, setMinutes] = useState(60)
  const tl = usePoll<Timeline>(`/api/timeline?minutes=${minutes}`, 5000)
  const buckets = bucketize(tl.data, minutes)
  const s = live.stats
  const status = live.status
  const codes = Object.entries(s?.codes1h ?? {}).map(([label, value]) => ({ label, value }))
  const perMin = live.recent.length

  return (
    <div className="stack">
      <section className="tiles" aria-label="Totals">
        <Tile label="Pages stored" value={fmt.n(s?.pages)} />
        <Tile label="Queued URLs" value={fmt.n(s?.urls.queued ?? 0)} sub={`${fmt.n(s?.urls.fetching ?? 0)} fetching`} />
        <Tile label="Domains" value={fmt.n(s?.domains)} sub={`${fmt.n(s?.parked_domains ?? 0)} parked 30 min+`} />
        <Tile label="Requests / min" value={fmt.n(s?.fetches_1m ?? perMin)} sub={`${fmt.n(s?.fetches_1h)} last hour`} />
        <Tile label="Avg response" value={fmt.ms(s?.avg_ms_10m)} sub="last 10 min" />
        <Tile
          label="This run"
          value={fmt.n(status?.runFetches ?? 0)}
          sub={`${fmt.n(status?.runErrors ?? 0)} errors`}
        />
      </section>

      <div className="filters" role="group" aria-label="Time range">
        {RANGES.map((r) => (
          <button key={r.m} className={`chip ${minutes === r.m ? 'on' : ''}`} onClick={() => setMinutes(r.m)} aria-pressed={minutes === r.m}>
            {minutes === r.m && <span aria-hidden>✓ </span>}
            {r.label}
          </button>
        ))}
      </div>

      <section className="card">
        <h2>Requests</h2>
        <p className="card-sub">Every request the crawler sent, robots.txt included, per {tl.data ? fmt.ms(tl.data.bucketSeconds * 1000) : '-'}.</p>
        <div className={tl.data ? '' : 'loading'}>
          <ThroughputChart buckets={buckets} />
        </div>
      </section>

      <div className="grid2">
        <section className="card">
          <h2>Average response time</h2>
          <LatencyChart buckets={buckets} />
        </section>
        <section className="card">
          <h2>Status codes, last hour</h2>
          <HBars rows={codes} />
          <h3 className="mt">URL states</h3>
          <HBars rows={Object.entries(s?.urls ?? {}).sort((a, b) => b[1] - a[1]).map(([label, value]) => ({ label, value }))} />
        </section>
      </div>

      <section className="card">
        <h2>In flight</h2>
        {status?.inFlight.length ? (
          <ul className="inflight">
            {status.inFlight.map((f) => (
              <li key={f.domain}>
                <b>{f.domain}</b> <span className="url">{f.url}</span> <span className="muted">{fmt.ms(f.ms)}</span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="muted small">Nothing in flight.</p>
        )}
      </section>

      <section className="card">
        <h2>Live log</h2>
        <LogView log={live.log} />
      </section>
    </div>
  )
}

function Tile({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <div className="tile">
      <div className="tile-label">{label}</div>
      <div className="tile-value">{value}</div>
      {sub && <div className="tile-sub">{sub}</div>}
    </div>
  )
}
