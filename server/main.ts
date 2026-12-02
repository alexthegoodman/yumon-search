// Crawler + search API and SSE for the UIs. In dev, Vite proxies /api here; after `npm run build`
// this server also serves dist/ (search page at /, monitor at /monitor) so one process is enough.
//   npm run crawler          (PORT=8787, DATABASE_URL unset = PGlite in data/pglite)
import fs from "node:fs/promises";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { openDb } from "./db.ts";
import { Bus } from "./events.ts";
import { Crawler } from "./crawler.ts";
import * as Q from "./queries.ts";
import { StudioService, parseRun } from "./studio/service.ts";
import { YumonService, parseChat } from "./yumon/service.ts";

const PORT = Number(process.env.PORT ?? 8787);
const HOST = process.env.HOST ?? "127.0.0.1";
const DIST = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "dist");

const db = await openDb();
const bus = new Bus();
const crawler = new Crawler(db, bus);
await crawler.init();
bus.log("info", `database: ${db.driver}`);
const yumon = new YumonService((level, msg) => bus.log(level, msg));
if (process.env.YUMON !== "off") void yumon.load();
const studio = new StudioService((level, msg) => bus.log(level, msg));

type Handler = (req: http.IncomingMessage, url: URL, body: any) => Promise<unknown>;
const routes: [string, RegExp, Handler][] = [];
const route = (method: string, pattern: string, h: Handler) =>
  routes.push([method, new RegExp("^" + pattern.replace(/:(\w+)/g, "(?<$1>[^/]+)") + "$"), h]);
const param = (url: URL, k: string, d = "") => url.searchParams.get(k) ?? d;
const int = (url: URL, k: string, d: number, max: number) => Math.min(max, Math.max(0, Number(url.searchParams.get(k) ?? d) || 0));

route("GET", "/api/state", async () => crawler.status());
route("POST", "/api/crawl/start", async () => (await crawler.start(), crawler.status()));
route("POST", "/api/crawl/pause", async () => (crawler.pause(), crawler.status()));
route("POST", "/api/crawl/resume", async () => (crawler.resume(), crawler.status()));
route("POST", "/api/crawl/stop", async () => (await crawler.stop(), crawler.status()));
route("PUT", "/api/settings", async (_r, _u, body) => crawler.updateSettings(body ?? {}));

route("GET", "/api/stats", async () => Q.stats(db));
route("GET", "/api/timeline", async (_r, u) => Q.timeline(db, int(u, "minutes", 60, 1440) || 60));
route("GET", "/api/domains", async (_r, u) => Q.domains(db, param(u, "q"), param(u, "sort", "queued"), int(u, "limit", 200, 2000)));
route("GET", "/api/pages", async (_r, u) => Q.pages(db, param(u, "q"), param(u, "domain"), int(u, "limit", 50, 500), int(u, "offset", 0, 1e9)));
route("GET", "/api/search", async (_r, u) => Q.search(db, param(u, "q"), int(u, "limit", 50, 200) || 50, int(u, "offset", 0, 1e6)));
route("GET", "/api/pages/:id", async (req) => {
  const p = await Q.page(db, (req as any).params.id);
  if (!p) throw Object.assign(new Error("no such page"), { status: 404 });
  return p;
});
route("GET", "/api/queue", async (_r, u) => Q.queue(db, param(u, "status", "queued"), param(u, "domain"), int(u, "limit", 100, 1000)));
route("GET", "/api/runs", async () => Q.runs(db));
route("GET", "/api/log", async () => bus.recent());

route("GET", "/api/blacklist", async () => crawler.blacklist.entries);
route("POST", "/api/blacklist", async (_r, _u, body) => {
  const { entry, blocked } = await crawler.blacklist.add(String(body?.pattern ?? ""), body?.reason ? String(body.reason) : null);
  bus.log("info", `blacklisted ${entry.pattern}${blocked ? `, ${blocked} queued URLs blocked` : ""}`);
  bus.send("blacklist", { entries: crawler.blacklist.entries });
  return { entry, blocked };
});
route("DELETE", "/api/blacklist/:id", async (req) => {
  const id = Number((req as any).params.id);
  const e = crawler.blacklist.entries.find((x) => x.id === id);
  await crawler.blacklist.remove(id);
  if (e) bus.log("info", `removed ${e.pattern} from the blacklist (already blocked URLs stay blocked)`);
  bus.send("blacklist", { entries: crawler.blacklist.entries });
  return { ok: true };
});

route("POST", "/api/seeds", async (_r, _u, body) => {
  const added = await crawler.addSeed(String(body?.url ?? ""));
  bus.log("info", added ? `seed added: ${body.url}` : `seed already known: ${body.url}`);
  return { added };
});
route("POST", "/api/seeds/reload", async () => {
  const added = await crawler.seedFromFile();
  bus.log("info", `reloaded seed file, ${added} new URLs`);
  return { added };
});

route("GET", "/api/yumon", async () => yumon.info());
route("POST", "/api/yumon/chat", async (_r, _u, body) => yumon.chat(parseChat(body)));

