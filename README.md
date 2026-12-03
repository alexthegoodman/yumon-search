# Yumon Search

A polite web crawler seeded from `docs/product-urls.json`, a search page over what it stored (with
Yumon chat beside the results), and a React monitor that starts and watches crawls in the browser.

## Run it

```sh
npm install
npm run crawler   # API + crawler on http://127.0.0.1:8787 (PGlite database in data/pglite)
npm run dev       # search on http://localhost:5173, monitor on /monitor, proxies /api to the crawler
```

Or `npm run build && npm start` to serve both from the crawler on :8787 (search at `/`, monitor at
`/monitor`). Click **Start crawl** in the monitor.

## Search page

`src/search/`: search bar on top, Yumon chat in the left third, results sheet in the right two
thirds (small OG image left of the title, falling back to the favicon, then the domain's letter;
sortable columns, 50 per page). Searches run only on Enter or the button; each one starts a new
search and a new chat opened with the query. Follow-ups send earlier turns as `memories`. `?q=`
is in the URL, `/` focuses the search bar. Seeds are each entry's `url` and `repo`.

## Yumon chat

The server also hosts Yumon (`yumon-shinebird-maxfly`, 10.4M params) quantized to int8 by
Hyperfield, on its WebGPU backend through Dawn (npm `webgpu`), so chat needs nothing on the client.

```sh
npm run link:yumon   # copies config/tokenizer/model-int8.safetensors (12.1 MB) into models/ (gitignored)
```

Making the weights: yumon-pet `cargo run --release --bin export_dec_safetensors -- <run dir>
../hyperfield/public/models/yumon-shinebird-maxfly`, then hyperfield `npm run quantize:yumon --
public/models/yumon-shinebird-maxfly`.

Loads in the background at server start (~0.9 s). `YUMON=off` skips it, `YUMON_BACKEND=cpu` uses
the CPU backend, `YUMON_MODEL_DIR` points elsewhere. No fallback: if Dawn finds no adapter the
status is `error` and chat returns 503. Turns run one at a time, in arrival order.

Measured on Intel UHD 770 (Dawn D3D12): 31-36 ms/token, int8 greedy replies identical to the Burn
f32 export on its 4 reference prompts, max logit error 0.21 vs f32.

## Database

Postgres SQL either way (`server/schema.sql`, applied on every start):

- no `DATABASE_URL`: embedded [PGlite](https://pglite.dev) in `data/pglite` (`PGLITE_DIR` to move it)
- `DATABASE_URL=postgres://...`: node-postgres against a real server (deploy)

Tables: `urls` (frontier + status), `pages` (extracted records), `links` (link graph),
`domains` (politeness state), `fetches` (every request, used for rate limits and charts),
`robots`, `blacklist`, `runs`, `settings`.

## What is stored per page

Title, meta description, first 1024 words of body text (`<main>`/`<article>`, else `<body>`
minus nav/header/footer/aside) plus total word count, canonical, language, OG image/title/type,
site name, favicon (largest declared icon, else `/favicon.ico`), tags (meta keywords,
`article:tag`, JSON-LD keywords), author, published/modified dates, h1-h3 headings, RSS/Atom
feeds, JSON-LD types, all meta tags, noindex flag, content hash, size, fetch time, and every
outbound link with anchor text, nofollow and internal/external.

## Politeness

All limits are per registrable domain (eTLD+1 via `tldts`), editable live in Settings:

- one request in flight per domain; `domainDelayMs` (default 10 s) between requests, raised by
  robots.txt `Crawl-delay`; the robots.txt fetch counts as a request
- rolling caps per domain: 40/hour, 300/day, 1000 pages total; a capped domain is parked until
  its oldest request leaves the window
- domains take turns: shallowest queued URL first, then least recently fetched
- robots.txt (RFC 9309: 4xx = allow all, 5xx/unreachable = wait an hour), meta robots and
  `X-Robots-Tag` noindex/nofollow, `rel=nofollow` links are not followed
- 429/503 back the domain off (`Retry-After` honoured); 5 errors in a row pause it an hour
- redirects are queued, not followed inline, so the target pays its own domain's budget
- skipped before fetching: file extensions (pdf, images, archives...), very long URLs/queries,
  repeating paths

Set a contact URL in the user agent (Settings) before crawling for real.

## Blacklist

Editable in the monitor; applies immediately. `example.com` = domain and subdomains;
`example.com/tag/` = URLs starting with that host + path. Adding an entry blocks matching queued
URLs; every link is also checked at discovery and every request before it is sent. Share/tracker
endpoints are pre-loaded into an empty blacklist.

## API

| | |
|---|---|
| `GET /api/events` | SSE: `hello`, `state`, `stats` (2 s), `log`, `fetch`, `page`, `blacklist` |
| `GET /api/state` · `POST /api/crawl/{start,pause,resume,stop}` | crawl control |
| `PUT /api/settings` | partial update, clamped |
| `GET /api/stats` · `GET /api/timeline?minutes=` | totals, requests per bucket by outcome |
| `GET /api/domains?q=&sort=` · `GET /api/queue?status=&domain=` | |
| `GET /api/search?q=&limit=&offset=` | ranked full-text (`websearch_to_tsquery` over a weighted `pages.search` tsvector, GIN) plus title/URL substring; noindex pages left out; `snippet` marks matches with « » |
| `GET /api/pages?q=&domain=` · `GET /api/pages/:id` | detail includes links out and in |
| `GET/POST /api/blacklist` · `DELETE /api/blacklist/:id` | |
| `POST /api/seeds {url}` · `POST /api/seeds/reload` | |
| `GET /api/yumon` | status (`off`/`loading`/`ready`/`error`), backend, adapter, sizes, queue |
| `POST /api/yumon/chat {message, memories?, temperature?, topK?, maxTokens?, seed?}` | one reply as JSON; `memories` = earlier `{human, yumon}` turns, packed newest-first into the 512-token context |
| `POST /api/yumon/chat/stream` | same body, SSE: `text` {text} as it grows, then `done` (the reply) or `error` |

## Tests

```sh
npm test                           # tests/crawler.feature: politeness, extraction, robots, blacklist
npm run build && npm run test:ui   # tests/monitor.feature: the monitor in Chrome, screenshots in test-output/
npm run build && npm run test:search  # tests/search.feature: search page + Yumon chat in Chrome (needs link:yumon + a GPU)
npm run test:yumon                 # tests/yumon.feature: int8 vs f32 logits on Dawn, chat API (needs link:yumon + a GPU)
npm run test:asset                 # tests/asset-view.feature: Studio's 3D view vs a dataset's grammar + samples, no server/model
                                   #   ASSET_DATA=<dir with units.jsonl + grammar.json> (default ../yumon-pet/training-cache/gherkin-3d-v3)
```

Both run against mock sites on 127.0.0.2-4; no real site is contacted.
