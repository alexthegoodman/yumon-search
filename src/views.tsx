import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import {
  api,
  fmt,
  go,
  usePoll,
  type BlacklistEntry,
  type DomainRow,
  type LogLine,
  type PageDetail,
  type PageRow,
  type QueueRow,
  type Settings,
  type Status,
} from './api.ts'

// ---- log ------------------------------------------------------------------------------------

export function LogView({ log }: { log: LogLine[] }) {
  const [level, setLevel] = useState<'all' | 'warn' | 'error'>('all')
  const [q, setQ] = useState('')
  const [follow, setFollow] = useState(true)
  const rows = useMemo(() => {
    const ql = q.trim().toLowerCase()
    return log
      .filter((l) => l.level !== 'debug')
      .filter((l) => level === 'all' || (level === 'warn' ? l.level !== 'info' : l.level === 'error'))
      .filter((l) => !ql || l.msg.toLowerCase().includes(ql))
      .slice(-400)
  }, [log, level, q])
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (follow && box.current) box.current.scrollTop = box.current.scrollHeight
  }, [rows, follow])

  return (
    <div>
      <div className="toolbar">
        <select value={level} onChange={(e) => setLevel(e.target.value as typeof level)} aria-label="Log level">
          <option value="all">All levels</option>
          <option value="warn">Warnings + errors</option>
          <option value="error">Errors only</option>
        </select>
        <input placeholder="Filter log…" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Filter log" />
        <label className="check">
          <input type="checkbox" checked={follow} onChange={(e) => setFollow(e.target.checked)} /> Follow
        </label>
      </div>
      <div className="log" ref={box} data-testid="log">
        {rows.map((l, i) => (
          <div key={`${l.at}-${i}`} className={`log-line log-${l.level}`}>
            <span className="log-time">{fmt.time(l.at)}</span>
            <span className="log-level">
              {l.level === 'error' ? '✕' : l.level === 'warn' ? '!' : '·'} {l.level}
            </span>
            <span className="log-msg">{l.msg}</span>
          </div>
        ))}
        {!rows.length && <div className="muted small">No log lines yet.</div>}
      </div>
    </div>
  )
}

// ---- domains --------------------------------------------------------------------------------

