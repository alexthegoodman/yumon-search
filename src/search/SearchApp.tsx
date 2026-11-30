import { Fragment, useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from 'react'
import { PAGE_SIZE, chat, search, yumonInfo, type Hit, type SearchResult, type Turn, type YumonInfo } from './client.ts'

interface ChatTurn {
  id: number
  human: string
  yumon: string
  state: 'waiting' | 'streaming' | 'done' | 'error'
  error?: string
  msPerToken?: number
}

/** The last finished search stays on screen (dimmed) while the next one loads. */
interface Results {
  data: SearchResult | null
  /** Bumped per finished search; remounts the sheet so sorting and selection reset. */
  version: number
  loading: string | null
  error: string | null
}

type SortKey = 'score' | 'title' | 'domain' | 'word_count' | 'fetched_at'

const readQuery = () => new URLSearchParams(location.search).get('q')?.trim() ?? ''
let turnIds = 0

export default function SearchApp() {
  const [input, setInput] = useState(readQuery)
  const [query, setQuery] = useState('')
  const [offset, setOffset] = useState(0)
  const [results, setResults] = useState<Results>({ data: null, version: 0, loading: null, error: null })
  const [turns, setTurns] = useState<ChatTurn[]>([])
  const searchAbort = useRef<AbortController | null>(null)
  const chatAbort = useRef<AbortController | null>(null)
  const box = useRef<HTMLInputElement>(null)
  const yumon = useYumon()

  function runSearch(q: string, from: number) {
    searchAbort.current?.abort()
    const ac = (searchAbort.current = new AbortController())
    setResults((r) => ({ ...r, loading: q, error: null }))
    search(q, from, ac.signal).then(
      (data) => {
        setOffset(from)
        setResults((r) => ({ data, version: r.version + 1, loading: null, error: null }))
      },
      (e: Error) => !ac.signal.aborted && setResults((r) => ({ ...r, loading: null, error: e.message })),
    )
  }

  function say(message: string, memories: Turn[]) {
    chatAbort.current?.abort()
    const ac = (chatAbort.current = new AbortController())
    const id = ++turnIds
    const patch = (p: Partial<ChatTurn>) => setTurns((ts) => ts.map((t) => (t.id === id ? { ...t, ...p } : t)))
    setTurns((ts) => [...ts, { id, human: message, yumon: '', state: 'waiting' }])
    chat(message, memories, (text) => patch({ yumon: text, state: 'streaming' }), ac.signal).then(
      (done) => patch({ yumon: done.text, state: 'done', msPerToken: done.msPerToken }),
      (e: Error) => patch(ac.signal.aborted ? { state: 'done' } : { state: 'error', error: e.message }),
    )
  }

  /** A search is a new search and a new chat, opened with the query. */
  function submit(q: string, push = true) {
    q = q.trim()
    if (!q) return
    if (push && q !== readQuery()) history.pushState(null, '', `?q=${encodeURIComponent(q)}`)
    setInput(q)
    setQuery(q)
    runSearch(q, 0)
    chatAbort.current?.abort()
    setTurns([])
    say(q, [])
  }

  // Open with ?q= and follow back/forward.
  useEffect(() => {
    const q = readQuery()
    if (q) submit(q, false)
    const onPop = () => {
      const q = readQuery()
      if (q) submit(q, false)
    }
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key === '/' && document.activeElement?.tagName !== 'INPUT' && document.activeElement?.tagName !== 'TEXTAREA') {
        e.preventDefault()
        box.current?.focus()
        box.current?.select()
      }
    }
    addEventListener('popstate', onPop)
    addEventListener('keydown', onKey)
    return () => {
      removeEventListener('popstate', onPop)
      removeEventListener('keydown', onKey)
      searchAbort.current?.abort()
      chatAbort.current?.abort()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const onSubmit = (e: FormEvent) => {
    e.preventDefault()
    submit(input)
  }

  return (
    <div className="ys">
      <header className="ys-top">
        <a className="ys-brand" href="/" aria-label="Yumon Search home">
          <span className="ys-mark" aria-hidden>
            ◎
          </span>
          yumon<span className="ys-brand-dim">search</span>
        </a>
        <form className="ys-form ys-search" role="search" onSubmit={onSubmit}>
          <input
            ref={box}
            className="ys-input"
            type="search"
            name="q"
            aria-label="Search"
            placeholder="Search the index"
            autoComplete="off"
            spellCheck={false}
            value={input}
            onChange={(e) => setInput(e.target.value)}
            autoFocus
          />
          <button className="ys-go" type="submit" disabled={!input.trim()}>
            Search
          </button>
        </form>
        <YumonStatus info={yumon} />
      </header>

      <main className="ys-body">
        <ChatPane turns={turns} query={query} yumon={yumon} onSend={(m) => say(m, turns.filter((t) => t.state === 'done' && t.yumon).map(({ human, yumon }) => ({ human, yumon })))} onStop={() => chatAbort.current?.abort()} />
        <ResultsPane key={results.version} results={results} offset={offset} onPage={(from) => query && runSearch(query, from)} />
      </main>
    </div>
  )
}

// ---- Yumon status -----------------------------------------------------------------------------

function useYumon(): YumonInfo | null {
  const [info, setInfo] = useState<YumonInfo | null>(null)
  useEffect(() => {
    let alive = true
    let timer: ReturnType<typeof setTimeout>
    const load = () =>
      yumonInfo()
        .then((i) => {
          if (!alive) return
          setInfo(i)
          if (i.status === 'loading') timer = setTimeout(load, 1500)
        })
        .catch(() => alive && (timer = setTimeout(load, 5000)))
    load()
    return () => {
      alive = false
      clearTimeout(timer)
    }
  }, [])
  return info
}

function YumonStatus({ info }: { info: YumonInfo | null }) {
  const st = info?.status ?? 'offline'
  const label = { ready: 'ready', loading: 'loading', off: 'off', error: 'error', offline: 'offline' }[st]
  return (
    <div className={`ys-status ys-status-${st}`} data-testid="yumon-status" title={info?.error ?? info?.adapter ?? ''}>
      <span className="ys-dot" aria-hidden />
      yumon {label}
      {info?.status === 'ready' && (
        <span className="ys-dim">
          {' '}
          · {/int\d+/.exec(info.weights)?.[0] ?? info.weights} {info.backend}
        </span>
      )}
    </div>
  )
}

// ---- chat -------------------------------------------------------------------------------------

function ChatPane({ turns, query, yumon, onSend, onStop }: { turns: ChatTurn[]; query: string; yumon: YumonInfo | null; onSend: (m: string) => void; onStop: () => void }) {
  const [draft, setDraft] = useState('')
  const log = useRef<HTMLDivElement>(null)
  const busy = turns.some((t) => t.state === 'waiting' || t.state === 'streaming')
  const last = turns.at(-1)

  useEffect(() => {
    const el = log.current
    if (el) el.scrollTop = el.scrollHeight
  }, [turns])

  const send = () => {
    const m = draft.trim()
    if (!m || busy) return
    setDraft('')
    onSend(m)
  }
  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault()
      send()
    }
  }

  return (
    <section className="ys-pane ys-chat" aria-label="Chat">
      <div className="ys-pane-head">
        <span>Chat</span>
        {query && <span className="ys-dim ys-ellipsis">on “{query}”</span>}
      </div>
      <div className="ys-log" ref={log} data-testid="chat-log" aria-live="polite">
        {!turns.length && (
          <p className="ys-empty">{yumon && yumon.status !== 'ready' && yumon.status !== 'loading' ? 'Yumon is unavailable on this server.' : 'Each search starts a new chat with Yumon.'}</p>
        )}
        {turns.map((t) => (
          <div key={t.id} className="ys-turn">
            <div className="ys-msg ys-human">{t.human}</div>
            <div className={`ys-msg ys-yumon ys-${t.state}`} data-testid="yumon-reply">
              <span className="ys-who">yumon</span>
              {t.state === 'error' ? (
                <span className="ys-error">{t.error}</span>
              ) : (
                <>
                  {t.yumon || (t.state === 'done' ? <span className="ys-dim">(stopped)</span> : <span className="ys-dim">thinking…</span>)}
                  {(t.state === 'streaming' || t.state === 'waiting') && <span className="ys-caret" aria-hidden />}
                </>
              )}
              {t.state === 'done' && t.msPerToken != null && t === last && <span className="ys-meta">{t.msPerToken.toFixed(0)} ms/token</span>}
            </div>
          </div>
        ))}
      </div>
      <div className="ys-composer">
        <textarea
          rows={1}
          aria-label="Message Yumon"
          placeholder={query ? 'Reply to Yumon' : 'Search first, then chat'}
          value={draft}
          disabled={!query}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={onKey}
        />
        {busy ? (
          <button type="button" className="ys-btn" onClick={onStop}>
            Stop
          </button>
        ) : (
          <button type="button" className="ys-btn" onClick={send} disabled={!draft.trim() || !query}>
            Send
          </button>
        )}
      </div>
    </section>
  )
}

