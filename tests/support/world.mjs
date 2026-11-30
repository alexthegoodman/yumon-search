// Shared by the BDD runners: three mock sites on loopback addresses (each its own domain) and
// the real crawler server on a temp PGlite database. No real site is contacted.
import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** A real 120x63 PNG (OG aspect) for Site A's og:image: a grey field with an orange band. */
const OG_PNG = (() => {
  const [w, h] = [120, 63];
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) raw.set(y > 22 && y < 40 ? [224, 83, 31] : [200, 200, 196], y * (w * 3 + 1) + 1 + x * 3);
  const crcTable = Array.from({ length: 256 }, (_, n) => {
    for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1;
    return n >>> 0;
  });
  const crc = (b) => {
    let c = 0xffffffff;
    for (const x of b) c = crcTable[(c ^ x) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type, data) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type), data]);
    const c = Buffer.alloc(4);
    c.writeUInt32BE(crc(td));
    return Buffer.concat([len, td, c]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr.set([8, 2, 0, 0, 0], 8);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr), chunk("IDAT", zlib.deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
})();

/** `yumon: true` loads the model in the server (needs models/, npm run link:yumon); off by default. */
export async function startWorld({ yumon = false } = {}) {
  const SITE_PORT = 18080 + Math.floor(Math.random() * 500);
  const API_PORT = SITE_PORT + 1000;
  const API = `http://127.0.0.1:${API_PORT}`;
  const A = `http://127.0.0.2:${SITE_PORT}`;
  const B = `http://127.0.0.3:${SITE_PORT}`;
  const C = `http://127.0.0.4:${SITE_PORT}`;
  // ---- mock sites -----------------------------------------------------------------------------

  /** Every request: { host, path, start, end, ua } */
  const hits = [];
  const page = (title, body, head = "") =>
    `<!doctype html><html lang="en"><head><title>${title}</title>${head}</head><body>${body}</body></html>`;
  const words = (n, w = "word") => Array.from({ length: n }, (_, i) => `${w}${i}`).join(" ");
  let b2Calls = 0;

  const SITES = {
    "127.0.0.2": {
      "/robots.txt": () => [200, "text/plain", "User-agent: *\nDisallow: /private/\n"],
      "/": () => [
        200,
        "text/html",
        page(
          "Site A &amp; Friends",
          `<nav><a href="/long">Long read</a></nav><main><h1>Welcome to A</h1><p>Home of A.</p>
           <a href="/old">Old</a> <a href="/private/secret">Secret</a> <a href="/nf">Nofollow page</a>
           <a href="/ni">Noindex page</a> ${Array.from({ length: 12 }, (_, i) => `<a href="/p${i + 1}">P${i + 1}</a>`).join(" ")}
           <a href="${B}/">Site B</a> <a href="${C}/">Site C</a> <a href="/logo.png">logo</a></main>`,
          `<meta name="description" content="The A site, for testing.">
           <meta property="og:image" content="/img/og.png">
           <meta name="keywords" content="Rust, Crawling, wgpu">
           <link rel="icon" sizes="16x16" href="/f16.png"><link rel="icon" sizes="64x64" href="/f64.png">`,
        ),
      ],
      "/img/og.png": () => [200, "image/png", OG_PNG],
      "/long": () => [200, "text/html", page("Long", `<nav>NAVTEXT</nav><article><p>${words(1500)}</p></article><footer>FOOTTEXT</footer>`)],
      "/old": () => [301, "text/html", "", { location: "/moved-here" }],
      "/nf": () => [200, "text/html", page("NF", `<a href="/hidden">hidden</a>`, `<meta name="robots" content="nofollow">`)],
      "/ni": () => [200, "text/html", page("NI", `<p>secret words</p>`, `<meta name="robots" content="noindex">`)],
      "*": (p) => [200, "text/html", page(`A ${p}`, `<p>Page ${p}</p>`)],
    },
    "127.0.0.3": {
      "/robots.txt": () => [404, "text/plain", "nope"],
      "/": () => [200, "text/html", page("Site B", `<a href="/b1">b1</a> <a href="/b2">b2</a>`)],
      "/b2": () => (++b2Calls === 1 ? [429, "text/plain", "slow down", { "retry-after": "2" }] : [200, "text/html", page("B2", "<p>finally</p>")]),
      "*": (p) => [200, "text/html", page(`B ${p}`, `<p>${p}</p>`)],
    },
    "127.0.0.4": {
      "/robots.txt": () => [200, "text/plain", "User-agent: *\nCrawl-delay: 3\n"],
      "/": () => [
        200,
        "text/html",
        page("Site C", `${Array.from({ length: 5 }, (_, i) => `<a href="/trap/${i}">t${i}</a>`).join(" ")} <a href="/c1">c1</a>`),
      ],
      "*": (p) => [200, "text/html", page(`C ${p}`, `<p>${p}</p>`)],
    },
  };

  const servers = [];
  for (const host of Object.keys(SITES)) {
    const srv = http.createServer((req, res) => {
      const hit = { host, path: req.url, start: Date.now(), end: 0, ua: req.headers["user-agent"] };
      hits.push(hit);
      const routes = SITES[host];
      const h = routes[req.url] ?? routes["*"];
      const [status, type, body, headers = {}] = h(req.url);
      // A little latency so overlapping requests would actually overlap.
      setTimeout(() => {
        res.writeHead(status, { "content-type": type, ...headers });
        res.end(body);
        hit.end = Date.now();
      }, 40);
    });
    await new Promise((r) => srv.listen(SITE_PORT, host, r));
    servers.push(srv);
  }

  // ---- crawler server -------------------------------------------------------------------------

  const TMP = await fs.mkdtemp(path.join(os.tmpdir(), "yumon-crawler-"));
  const seedFile = path.join(TMP, "seeds.json");
  await fs.writeFile(seedFile, JSON.stringify([{ url: A + "/" }, { url: B + "/" }, { url: C + "/" }]));
  const serverLog = [];
  const proc = spawn(process.execPath, ["server/main.ts"], {
    cwd: ROOT,
    env: { ...process.env, PORT: String(API_PORT), PGLITE_DIR: path.join(TMP, "db"), SEED_FILE: seedFile, DATABASE_URL: "", YUMON: yumon ? "on" : "off" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  proc.stdout.on("data", (d) => serverLog.push(String(d)));
  proc.stderr.on("data", (d) => serverLog.push(String(d)));

  async function api(method, p, body) {
    const res = await fetch(API + p, {
      method,
      headers: body ? { "content-type": "application/json" } : {},
      body: body ? JSON.stringify(body) : undefined,
    });
    const json = await res.json();
    if (!res.ok) throw new Error(`${method} ${p}: ${json.error}`);
    return json;
  }
  async function until(what, fn, timeoutMs = 60_000) {
    const t0 = Date.now();
    for (;;) {
      const v = await fn().catch(() => null);
      if (v) return v;
      if (Date.now() - t0 > timeoutMs) throw new Error(`timed out waiting for ${what}`);
      await sleep(200);
    }
  }
  const hitsFor = (host) => hits.filter((h) => h.host === host);
  const urlRow = async (url, status) => (await api("GET", `/api/queue?status=${status}&limit=1000`)).find((r) => r.url === url);
  async function pageByUrl(url) {
    const { rows } = await api("GET", `/api/pages?limit=500`);
    const row = rows.find((r) => r.url === url);
    return row && api("GET", `/api/pages/${row.id}`);
  }


  async function close() {
    proc.kill();
    for (const s of servers) s.close();
    await sleep(500);
    await fs.rm(TMP, { recursive: true, force: true }).catch(() => {});
  }
  return { API, A, B, C, SITES, hits, serverLog, api, until, hitsFor, urlRow, pageByUrl, close };
}