export function DomainsView({ status }: { status?: Status | null }) {
  const [q, setQ] = useState('')
  const [sort, setSort] = useState('queued')
  const { data, reload } = usePoll<DomainRow[]>(`/api/domains?q=${encodeURIComponent(q)}&sort=${sort}&limit=300`, 3000)
  const settings = usePoll<Status>('/api/state', 10_000).data?.settings ?? status?.settings
  const [note, setNote] = useState<string | null>(null)

  const block = async (domain: string) => {
    if (!confirm(`Blacklist ${domain} and every subdomain? Its queued URLs will be blocked.`)) return
    const res = await api<{ blocked: number }>('POST', '/api/blacklist', { pattern: domain, reason: 'from domains table' })
    setNote(`Blacklisted ${domain}, ${res.blocked} queued URLs blocked.`)
    reload()
  }

  return (
    <section className="card">
      <h2>Domains</h2>
      <p className="card-sub">
        Limits apply per registrable domain
        {settings && (
          <>
            : one request at a time, {fmt.ms(settings.domainDelayMs)} apart, {settings.domainMaxPerHour}/hour,{' '}
            {settings.domainMaxPerDay}/day, {fmt.n(settings.domainMaxTotal)} total.
          </>
        )}
      </p>
      <div className="toolbar">
        <input placeholder="Search domains…" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search domains" />
        <select value={sort} onChange={(e) => setSort(e.target.value)} aria-label="Sort">
          <option value="queued">Most queued</option>
          <option value="fetched">Most fetched</option>
          <option value="recent">Recently fetched</option>
          <option value="errors">Most errors</option>
          <option value="name">Name</option>
        </select>
        {note && <span className="ok-text">{note}</span>}
      </div>
      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Domain</th>
              <th className="num">Pages</th>
              <th className="num">Queued</th>
              <th className="num">Fetched</th>
              <th className="num">Errors</th>
              <th className="num">Last hour</th>
              <th className="num">Last day</th>
              <th>Last fetch</th>
              <th>Next allowed</th>
              <th>Notes</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {data?.map((d) => (
              <tr key={d.domain}>
                <td>
                  <b>{d.domain}</b>
                </td>
                <td className="num">
                  <a href={`#/pages?domain=${encodeURIComponent(d.domain)}`}>{fmt.n(d.pages)}</a>
                </td>
                <td className="num">
                  <a href={`#/queue?domain=${encodeURIComponent(d.domain)}`}>{fmt.n(d.queued)}</a>
                </td>
                <td className="num">{fmt.n(d.fetched)}</td>
                <td className="num">{d.errors ? <span className="error-text">{fmt.n(d.errors)}</span> : 0}</td>
                <td className="num">
                  <Meter value={d.hour_n} max={settings?.domainMaxPerHour ?? 0} />
                </td>
                <td className="num">
                  <Meter value={d.day_n} max={settings?.domainMaxPerDay ?? 0} />
                </td>
                <td>{fmt.ago(d.last_fetch_at)}</td>
                <td>{fmt.until(d.next_fetch_at)}</td>
                <td className="small">
                  {d.paused_reason && <span className="pill pill-warning">⏸ {d.paused_reason}</span>}
                  {d.crawl_delay_ms ? <span className="muted"> crawl-delay {fmt.ms(d.crawl_delay_ms)}</span> : null}
                </td>
                <td>
                  <button className="btn small ghost" onClick={() => block(d.domain)} title={`Blacklist ${d.domain}`}>
                    Blacklist
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {data && !data.length && <p className="muted small">No domains yet. Start a crawl to load the seeds.</p>}
      </div>
    </section>
  )
}

function Meter({ value, max }: { value: number; max: number }) {
  const pct = max ? Math.min(100, (value / max) * 100) : 0
  return (
    <span className="meter" title={`${value} of ${max}`}>
      <span className="meter-text">
        {value}
        <span className="muted">/{max}</span>
      </span>
      <span className="meter-track">
        <span className={`meter-fill ${pct >= 100 ? 'full' : ''}`} style={{ width: `${pct}%` }} />
      </span>
    </span>
  )
}

// ---- pages ----------------------------------------------------------------------------------

export function PagesView({ params }: { params: URLSearchParams }) {
  const [q, setQ] = useState('')
  const domain = params.get('domain') ?? ''
  const selected = params.get('id')
  // Paging resets whenever the search or domain filter changes.
  const filterKey = `${q}
${domain}`
  const [paging, setPaging] = useState({ key: filterKey, offset: 0 })
  const offset = paging.key === filterKey ? paging.offset : 0
  const setOffset = (o: number) => setPaging({ key: filterKey, offset: o })
  const { data } = usePoll<{ total: number; rows: PageRow[] }>(
    `/api/pages?q=${encodeURIComponent(q)}&domain=${encodeURIComponent(domain)}&limit=50&offset=${offset}`,
    5000,
  )
  return (
    <div className={`pages-layout ${selected ? 'with-detail' : ''}`}>
      <section className="card">
        <h2>Pages {data && <span className="muted">({fmt.n(data.total)})</span>}</h2>
        <div className="toolbar">
          <input placeholder="Search title, URL, description…" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search pages" />
          {domain && (
            <button className="chip on" onClick={() => go('pages')}>
              ✓ {domain} ✕
            </button>
          )}
        </div>
        <ul className="page-list">
          {data?.rows.map((p) => (
            <li key={p.id} className={selected === p.id ? 'sel' : ''}>
              <a href={`#/pages?${new URLSearchParams({ ...(domain ? { domain } : {}), id: p.id })}`} className="page-item">
                <Img src={p.favicon} className="fav" />
                <div className="page-main">
                  <div className="page-title">{p.title || <span className="muted">(no title)</span>}</div>
                  <div className="url">{p.url}</div>
                  {p.description && <div className="page-desc">{p.description}</div>}
                  <div className="page-meta">
                    {p.noindex && <span className="pill pill-warning">noindex</span>}
                    <span>{fmt.n(p.word_count)} words</span>
                    <span>{fmt.n(p.links_out)} links</span>
                    <span>depth {p.depth}</span>
                    <span>{fmt.ago(p.fetched_at)}</span>
                    {p.tags.slice(0, 6).map((t) => (
                      <span key={t} className="tag">
                        {t}
                      </span>
                    ))}
                  </div>
                </div>
                {p.og_image && <Img src={p.og_image} className="og" />}
              </a>
            </li>
          ))}
        </ul>
        {data && data.total > 50 && (
          <div className="pager">
            <button className="btn small" disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - 50))}>
              ← Newer
            </button>
            <span className="muted small">
              {offset + 1}-{Math.min(data.total, offset + 50)} of {fmt.n(data.total)}
            </span>
            <button className="btn small" disabled={offset + 50 >= data.total} onClick={() => setOffset(offset + 50)}>
              Older →
            </button>
          </div>
        )}
      </section>
      {selected && <PageDetailView id={selected} onClose={() => go('pages', domain ? { domain } : {})} />}
    </div>
  )
}