route("GET", "/api/studio", async () => studio.info());
route("GET", "/api/studio/grammar", async () => studio.grammar());
route("POST", "/api/studio/run", async (_r, _u, body) => studio.run(parseRun(body)));

/**
 * POST /api/yumon/chat/stream and /api/studio/run/stream: SSE `text` {text} as the output grows,
 * then `done` (the result) or `error`.
 */
async function stream<T>(req: http.IncomingMessage, res: http.ServerResponse, parse: (body: any) => T, run: (input: T, onText: (text: string) => void, signal: AbortSignal) => Promise<unknown>) {
  let raw = "";
  for await (const chunk of req) raw += chunk;
  let input: T;
  try {
    input = parse(raw ? JSON.parse(raw) : undefined);
  } catch (err: any) {
    res.writeHead(400, { "content-type": "application/json" });
    return res.end(JSON.stringify({ error: err?.message ?? String(err) }));
  }
  const closed = new AbortController();
  res.on("close", () => closed.abort());
  res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive" });
  const send = (event: string, data: unknown) => res.write(`event: ${event}
data: ${JSON.stringify(data)}

`);
  try {
    send("done", await run(input, (text) => send("text", { text }), closed.signal));
  } catch (err: any) {
    send("error", { error: err?.message ?? String(err), status: err?.status ?? 500 });
  }
  res.end();
}

// ---- SSE ------------------------------------------------------------------------------------

const clients = new Set<http.ServerResponse>();
bus.on("event", (e) => {
  const data = `data: ${JSON.stringify(e)}\n\n`;
  for (const res of clients) res.write(data);
});
setInterval(async () => {
  if (!clients.size) return;
  try {
    bus.send("stats", { stats: await Q.stats(db), status: crawler.status() });
  } catch (err) {
    console.error("stats", err);
  }
}, 2000).unref();

function sse(req: http.IncomingMessage, res: http.ServerResponse) {
  res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive" });
  res.write(`data: ${JSON.stringify({ type: "hello", status: crawler.status(), log: bus.recent() })}\n\n`);
  clients.add(res);
  const ping = setInterval(() => res.write(": ping\n\n"), 15000);
  req.on("close", () => {
    clearInterval(ping);
    clients.delete(res);
  });
}

// ---- server ---------------------------------------------------------------------------------

const MIME: Record<string, string> = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".png": "image/png", ".ico": "image/x-icon" };

async function serveStatic(pathname: string, res: http.ServerResponse) {
  const file = path.join(DIST, path.normalize(pathname === "/" ? "/index.html" : pathname));
  if (!file.startsWith(DIST)) return false;
  try {
    const data = await fs.readFile(file);
    res.writeHead(200, { "content-type": MIME[path.extname(file)] ?? "application/octet-stream" });
    res.end(data);
    return true;
  } catch {
    return false;
  }
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", `http://${req.headers.host ?? "localhost"}`);
  if (url.pathname === "/api/events") return sse(req, res);
  if (url.pathname === "/api/yumon/chat/stream" && req.method === "POST") return stream(req, res, parseChat, (c, on, sig) => yumon.chat(c, on, sig));
  if (url.pathname === "/api/studio/run/stream" && req.method === "POST") return stream(req, res, parseRun, (r, on, sig) => studio.run(r, on, sig));
  for (const [method, re, h] of routes) {
    const m = re.exec(url.pathname);
    if (!m || method !== req.method) continue;
    (req as any).params = m.groups ?? {};
    try {
      let body: unknown;
      if (req.method !== "GET") {
        let raw = "";
        for await (const chunk of req) raw += chunk;
        body = raw ? JSON.parse(raw) : undefined;
      }
      const out = await h(req, url, body);
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify(out));
    } catch (err: any) {
      res.writeHead(err?.status ?? 400, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: err?.message ?? String(err) }));
    }
    return;
  }
  // Search page at /, crawler monitor at /monitor (its tabs are hash routes), Studio at /studio.
  if (req.method === "GET" && url.pathname.replace(/\/$/, "") === "/monitor" && (await serveStatic("/monitor.html", res))) return;
  if (req.method === "GET" && url.pathname.replace(/\/$/, "") === "/studio" && (await serveStatic("/studio.html", res))) return;
  if (req.method === "GET" && url.pathname.replace(/\/$/, "") === "/studio" && (await serveStatic("/studio.html", res))) return;
  if (req.method === "GET" && !url.pathname.startsWith("/api/") && ((await serveStatic(url.pathname, res)) || (await serveStatic("/", res)))) return;
  res.writeHead(404, { "content-type": "application/json" });
  res.end(JSON.stringify({ error: "not found" }));
});

server.listen(PORT, HOST, () => bus.log("info", `crawler API on http://${HOST}:${PORT}`));

let closing = false;
async function shutdown() {
  if (closing) return;
  closing = true;
  bus.log("info", "shutting down");
  for (const c of clients) c.end();
  server.close();
  await crawler.stop("interrupted").catch(() => {});
  await db.close();
  process.exit(0);
}
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