// ---- results sheet ----------------------------------------------------------------------------

const COLUMNS: { key: SortKey | null; label: string; cls: string }[] = [
  { key: null, label: '#', cls: 'c-n' },
  { key: 'title', label: 'Title', cls: 'c-title' },
  { key: 'domain', label: 'Domain', cls: 'c-domain' },
  { key: null, label: 'Snippet', cls: 'c-snip' },
  { key: null, label: 'Tags', cls: 'c-tags' },
  { key: 'word_count', label: 'Words', cls: 'c-num' },
  { key: 'fetched_at', label: 'Crawled', cls: 'c-date' },
  { key: 'score', label: 'Score', cls: 'c-num' },
]

function ResultsPane({ results, offset, onPage }: { results: Results; offset: number; onPage: (from: number) => void }) {
  const [sort, setSort] = useState<{ key: SortKey; desc: boolean }>({ key: 'score', desc: true })
  const [selected, setSelected] = useState<string | null>(null)
  /** Domains whose stack is open. */
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set())
  const { data, loading, error } = results

  const rows = data ? sorted(data.rows, sort.key, sort.desc) : []
  const clickSort = (key: SortKey) =>
    setSort((s) => (s.key === key ? { key, desc: !s.desc } : { key, desc: key === 'score' || key === 'word_count' || key === 'fetched_at' }))

  return (
    <section className="ys-pane ys-results" aria-label="Results">
      <div className="ys-pane-head">
        <span data-testid="results-summary">
          {!data && !loading && !error && 'Results'}
          {loading && <>Searching “{loading}”…</>}
          {error && <span className="ys-error">Search failed: {error}</span>}
          {data && !loading && !error && (
            <>
              {data.total.toLocaleString()} result{data.total === 1 ? '' : 's'} for “{data.q}”<span className="ys-dim"> · {data.ms} ms</span>
            </>
          )}
        </span>
        {data && !loading && data.total > PAGE_SIZE && (
          <span className="ys-pager">
            <span className="ys-dim">
              {offset + 1}-{Math.min(offset + PAGE_SIZE, data.total)}
            </span>
            <button className="ys-btn ys-btn-sm" disabled={offset === 0} onClick={() => onPage(Math.max(0, offset - PAGE_SIZE))} aria-label="Previous page">
              ‹
            </button>
            <button className="ys-btn ys-btn-sm" disabled={offset + PAGE_SIZE >= data.total} onClick={() => onPage(offset + PAGE_SIZE)} aria-label="Next page">
              ›
            </button>
          </span>
        )}
      </div>
      <div className={`ys-sheet-wrap${loading ? ' ys-loading' : ''}`}>
        {!data ? (
          <p className="ys-empty">{loading ? '' : 'Type a query and press Enter.'}</p>
        ) : !data.rows.length ? (
          <p className="ys-empty">Nothing in the index matches “{data.q}”.</p>
        ) : (
          <table className="ys-sheet" data-testid="results">
            <colgroup>
              {COLUMNS.map((c) => (
                <col key={c.label} className={c.cls} />
              ))}
            </colgroup>
            <thead>
              <tr>
                {COLUMNS.map((c) => (
                  <th key={c.label} className={c.cls} aria-sort={c.key && sort.key === c.key ? (sort.desc ? 'descending' : 'ascending') : undefined}>
                    {c.key ? (
                      <button onClick={() => clickSort(c.key!)}>
                        {c.label}
                        <span className="ys-arrow" aria-hidden>
                          {sort.key === c.key ? (sort.desc ? '▾' : '▴') : ''}
                        </span>
                      </button>
                    ) : (
                      c.label
                    )}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {stacks(rows).map(([head, ...rest]) => {
                const open = expanded.has(head.domain)
                const toggle = rest.length ? () => setExpanded((e) => toggled(e, head.domain)) : undefined
                return (
                  <Fragment key={head.id}>
                    <Row hit={head} n={offset + data.rows.indexOf(head) + 1} selected={selected === head.id} onSelect={setSelected} stack={toggle && { size: rest.length, open, toggle }} />
                    {open && rest.map((r) => <Row key={r.id} hit={r} n={offset + data.rows.indexOf(r) + 1} selected={selected === r.id} onSelect={setSelected} child />)}
                  </Fragment>
                )
              })}
            </tbody>
          </table>
        )}
      </div>
    </section>
  )
}

/** Groups rows by domain in order of each domain's first row; the first row heads the stack. */
function stacks(rows: Hit[]): Hit[][] {
  const by = new Map<string, Hit[]>()
  for (const r of rows) {
    const stack = by.get(r.domain)
    if (stack) stack.push(r)
    else by.set(r.domain, [r])
  }
  return [...by.values()]
}

function toggled(set: Set<string>, key: string): Set<string> {
  const next = new Set(set)
  if (!next.delete(key)) next.add(key)
  return next
}

interface StackToggle {
  size: number
  open: boolean
  toggle: () => void
}

function Row({ hit: r, n, selected, onSelect, stack, child }: { hit: Hit; n: number; selected: boolean; onSelect: (id: string) => void; stack?: StackToggle; child?: boolean }) {
  const cls = [selected && 'ys-sel', stack && 'ys-stack', stack?.open && 'ys-open', child && 'ys-child'].filter(Boolean).join(' ')
  const onKey = (e: KeyboardEvent<HTMLButtonElement>) => {
    if ((e.key === 'ArrowRight' && !stack!.open) || (e.key === 'ArrowLeft' && stack!.open)) {
      e.preventDefault()
      stack!.toggle()
    }
  }
  return (
    <tr className={cls} onClick={() => onSelect(r.id)}>
      <td className="c-n">{n}</td>
      <td className="c-title">
        <div className="ys-titlecell">
          <Thumb hit={r} />
          <div className="ys-ellipsis">
            <a href={r.url} target="_blank" rel="noopener noreferrer" title={r.title ?? r.url}>
              {r.title || r.url}
            </a>
            <div className="ys-url ys-ellipsis" title={r.url}>
              {r.url.replace(/^https?:\/\//, '')}
            </div>
          </div>
        </div>
      </td>
      <td className="c-domain" title={r.domain}>
        <div className="ys-domaincell">
          <span className="ys-ellipsis">{child ? <span className="ys-dim">↳ {r.domain}</span> : r.domain}</span>
          {stack && (
            <button
              type="button"
              className="ys-stack-btn"
              aria-expanded={stack.open}
              aria-label={`${stack.open ? 'Close' : 'Open'} ${stack.size} more from ${r.domain}`}
              onClick={(e) => {
                e.stopPropagation()
                stack.toggle()
              }}
              onKeyDown={onKey}
            >
              <span className="ys-chev" aria-hidden>
                ▸
              </span>
              +{stack.size}
            </button>
          )}
        </div>
      </td>
      <td className="c-snip">
        <Snippet text={r.snippet || r.description || ''} />
      </td>
      <td className="c-tags ys-ellipsis" title={r.tags.join(', ')}>
        {r.tags.slice(0, 4).map((t) => (
          <span key={t} className="ys-tag">
            {t}
          </span>
        ))}
      </td>
      <td className="c-num">{r.word_count?.toLocaleString() ?? '-'}</td>
      <td className="c-date" title={new Date(r.fetched_at).toLocaleString()}>
        {new Date(r.fetched_at).toLocaleDateString([], { month: 'short', day: 'numeric' })}
      </td>
      <td className="c-num">{r.score.toFixed(3)}</td>
    </tr>
  )
}

function sorted(rows: Hit[], key: SortKey, desc: boolean): Hit[] {
  if (key === 'score' && desc) return rows
  const val = (h: Hit) => (key === 'title' ? (h.title || h.url).toLowerCase() : key === 'fetched_at' ? Date.parse(h.fetched_at) : h[key])
  return [...rows].sort((a, b) => {
    const x = val(a)
    const y = val(b)
    return (x < y ? -1 : x > y ? 1 : 0) * (desc ? -1 : 1)
  })
}

/** OG image, else the favicon, else the domain's first letter. */
function Thumb({ hit }: { hit: Hit }) {
  const [step, setStep] = useState(hit.og_image ? 0 : hit.favicon ? 1 : 2)
  const next = () => setStep((s) => (s === 0 && hit.favicon ? 1 : 2))
  return (
    <span className={`ys-thumb${step === 0 ? '' : ' ys-thumb-fallback'}`} aria-hidden>
      {step === 0 && <img src={hit.og_image!} alt="" loading="lazy" decoding="async" referrerPolicy="no-referrer" onError={next} />}
      {step === 1 && <img className="ys-fav" src={hit.favicon!} alt="" loading="lazy" referrerPolicy="no-referrer" onError={next} />}
      {step === 2 && hit.domain.replace(/^www\./, '')[0]?.toUpperCase()}
    </span>
  )
}

function Snippet({ text }: { text: string }) {
  const parts = text.split(/«|»/)
  return (
    <span className="ys-snip" title={text.replace(/«|»/g, '')}>
      {parts.map((p, i) => (i % 2 ? <mark key={i}>{p}</mark> : p))}
    </span>
  )
}
