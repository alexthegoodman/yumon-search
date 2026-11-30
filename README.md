# Yumon Search

A polite web crawler seeded from `docs/product-urls.json`, with a React monitor that starts and
watches crawls in the browser.

## Run it

```sh
npm install
npm run crawler   # API + crawler on http://127.0.0.1:8787 (PGlite database in data/pglite)
npm run dev       # monitor on http://localhost:5173, proxies /api to the crawler
```

Or `npm run build && npm start` to serve the built monitor from the crawler on :8787.
Click **Start crawl** in the monitor. Seeds are each entry's `url` and `repo`.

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
| `GET /api/pages?q=&domain=` · `GET /api/pages/:id` | detail includes links out and in |
| `GET/POST /api/blacklist` · `DELETE /api/blacklist/:id` | |
| `POST /api/seeds {url}` · `POST /api/seeds/reload` | |

## Tests

```sh
npm test                           # tests/crawler.feature: politeness, extraction, robots, blacklist
npm run build && npm run test:ui   # tests/monitor.feature: the monitor in Chrome, screenshots in test-output/
```

Both run against mock sites on 127.0.0.2-4; no real site is contacted.
