// Drives tests/crawler.feature. Starts three mock sites on 127.0.0.2-4, then the real crawler
// server (node server/main.ts) on a temp PGlite database and seed file, and talks to it over HTTP.
// The Background runs once; scenarios check the same crawl at different points.
// Usage: node tests/crawler.test.mjs
import assert from "node:assert/strict";
import { sleep, startWorld } from "./support/world.mjs";

const results = [];
async function scenario(name, fn) {
  const start = performance.now();
  try {
    await fn();
    results.push({ name, ok: true });
    console.log(`  [PASS] ${name} (${(performance.now() - start).toFixed(0)}ms)`);
  } catch (err) {
    results.push({ name, ok: false });
    console.error(`  [FAIL] ${name}
`, err);
  }
}

const { A, B, C, SITES, hits, serverLog, api, until, hitsFor, urlRow, pageByUrl, close } = await startWorld();

let settled = false;
async function waitSettled() {
  if (settled) return;
  // Settled: A is capped, B got its retry through, C is done (traps blocked), nothing in flight.
  await until(
    "the crawl to settle",
    async () => {
      const st = await api("GET", "/api/state");
      const b2 = await urlRow(B + "/b2", "done");
      const cQueued = (await api("GET", `/api/queue?status=queued&domain=127.0.0.4`)).length;
      return hitsFor("127.0.0.2").length >= 8 && b2 && cQueued === 0 && st.inFlight.length === 0;
    },
    90_000,
  );
  await sleep(2500); // anything else that was going to happen to A would happen now
  await api("POST", "/api/crawl/stop");
  settled = true;
}

