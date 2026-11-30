// Drives tests/monitor.feature with the system Chrome (playwright-core, channel "chrome").
// Needs a fresh `npm run build`: the crawler server serves dist/.
// Usage: npm run build && node tests/monitor.test.mjs   (SCREENSHOT_DIR defaults to test-output/)
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";
import { sleep, startWorld } from "./support/world.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SHOTS = process.env.SCREENSHOT_DIR ?? path.join(ROOT, "test-output");
await fs.mkdir(SHOTS, { recursive: true });
await fs.access(path.join(ROOT, "dist", "index.html")).catch(() => {
  throw new Error("dist/ missing - run npm run build first");
});

const results = [];
async function scenario(name, fn) {
  const start = performance.now();
  try {
    await fn();
    results.push({ name, ok: true });
    console.log(`  [PASS] ${name} (${(performance.now() - start).toFixed(0)}ms)`);
  } catch (err) {
    results.push({ name, ok: false });
    console.error(`  [FAIL] ${name}\n`, err);
    await page?.screenshot({ path: path.join(SHOTS, `fail-${name.replace(/\W+/g, "-")}.png`) }).catch(() => {});
  }
}

const world = await startWorld();
const { API, hitsFor, serverLog, until } = world;
let browser;
let page;

try {
  console.log("Feature: Crawling monitor in the browser");
  await until("the crawler API", () => world.api("GET", "/api/state"), 30_000);
  // Same pacing as crawler.feature so the run is quick but still visibly rotating.
  await world.api("PUT", "/api/settings", { concurrency: 2, domainDelayMs: 1000, domainMaxPerHour: 30 });

  browser = await chromium.launch({ channel: "chrome", headless: true });
  page = await browser.newPage({ viewport: { width: 1360, height: 1000 } });
  await page.goto(API + "/monitor");
  const pill = page.getByTestId("crawl-state");

  await scenario("Starting a crawl from the browser", async () => {
    await page.waitForFunction(() => document.querySelector('[data-testid="crawl-state"]')?.textContent?.includes("idle"));
    await page.getByRole("button", { name: "Start crawl" }).click();
    await until("running pill", async () => (await pill.textContent()).includes("running"), 10_000);
    const log = page.getByTestId("log");
    await until("run start in log", async () => /run #1 started/.test(await log.textContent()), 10_000);
    await until("a fetched page in log", async () => /200 http:\/\/127\.0\.0\.\d/.test(await log.textContent()), 20_000);
  });

  await scenario("Tiles and charts fill in as the crawl runs", async () => {
    const tile = page.locator(".tile", { hasText: "Pages stored" }).locator(".tile-value");
    await until("pages stored > 0", async () => Number((await tile.textContent()).replace(/\D/g, "")) > 0, 20_000);
    // The timeline polls every 5 s.
    const bars = page.locator('svg[aria-label="Requests per interval by outcome"] rect[fill^="var(--series"]');
    await until("bars in the requests chart", async () => (await bars.count()) > 0, 15_000);
    const box = await bars.last().boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + Math.max(1, box.height / 2));
    const tip = page.locator(".tooltip");
    await tip.waitFor({ timeout: 3000 });
    const text = await tip.textContent();
    for (const label of ["Pages", "robots.txt", "Redirect / not HTML", "Errors"]) assert.ok(text.includes(label), `tooltip has ${label}: ${text}`);
    await sleep(500);
    await page.screenshot({ path: path.join(SHOTS, "overview.png"), fullPage: true });
  });

  await scenario("Domains table shows each site's budget", async () => {
    await page.getByRole("link", { name: "domains" }).click();
    const rows = page.locator("tbody tr");
    await until("three domains", async () => (await rows.count()) >= 3, 10_000);
    const text = await page.locator("table").textContent();
    for (const host of ["127.0.0.2", "127.0.0.3", "127.0.0.4"]) assert.ok(text.includes(host), `${host} listed`);
    assert.match(text, /\d+\/30/, "last-hour use against the cap of 30");
    await page.screenshot({ path: path.join(SHOTS, "domains.png"), fullPage: true });
  });

  await scenario("Editing the blacklist live", async () => {
    await page.getByRole("link", { name: "blacklist" }).click();
    await page.getByLabel("Pattern").fill("127.0.0.3");
    await page.getByLabel("Reason").fill("test junk");
    await page.getByRole("button", { name: "Add" }).click();
    const since = Date.now();
    const ok = page.locator(".ok-text");
    await ok.waitFor({ timeout: 5000 });
    assert.match(await ok.textContent(), /^Added 127\.0\.0\.3\. \d+ queued URLs blocked\.$/);
    const row = page.locator("tbody tr", { hasText: "127.0.0.3" });
    assert.ok((await row.textContent()).includes("test junk"));
    await sleep(4000);
    // A request already in flight when the entry landed may still finish; nothing may start after.
    const late = hitsFor("127.0.0.3").filter((h) => h.start > since + 100);
    assert.deepEqual(late.map((h) => h.path), [], "no requests to B after blacklisting");
    await page.screenshot({ path: path.join(SHOTS, "blacklist.png"), fullPage: true });
  });

  await scenario("Inspecting a crawled page", async () => {
    await page.getByRole("link", { name: "pages" }).click();
    await page.getByRole("link", { name: /Site A & Friends/ }).click();
    const detail = page.getByLabel("Page detail");
    await detail.getByRole("heading", { name: "Site A & Friends" }).waitFor({ timeout: 5000 });
    const text = await detail.textContent();
    assert.ok(text.includes("The A site, for testing."), "description");
    for (const t of ["rust", "crawling", "wgpu"]) assert.ok(text.includes(t), `tag ${t}`);
    assert.ok(text.includes("Welcome to A"), "body text");
    assert.match(text, /Links out \(\d+ internal, 2 external\)/);
    await page.screenshot({ path: path.join(SHOTS, "page-detail.png"), fullPage: true });
  });

  await scenario("Changing settings while running", async () => {
    await page.getByRole("link", { name: "settings" }).click();
    const delay = page.getByLabel("Delay per domain");
    await delay.fill("2000");
    await page.getByRole("button", { name: "Save" }).click();
    await page.locator(".ok-text", { hasText: "running crawl uses the new values" }).waitFor({ timeout: 5000 });
    await page.getByRole("link", { name: "domains" }).click();
    await page.locator(".card-sub", { hasText: "2.0 s apart" }).waitFor({ timeout: 12_000 });
  });

  await scenario("Pausing and stopping", async () => {
    await page.getByRole("link", { name: "overview" }).click();
    await page.getByRole("button", { name: "Pause" }).click();
    await until("paused pill", async () => (await pill.textContent()).includes("paused"), 10_000);
    await page.getByRole("button", { name: "Stop" }).click();
    await until("idle pill", async () => (await pill.textContent()).includes("idle"), 20_000);
  });
} finally {
  await browser?.close();
  await world.close();
  const failed = results.filter((r) => !r.ok).length;
  if (failed) console.error("\n--- server log ---\n" + serverLog.join("").slice(-3000));
  console.log(`\n${results.length - failed}/${results.length} scenarios passed`);
  process.exitCode = failed ? 1 : 0;
}