function Img({ src, className }: { src: string | null; className: string }) {
  const [bad, setBad] = useState(false)
  if (!src || bad) return <span className={`${className} img-missing`} aria-hidden />
  return <img src={src} className={className} alt="" loading="lazy" referrerPolicy="no-referrer" onError={() => setBad(true)} />
}

function PageDetailView({ id, onClose }: { id: string; onClose: () => void }) {
  const [loaded, setLoaded] = useState<{ id: string; page?: PageDetail; err?: string } | null>(null)
  useEffect(() => {
    api<PageDetail>('GET', `/api/pages/${id}`).then(
      (page) => setLoaded({ id, page }),
      (e: Error) => setLoaded({ id, err: e.message }),
    )
  }, [id])
  const p = loaded?.id === id ? (loaded.page ?? null) : null
  const err = loaded?.id === id ? loaded.err : null
  if (err) return <section className="card detail">{err}</section>
  if (!p) return <section className="card detail muted">Loading…</section>
  const fields: [string, string | null | undefined][] = [
    ['URL', p.url],
    ['Canonical', p.canonical],
    ['Site name', p.site_name],
    ['OG title', p.og_title],
    ['OG type', p.og_type],
    ['OG image', p.og_image],
    ['Favicon', p.favicon],
    ['Language', p.lang],
    ['Author', p.author],
    ['Published', p.published_at],
    ['Modified', p.modified_at],
    ['JSON-LD types', p.jsonld_types.join(', ') || null],
    ['Content type', p.content_type],
    ['Size', `${fmt.n(p.bytes)} bytes in ${fmt.ms(p.fetch_ms)}`],
    ['Found via', p.source === 'seed' ? 'seed' : p.discovered_from_url],
  ]
  const internal = p.links.filter((l) => !l.external)
  const external = p.links.filter((l) => l.external)
  return (
    <section className="card detail" aria-label="Page detail">
      <div className="detail-head">
        <h2>{p.title || '(no title)'}</h2>
        <button className="btn small ghost" onClick={onClose} aria-label="Close detail">
          ✕
        </button>
      </div>
      {p.og_image && <Img src={p.og_image} className="og-large" />}
      {p.description && <p>{p.description}</p>}
      <dl className="fields">
        {fields
          .filter(([, v]) => v)
          .map(([k, v]) => (
            <div key={k}>
              <dt>{k}</dt>
              <dd className="url">{v}</dd>
            </div>
          ))}
      </dl>
      {p.tags.length > 0 && (
        <p>
          {p.tags.map((t) => (
            <span key={t} className="tag">
              {t}
            </span>
          ))}
        </p>
      )}
      {p.feeds.length > 0 && (
        <>
          <h3>Feeds</h3>
          <ul className="plain">
            {p.feeds.map((f) => (
              <li key={f.url} className="url">
                {f.title ?? f.type}: {f.url}
              </li>
            ))}
          </ul>
        </>
      )}
      {p.headings.length > 0 && (
        <>
          <h3>Headings</h3>
          <ul className="plain">
            {p.headings.map((h, i) => (
              <li key={i} style={{ paddingLeft: (h.level - 1) * 12 }}>
                <span className="muted">h{h.level}</span> {h.text}
              </li>
            ))}
          </ul>
        </>
      )}
      <h3>
        Body <span className="muted small">(first {fmt.n(Math.min(1024, p.word_count))} of {fmt.n(p.word_count)} words)</span>
      </h3>
      {p.noindex ? <p className="muted">Not stored: the page asks not to be indexed.</p> : <p className="body-text">{p.body}</p>}
      <h3>
        Links out <span className="muted small">({internal.length} internal, {external.length} external)</span>
      </h3>
      <ul className="plain links">
        {[...external, ...internal].slice(0, 200).map((l) => (
          <li key={l.to_url}>
            {l.external && <span className="tag">ext</span>}
            {l.nofollow && <span className="tag">nofollow</span>} <span className="url">{l.to_url}</span>{' '}
            {l.anchor && <span className="muted">"{l.anchor}"</span>}
          </li>
        ))}
      </ul>
      {p.inbound.length > 0 && (
        <>
          <h3>Linked from</h3>
          <ul className="plain links">
            {p.inbound.map((l) => (
              <li key={l.url}>
                <span className="url">{l.url}</span> {l.anchor && <span className="muted">"{l.anchor}"</span>}
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  )
}

// ---- queue ----------------------------------------------------------------------------------

const STATUSES = ['queued', 'fetching', 'done', 'error', 'skipped', 'blocked']

export function QueueView({ params }: { params: URLSearchParams }) {
  const [status, setStatus] = useState(params.get('status') ?? 'queued')
  const domain = params.get('domain') ?? ''
  const { data } = usePoll<QueueRow[]>(`/api/queue?status=${status}&domain=${encodeURIComponent(domain)}&limit=300`, 4000)
  const [seed, setSeed] = useState('')
  const [msg, setMsg] = useState<string | null>(null)

  const addSeed = async (e: FormEvent) => {
    e.preventDefault()
    try {
      const r = await api<{ added: boolean }>('POST', '/api/seeds', { url: seed })
      setMsg(r.added ? `Queued ${seed}` : `${seed} is already known`)
      setSeed('')
    } catch (err) {
      setMsg((err as Error).message)
    }
  }
  const reloadSeeds = async () => {
    const r = await api<{ added: number }>('POST', '/api/seeds/reload')
    setMsg(`Seed file reloaded, ${r.added} new URLs`)
  }

  return (
    <section className="card">
      <h2>Queue</h2>
      <div className="toolbar">
        <select value={status} onChange={(e) => setStatus(e.target.value)} aria-label="Status">
          {STATUSES.map((s) => (
            <option key={s}>{s}</option>
          ))}
        </select>
        {domain && (
          <button className="chip on" onClick={() => go('queue')}>
            ✓ {domain} ✕
          </button>
        )}
        <form onSubmit={addSeed} className="inline-form">
          <input placeholder="https://… add a seed URL" value={seed} onChange={(e) => setSeed(e.target.value)} aria-label="Seed URL" />
          <button className="btn small" disabled={!seed.trim()}>
            Add seed
          </button>
        </form>
        <button className="btn small ghost" onClick={reloadSeeds} title="Re-read docs/product-urls.json">
          Reload seed file
        </button>
        {msg && <span className="muted small">{msg}</span>}
      </div>
      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th>URL</th>
              <th>Domain</th>
              <th className="num">Depth</th>
              <th>Source</th>
              <th className="num">Tries</th>
              <th>HTTP</th>
              <th>Note</th>
              <th>{status === 'queued' ? 'Added' : 'Fetched'}</th>
            </tr>
          </thead>
          <tbody>
            {data?.map((r) => (
              <tr key={r.id}>
                <td className="url">{r.url}</td>
                <td>{r.domain}</td>
                <td className="num">{r.depth}</td>
                <td>{r.source}</td>
                <td className="num">{r.attempts}</td>
                <td>{r.http_status ?? ''}</td>
                <td className="small">
                  {r.last_error}
                  {r.not_before && new Date(r.not_before) > new Date() && <span className="muted"> (retry {fmt.until(r.not_before)})</span>}
                </td>
                <td>{fmt.ago(status === 'queued' ? r.added_at : r.fetched_at)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {data && !data.length && <p className="muted small">Nothing {status}.</p>}
      </div>
    </section>
  )
}

// ---- blacklist ------------------------------------------------------------------------------

export function BlacklistView({ version }: { version: number }) {
  const { data, reload } = usePoll<BlacklistEntry[]>('/api/blacklist', 10_000, [version])
  const [pattern, setPattern] = useState('')
  const [reason, setReason] = useState('')
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)
  const [q, setQ] = useState('')

  const add = async (e: FormEvent) => {
    e.preventDefault()
    try {
      const r = await api<{ entry: BlacklistEntry; blocked: number }>('POST', '/api/blacklist', { pattern, reason })
      setMsg({ ok: true, text: `Added ${r.entry.pattern}. ${r.blocked} queued URLs blocked.` })
      setPattern('')
      setReason('')
      reload()
    } catch (err) {
      setMsg({ ok: false, text: (err as Error).message })
    }
  }
  const remove = async (e: BlacklistEntry) => {
    await api('DELETE', `/api/blacklist/${e.id}`)
    setMsg({ ok: true, text: `Removed ${e.pattern}. URLs it already blocked stay blocked.` })
    reload()
  }
  const rows = (data ?? []).filter((e) => !q || e.pattern.includes(q.toLowerCase()) || (e.reason ?? '').toLowerCase().includes(q.toLowerCase()))

  return (
    <section className="card">
      <h2>Blacklist</h2>
      <p className="card-sub">
        Takes effect immediately: new links are filtered on discovery, queued URLs are blocked when you add an entry, and every
        request is checked once more before it is sent. <code>example.com</code> covers the domain and all subdomains;{' '}
        <code>example.com/tag/</code> covers URLs that start with that host and path.
      </p>
      <form className="toolbar" onSubmit={add}>
        <input placeholder="Pattern, e.g. spam.example or example.com/tag/" value={pattern} onChange={(e) => setPattern(e.target.value)} aria-label="Pattern" />
        <input placeholder="Reason (optional)" value={reason} onChange={(e) => setReason(e.target.value)} aria-label="Reason" />
        <button className="btn primary" disabled={!pattern.trim()}>
          Add
        </button>
        {msg && <span className={msg.ok ? 'ok-text' : 'error-text'}>{msg.text}</span>}
      </form>
      <div className="toolbar">
        <input placeholder="Filter list…" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Filter blacklist" />
      </div>
      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Pattern</th>
              <th>Reason</th>
              <th className="num">Hits</th>
              <th>Added</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {rows.map((e) => (
              <tr key={e.id}>
                <td>
                  <code>{e.pattern}</code>
                </td>
                <td>{e.reason}</td>
                <td className="num">{fmt.n(e.hits)}</td>
                <td>{fmt.ago(e.added_at)}</td>
                <td>
                  <button className="btn small ghost" onClick={() => remove(e)} aria-label={`Remove ${e.pattern}`}>
                    Remove
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  )
}

// ---- settings -------------------------------------------------------------------------------

const FIELDS: { key: keyof Settings; label: string; help: string; unit?: string }[] = [
  { key: 'concurrency', label: 'Concurrent requests', help: 'Across all domains. Never more than one per domain.' },
  { key: 'domainDelayMs', label: 'Delay per domain', help: 'Minimum gap between requests to one domain. robots.txt Crawl-delay can raise it.', unit: 'ms' },
  { key: 'domainMaxPerHour', label: 'Per domain, per hour', help: 'Rolling window. A capped domain is parked until its oldest request ages out.' },
  { key: 'domainMaxPerDay', label: 'Per domain, per day', help: 'Rolling 24 h window.' },
  { key: 'domainMaxTotal', label: 'Pages per domain, total', help: 'Keeps one big site from eating the crawl.' },
  { key: 'maxDepth', label: 'Max depth', help: 'Link hops from a seed.' },
  { key: 'maxLinksPerPage', label: 'Links queued per page', help: 'After dedupe and filtering. All links are still recorded.' },
  { key: 'maxFetchesPerRun', label: 'Requests per run', help: '0 = no limit. The run stops itself when reached.' },
  { key: 'requestTimeoutMs', label: 'Request timeout', help: '', unit: 'ms' },
  { key: 'maxBytes', label: 'Max page size', help: 'Larger bodies are truncated.', unit: 'bytes' },
  { key: 'maxRetries', label: 'Retries', help: 'For timeouts, 5xx and 429.' },
  { key: 'errorStreakPause', label: 'Errors before pausing a domain', help: 'Consecutive failures; the domain rests for an hour.' },
]

export function SettingsView({ settings }: { settings: Settings }) {
  const [draft, setDraft] = useState<Settings>(settings)
  const [msg, setMsg] = useState<string | null>(null)
  const dirty = JSON.stringify(draft) !== JSON.stringify(settings)
  const save = async (e: FormEvent) => {
    e.preventDefault()
    const saved = await api<Settings>('PUT', '/api/settings', draft)
    setDraft(saved)
    setMsg('Saved. The running crawl uses the new values from its next request.')
  }
  return (
    <section className="card">
      <h2>Settings</h2>
      <form onSubmit={save} className="settings">
        {FIELDS.map((f) => (
          <label key={f.key} className="field">
            <span className="field-label">{f.label}</span>
            <span className="field-input">
              <input
                type="number"
                value={draft[f.key] as number}
                onChange={(e) => setDraft({ ...draft, [f.key]: Number(e.target.value) })}
              />
              {f.unit && <span className="muted small">{f.unit}</span>}
            </span>
            {f.help && <span className="field-help">{f.help}</span>}
          </label>
        ))}
        <label className="field">
          <span className="field-label">User agent</span>
          <input value={draft.userAgent} onChange={(e) => setDraft({ ...draft, userAgent: e.target.value })} />
          <span className="field-help">Add a contact URL before crawling for real, e.g. YumonSearchBot/0.1 (+https://…/bot).</span>
        </label>
        <label className="check">
          <input type="checkbox" checked={draft.followExternal} onChange={(e) => setDraft({ ...draft, followExternal: e.target.checked })} />
          Follow links to other domains
        </label>
        <label className="check">
          <input type="checkbox" checked={draft.respectRobots} onChange={(e) => setDraft({ ...draft, respectRobots: e.target.checked })} />
          Respect robots.txt
        </label>
        <div className="toolbar">
          <button className="btn primary" disabled={!dirty}>
            Save
          </button>
          <button type="button" className="btn ghost" disabled={!dirty} onClick={() => setDraft(settings)}>
            Reset
          </button>
          {msg && <span className="ok-text">{msg}</span>}
        </div>
      </form>
    </section>
  )
}
