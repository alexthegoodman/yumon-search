// Search + chat calls for the search page. Both take an AbortSignal: a new search cancels the
// previous search request and the previous chat turn.

export interface Hit {
  id: string
  url: string
  domain: string
  title: string | null
  description: string | null
  og_image: string | null
  favicon: string | null
  site_name: string | null
  tags: string[]
  lang: string | null
  word_count: number
  fetched_at: string
  score: number
  /** Description + body excerpt, matches wrapped in « ». */
  snippet: string
}

export interface SearchResult {
  q: string
  total: number
  ms: number
  rows: Hit[]
}

export interface YumonInfo {
  status: 'off' | 'loading' | 'ready' | 'error'
  error: string | null
  model: string
  weights: string
  backend: string | null
  adapter: string | null
  waiting: number
}

export interface Turn {
  human: string
  yumon: string
}

export interface ChatDone {
  text: string
  tokens: number
  msPerToken: number
  memories: number
}

async function json<T>(res: Response): Promise<T> {
  const body = await res.json().catch(() => ({ error: `HTTP ${res.status}` }))
  if (!res.ok) throw new Error(body.error ?? `HTTP ${res.status}`)
  return body as T
}

export const PAGE_SIZE = 50

export async function search(q: string, offset: number, signal: AbortSignal): Promise<SearchResult> {
  const p = new URLSearchParams({ q, limit: String(PAGE_SIZE), offset: String(offset) })
  return json(await fetch(`/api/search?${p}`, { signal }))
}

export async function yumonInfo(): Promise<YumonInfo> {
  return json(await fetch('/api/yumon'))
}

/**
 * One chat turn over POST /api/yumon/chat/stream. `onText` gets the whole cleaned reply so far
 * (not a delta). Resolves with the final reply; rejects on HTTP errors and `error` events.
 */
export async function chat(message: string, memories: Turn[], onText: (text: string) => void, signal: AbortSignal): Promise<ChatDone> {
  const res = await fetch('/api/yumon/chat/stream', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ message, memories }),
    signal,
  })
  if (!res.ok || !res.body) return json(res)
  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader()
  let buf = ''
  for (;;) {
    const { value, done } = await reader.read()
    if (done) throw new Error('the reply stream ended early')
    buf += value
    let cut: number
    while ((cut = buf.indexOf('\n\n')) >= 0) {
      const block = buf.slice(0, cut)
      buf = buf.slice(cut + 2)
      const event = /^event: (.*)$/m.exec(block)?.[1]
      const data = /^data: (.*)$/m.exec(block)?.[1]
      if (!event || data === undefined) continue
      const body = JSON.parse(data)
      if (event === 'text') onText(body.text)
      else if (event === 'done') return body
      else if (event === 'error') throw new Error(body.error)
    }
  }
}
