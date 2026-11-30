// Drives tests/search.feature with the system Chrome (playwright-core, channel "chrome").
// Needs a fresh `npm run build` (the server serves dist/) and models/ (npm run link:yumon).
// Usage: npm run build && node tests/search.test.mjs   (SCREENSHOT_DIR defaults to test-output/)
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";
import { sleep, startWorld } from "./support/world.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SHOTS = process.env.SCREENSHOT_DIR ?? path.join(ROOT, "test-output");
await fs.mkdir(SHOTS, { recursive: true });
for (const f of ["index.html", "monitor.html"])
  await fs.access(path.join(ROOT, "dist", f)).catch(() => {
    throw new Error("dist/ missing - run npm run build first");
  });

const results = [];
let page;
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

const world = await startWorld({ yumon: true });
const { API, A, until, serverLog } = world;
let browser;

/** Every /api request the page sends: { method, path, body }. */
const sent = [];
const searches = () => sent.filter((r) => r.path.startsWith("/api/search"));
const chats = () => sent.filter((r) => r.path === "/api/yumon/chat/stream");

const box = () => page.getByRole("searchbox", { name: "Search" });
const summary = () => page.getByTestId("results-summary");
const rows = () => page.locator('[data-testid="results"] tbody tr');
const replies = () => page.getByTestId("yumon-reply");
async function replyFinished(n) {
  await until(`reply ${n} finished`, async () => (await replies().count()) === n && (await replies().nth(n - 1).getAttribute("class")).includes("ys-done"), 60_000);
  const text = (await replies().nth(n - 1).textContent()).replace(/^yumon/, "").replace(/\d+ ms\/token$/, "").trim();
  assert.ok(text.length > 0, "reply has text");
  return text;
}
async function searchFor(q, how = "enter") {
  await box().fill(q);
  if (how === "enter") await box().press("Enter");
  else await page.getByRole("button", { name: "Search", exact: true }).click();
  await until(`results for ${q}`, async () => (await summary().textContent()).includes(`“${q}”`) && !(await summary().textContent()).startsWith("Searching"), 10_000);
}