try {
  console.log("Feature: Polite crawling of the seed sites");

  await scenario("Background: fresh database, mock seeds, crawl started", async () => {
    await until("the crawler API", () => api("GET", "/api/state"), 30_000);
    const st = await api("PUT", "/api/settings", { concurrency: 1, domainDelayMs: 1000, domainMaxPerHour: 8, maxDepth: 3 });
    assert.equal(st.concurrency, 1);
    const started = await api("POST", "/api/crawl/start");
    assert.equal(started.state, "running");
  });

  await scenario("A blacklist entry added mid-crawl blocks queued URLs", async () => {
    await until("site C's home page", async () => await urlRow(C + "/", "done"));
    const res = await api("POST", "/api/blacklist", { pattern: "127.0.0.4/trap", reason: "test trap" });
    assert.equal(res.blocked, 5, "5 queued trap URLs blocked");
    await waitSettled();
    assert.deepEqual(hitsFor("127.0.0.4").filter((h) => h.path.startsWith("/trap")), [], "no trap page requested");
    assert.ok(await urlRow(C + "/c1", "done"), "the non-trap page on C was still crawled");
  });

  await scenario("Page metadata is extracted", async () => {
    const p = await pageByUrl(A + "/");
    assert.ok(p, "A's home page stored");
    assert.equal(p.title, "Site A & Friends");
    assert.equal(p.description, "The A site, for testing.");
    assert.equal(p.og_image, `${A}/img/og.png`);
    assert.equal(p.favicon, `${A}/f64.png`);
    assert.deepEqual(p.tags, ["rust", "crawling", "wgpu"]);
    assert.equal(p.lang, "en");
    const to = p.links.map((l) => l.to_url);
    for (const u of [`${A}/p1`, `${A}/old`, `${B}/`, `${C}/`]) assert.ok(to.includes(u), `links include ${u}`);
    assert.ok(p.links.find((l) => l.to_url === `${B}/`).external, "B link marked external");
    const long = await pageByUrl(A + "/long");
    assert.equal(long.word_count, 1500);
    const bodyWords = long.body.split(" ");
    assert.equal(bodyWords.length, 1024);
    assert.equal(bodyWords[1023], "word1023");
    assert.ok(!/NAVTEXT|FOOTTEXT/.test(long.body), "no nav/footer text");
    assert.ok(hits.every((h) => h.ua === "YumonSearchBot/0.1"), "every request carries our user agent");
  });

  await scenario("One domain is never hit twice at once or faster than its delay", async () => {
    await waitSettled();
    for (const [host, gap] of [["127.0.0.2", 1000], ["127.0.0.3", 1000], ["127.0.0.4", 3000]]) {
      const hs = hitsFor(host).sort((a, b) => a.start - b.start);
      for (let i = 1; i < hs.length; i++) {
        assert.ok(hs[i].start >= hs[i - 1].end, `${host}: ${hs[i].path} started before ${hs[i - 1].path} finished`);
        const d = hs[i].start - hs[i - 1].end;
        assert.ok(d >= gap - 20, `${host}: only ${d} ms between ${hs[i - 1].path} and ${hs[i].path} (want ${gap})`);
      }
      console.log(`    ${host}: ${hs.length} requests, min gap ${Math.min(...hs.slice(1).map((h, i) => h.start - hs[i].end))} ms`);
    }
  });

  await scenario("Domains take turns", async () => {
    const first = hits.slice().sort((a, b) => a.start - b.start).slice(0, 9).map((h) => h.host);
    for (const host of Object.keys(SITES)) {
      assert.ok(first.filter((h) => h === host).length >= 2, `${host} in first 9: ${first.join(", ")}`);
    }
  });

  await scenario("The hourly cap parks a domain", async () => {
    assert.equal(hitsFor("127.0.0.2").length, 8, hitsFor("127.0.0.2").map((h) => h.path).join(" "));
    const queuedA = await api("GET", "/api/queue?status=queued&domain=127.0.0.2");
    assert.ok(queuedA.length > 0, "A still has queued pages");
    const log = await api("GET", "/api/log");
    assert.ok(log.some((l) => /127\.0\.0\.2 hit its per-hour cap/.test(l.msg)), "cap logged");
    const [dom] = await api("GET", "/api/domains?q=127.0.0.2");
    assert.ok(new Date(dom.next_fetch_at).getTime() > Date.now() + 50 * 60_000, "A parked for about an hour");
  });

  await scenario("robots.txt, nofollow and noindex are honoured", async () => {
    assert.ok(!hits.some((h) => h.path.startsWith("/private")), "disallowed path never requested");
    const secret = await urlRow(A + "/private/secret", "skipped");
    assert.equal(secret?.last_error, "disallowed by robots.txt");
    assert.ok(!hits.some((h) => h.path === "/hidden"), "nofollow target never requested");
    const ni = await pageByUrl(A + "/ni");
    assert.equal(ni.noindex, true);
    assert.equal(ni.body, null);
    assert.ok(!hits.some((h) => h.path === "/logo.png"), "file links are not fetched");
  });

  await scenario("Redirects and 429s are handled", async () => {
    const old = await urlRow(A + "/old", "done");
    assert.equal(old.http_status, 301);
    assert.match(old.last_error, /redirect -> .*\/moved-here/);
    const all = await api("GET", "/api/queue?status=queued&domain=127.0.0.2&limit=1000");
    assert.ok(all.some((r) => r.url === A + "/moved-here" && r.source === "redirect"), "redirect target queued");
    const b2 = hitsFor("127.0.0.3").filter((h) => h.path === "/b2");
    assert.equal(b2.length, 2, "b2 requested twice");
    assert.ok(b2[1].start - b2[0].end >= 1980, `retry waited ${b2[1].start - b2[0].end} ms for Retry-After: 2`);
    assert.equal((await pageByUrl(B + "/b2")).title, "B2");
  });
} finally {
  await close();
  const failed = results.filter((r) => !r.ok).length;
  if (failed) console.error("\n--- server log ---\n" + serverLog.join("").slice(-4000));
  console.log(`\n${results.length - failed}/${results.length} scenarios passed`);
  process.exitCode = failed ? 1 : 0;
}