try {
  console.log("Feature: Search page");
  await until("the crawler API", () => world.api("GET", "/api/state"), 30_000);
  await world.api("PUT", "/api/settings", { concurrency: 3, domainDelayMs: 500, domainMaxPerHour: 60 });
  await world.api("POST", "/api/crawl/start");
  await until("Site A's home and some of its pages indexed", async () => (await world.pageByUrl(A + "/")) && (await world.api("GET", "/api/stats")).pages >= 12, 90_000);
  await world.api("POST", "/api/crawl/stop");
  const info = await until("yumon ready", async () => {
    const i = await world.api("GET", "/api/yumon");
    if (i.status === "error") throw new Error(i.error);
    return i.status === "ready" && i;
  }, 60_000);
  console.log(`    indexed ${(await world.api("GET", "/api/stats")).pages} pages; yumon on ${info.adapter}`);

  browser = await chromium.launch({ channel: "chrome", headless: true });
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 860 } });
  page = await ctx.newPage();
  page.on("request", (r) => {
    const u = new URL(r.url());
    if (u.pathname.startsWith("/api/")) sent.push({ method: r.method(), path: u.pathname + u.search, body: r.postData() });
  });
  await page.goto(API + "/");
  await page.getByTestId("yumon-status").filter({ hasText: "ready" }).waitFor({ timeout: 10_000 });

  await scenario("Typing does not search", async () => {
    await box().pressSequentially("friends", { delay: 40 });
    await sleep(800);
    assert.equal(searches().length, 0, "no /api/search while typing");
    assert.equal(await summary().textContent(), "Results");
    assert.ok((await page.getByText("Type a query and press Enter.").count()) === 1);
    assert.equal(await replies().count(), 0);
  });

  await scenario("Enter runs a search and starts a chat", async () => {
    await box().press("Enter");
    await until("results", async () => /^\d+ results? for “friends”/.test(await summary().textContent()), 10_000);
    assert.equal(searches().length, 1);
    assert.match(await rows().first().locator(".c-title a").textContent(), /^Site A & Friends$/);
    assert.equal(new URL(page.url()).search, "?q=friends");
    assert.equal(await page.locator(".ys-human").first().textContent(), "friends");
    assert.equal(JSON.parse(chats()[0].body).message, "friends");
    console.log(`    yumon: ${await replyFinished(1)}`);
    await page.screenshot({ path: path.join(SHOTS, "search.png") });
  });

  await scenario("OG images sit small to the left of the title", async () => {
    const cell = rows().first().locator(".c-title");
    const img = cell.locator(".ys-thumb img");
    assert.equal(await img.getAttribute("src"), `${A}/img/og.png`);
    await until("og image loaded", () => img.evaluate((el) => el.complete && el.naturalWidth === 120), 5000);
    const t = await cell.locator(".ys-thumb").boundingBox();
    const a = await cell.locator("a").boundingBox();
    assert.ok(Math.abs(t.width - 46) <= 1 && Math.abs(t.height - 24) <= 1, `thumb ${t.width}x${t.height}`);
    assert.ok(t.x + t.width <= a.x, "thumb left of the title");
    assert.ok(Math.abs(t.y + t.height / 2 - (a.y + a.height)) < 20, "same row");
    // Other mock pages have no og:image; their favicon guess (/favicon.ico) is HTML, so the letter shows.
    await searchFor("page");
    const other = rows().nth(1).locator(".ys-thumb");
    await until("placeholder letter", async () => /^[0-9A-Z]$/.test((await other.textContent()).trim()), 5000);
    const o = await other.boundingBox();
    assert.ok(Math.abs(o.width - 46) <= 1 && Math.abs(o.height - 24) <= 1, `placeholder ${o.width}x${o.height}`);
    await replyFinished(1);
    await searchFor("friends");
    await replyFinished(1);
  });

  await scenario("Following up in the chat", async () => {
    const first = await replyFinished(1);
    const before = chats().length;
    const input = page.getByRole("textbox", { name: "Message Yumon" });
    await input.fill("what is it about?");
    await input.press("Enter");
    await until("chat request", async () => chats().length === before + 1, 5000);
    const body = JSON.parse(chats().at(-1).body);
    assert.equal(body.message, "what is it about?");
    assert.equal(body.memories.length, 1);
    assert.equal(body.memories[0].human, "friends");
    assert.equal(body.memories[0].yumon, first);
    console.log(`    yumon: ${await replyFinished(2)}`);
    await page.screenshot({ path: path.join(SHOTS, "search-follow-up.png") });
  });

  await scenario("The button starts a new search and a new chat", async () => {
    await searchFor("page", "button");
    assert.ok((await rows().count()) > 1, "several rows");
    await replyFinished(1);
    assert.equal(await page.locator(".ys-human").count(), 1);
    assert.equal(await page.locator(".ys-human").first().textContent(), "page");
    assert.deepEqual(JSON.parse(chats().at(-1).body).memories, []);
  });

  await scenario("Sorting the sheet", async () => {
    const words = async () => Promise.all((await rows().locator("td:nth-child(6)").allTextContents()).map((t) => Number(t.replace(/\D/g, ""))));
    const header = page.getByRole("button", { name: /^Words/ });
    await header.click();
    const down = await words();
    assert.deepEqual(down, [...down].sort((a, b) => b - a));
    assert.ok(down[0] > down.at(-1), `spread: ${down}`);
    await header.click();
    const up = await words();
    assert.deepEqual(up, [...up].sort((a, b) => a - b));
    assert.equal(await page.locator('th[aria-sort="ascending"]').textContent(), "Words▴");
  });

  await scenario("A query that matches nothing", async () => {
    await searchFor("zzqx nothingmatches");
    assert.equal(await summary().textContent(), "0 results for “zzqx nothingmatches” · " + (await summary().textContent()).split(" · ")[1]);
    await page.getByText("Nothing in the index matches “zzqx nothingmatches”.").waitFor({ timeout: 2000 });
    await replyFinished(1);
  });

  await scenario("Dark theme", async () => {
    await page.emulateMedia({ colorScheme: "dark" });
    await searchFor("friends");
    await replyFinished(1);
    const bg = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
    assert.equal(bg, "rgb(14, 14, 14)");
    await page.screenshot({ path: path.join(SHOTS, "search-dark.png") });
    await page.emulateMedia({ colorScheme: "light" });
  });

  await scenario("The crawler monitor moved to /monitor", async () => {
    await page.goto(API + "/monitor");
    await page.getByTestId("crawl-state").waitFor({ timeout: 5000 });
  });
} finally {
  await browser?.close();
  await world.close();
}

const failed = results.filter((r) => !r.ok).length;
console.log(`\n${results.length - failed}/${results.length} scenarios passed`);
if (failed) {
  console.log("--- server log ---\n" + serverLog.join("").slice(-4000));
  process.exit(1);
}
process.exit(0);
