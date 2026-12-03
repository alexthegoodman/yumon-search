// Drives tests/studio.feature with the system Chrome (playwright-core, channel "chrome").
// Needs a fresh `npm run build` (the server serves dist/) and models/ (npm run link:studio).
// Usage: npm run build && node tests/studio.test.mjs   (SCREENSHOT_DIR defaults to test-output/)
//   STUDIO_ONLY=<regex>  runs only the scenarios whose name matches (e.g. "3D asset|Sixteen")
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";
import { startWorld } from "./support/world.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SHOTS = process.env.SCREENSHOT_DIR ?? path.join(ROOT, "test-output");
await fs.mkdir(SHOTS, { recursive: true });
await fs.access(path.join(ROOT, "dist", "studio.html")).catch(() => {
  throw new Error("dist/studio.html missing - run npm run build first");
});

const results = [];
let page;
const ONLY = process.env.STUDIO_ONLY ? new RegExp(process.env.STUDIO_ONLY, "i") : null;
async function scenario(name, fn) {
  if (ONLY && !ONLY.test(name)) return;
  const start = performance.now();
  try {
    await fn();
    results.push({ name, ok: true });
    console.log(`  [PASS] ${name} (${((performance.now() - start) / 1000).toFixed(1)} s)`);
  } catch (err) {
    results.push({ name, ok: false });
    console.error(`  [FAIL] ${name}\n`, err);
    await page?.screenshot({ path: path.join(SHOTS, `fail-studio-${name.replace(/\W+/g, "-")}.png`), fullPage: true }).catch(() => {});
  }
}

const world = await startWorld({ yumon: false });
const { API, A, until } = world;
let browser;

/** Studio runs the page sends: parsed bodies. */
const runs = [];

const sheet = (station) => page.locator(`section.sheet[data-station="${station}"]`).first();
async function finished(station, timeout = 90_000) {
  await until(`${station} sheet finished`, async () => {
    const s = await sheet(station).getAttribute("data-status");
    if (s === "error") throw new Error(await sheet(station).locator(".err").textContent());
    return s === "done";
  }, timeout);
}
const tile = (name) => page.locator("button.station", { hasText: name }).first();

try {
  console.log("Feature: Yumon Studio");
  await until("the crawler API", () => world.api("GET", "/api/state"), 30_000);
  await world.api("PUT", "/api/settings", { concurrency: 3, domainDelayMs: 500, domainMaxPerHour: 60 });
  await world.api("POST", "/api/crawl/start");
  await until("Site A indexed", async () => (await world.pageByUrl(A + "/")) && (await world.api("GET", "/api/stats")).pages >= 6, 90_000);
  await world.api("POST", "/api/crawl/stop");

  browser = await chromium.launch({ channel: "chrome", headless: true, args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  page = await ctx.newPage();
  page.on("request", (r) => {
    const u = new URL(r.url());
    if (u.pathname === "/api/studio/run/stream") runs.push(JSON.parse(r.postData() ?? "{}"));
  });
  page.on("pageerror", (e) => console.error("    page error:", e.message));
  await page.goto(`${API}/studio`);

  await scenario("Every station is on the page", async () => {
    const tiles = page.locator("button.station");
    assert.equal(await tiles.count(), 12);
    const nums = await page.locator(".station-num").allTextContents();
    assert.deepEqual(nums, Array.from({ length: 12 }, (_, i) => String(i + 1).padStart(2, "0")));
    for (const t of await page.locator(".station-out").allTextContents()) assert.ok(t.trim().length > 5, "each tile says what it makes");
    await page.screenshot({ path: path.join(SHOTS, "studio-home.png") });
  });

  await scenario("The router picks a station and says when it overrules Yumon", async () => {
    await page.getByLabel("Command").fill("make a promo video for my bakery launch");
    await page.getByLabel("Command").press("Enter");
    await finished("router", 60_000);
    const pick = await sheet("router").locator(".route-pick").textContent();
    assert.match(pick, /Going with\s*Motion/);
    assert.match(pick, /bakery launch/);
    await sheet("router").getByRole("button", { name: /^Open Motion/ }).click();
    await until("motion sheet", async () => (await sheet("motion_video").count()) === 1, 5000);
    assert.equal(await sheet("motion_video").getByLabel("Subject").inputValue(), "bakery launch");
  });

  await scenario("A motion spec plays", async () => {
    await sheet("motion_video").getByRole("button", { name: "Draft", exact: true }).click();
    await finished("motion_video");
    const s = sheet("motion_video");
    assert.ok((await s.locator(".g-block").count()) >= 2, "scenarios in the spec");
    assert.equal(await s.locator(".motion-stage canvas").count() > 0, true, "konva canvas");
    const cues = await s.locator(".cue").count();
    assert.ok(cues >= 2, `cue markers (${cues})`);
    const lefts = await s.locator(".cue").evaluateAll((els) => els.map((e) => parseFloat(e.style.left)));
    assert.ok(lefts.every((l) => l >= 0 && l <= 100), `cues inside the timeline: ${lefts}`);
    await page.waitForTimeout(1200);
    await s.screenshot({ path: path.join(SHOTS, "studio-motion.png") });
  });

  await scenario("A 3D asset is built from the spec", async () => {
    await page.getByLabel("Command").fill("");
    await tile("3D Asset").click();
    await sheet("asset_3d").getByRole("button", { name: "Draft", exact: true }).click();
    await finished("asset_3d");
    const s = sheet("asset_3d");
    assert.equal(await s.locator(".asset-view canvas").count(), 1);
    const parts = await s.locator(".asset-parts li b").count();
    assert.ok(parts >= 1, "parts listed");
    await page.waitForTimeout(800);
    await s.screenshot({ path: path.join(SHOTS, "studio-asset-3d.png") });
  });

  await scenario("Corrections are listed and the raw output is kept", async () => {
    await page.getByLabel("Command").fill("recipes");
    await tile("CRUD API").click();
    await page.getByLabel("Command").fill("");
    assert.equal(await sheet("crud_api").getByLabel("Resource (plural)").inputValue(), "recipes");
    await sheet("crud_api").getByRole("button", { name: "Draft", exact: true }).click();
    await finished("crud_api");
    const paths = await sheet("crud_api").locator("table.api td code").allTextContents();
    assert.ok(paths.length >= 1, "endpoints");
    assert.ok(paths.every((p) => p.startsWith("/api/recipes")), `paths: ${paths}`);
    const fixes = await sheet("crud_api").locator(".fixes").count();
    console.log(`    corrections panel: ${fixes ? await sheet("crud_api").locator(".fixes summary").textContent() : "none needed"}`);
    await sheet("crud_api").getByRole("tab", { name: "Raw Yumon" }).click();
    const prompt = await sheet("crud_api").locator(".raw-prompt").textContent();
    assert.ok(prompt.startsWith("Feature: Recipes API\n  As an API client"), prompt.slice(0, 60));
    assert.equal(runs.at(-1).text, prompt);
  });

  await scenario("Editing the spec renders without calling Yumon", async () => {
    const before = runs.length;
    await sheet("crud_api").getByRole("tab", { name: "Edit" }).click();
    const area = sheet("crud_api").getByLabel("Spec text");
    await area.fill((await area.inputValue()).replaceAll("/api/recipes", "/api/meals"));
    const paths = await sheet("crud_api").locator("table.api td code").allTextContents();
    assert.ok(paths.length && paths.every((p) => p.startsWith("/api/meals")), `paths: ${paths}`);
    assert.equal(runs.length, before, "no run requested");
    await sheet("crud_api").getByRole("button", { name: "Discard my edits" }).click();
  });

  await scenario("Rerolling one scenario", async () => {
    const s = sheet("crud_api");
    await s.getByRole("tab", { name: "Spec" }).click();
    const n = await s.locator(".g-block .reroll").count();
    assert.ok(n >= 1, "a scenario to reroll");
    await s.locator(".g-block .reroll").first().hover();
    await s.locator(".g-block .reroll").first().click();
    await until("reroll done", async () => (await s.locator(".is-rerolling").count()) === 0 && runs.at(-1).text.endsWith("Scenario:"), 60_000);
    const req = runs.at(-1);
    assert.ok(req.text.startsWith("Feature: Recipes API"), "starts with the feature");
    assert.ok(req.text.endsWith("\n  Scenario:"), "cut at the scenario");
    assert.ok(req.temperature > 0, "sampled");
    assert.ok((await s.locator(".g-block .reroll").count()) >= 1, "still has a first scenario");
  });

  await scenario("The extractor only keeps values that are in the text", async () => {
    await tile("Extractor").click();
    const s = sheet("extractor");
    const input = await s.getByLabel("Text").inputValue();
    await s.getByRole("button", { name: "Draft", exact: true }).click();
    await finished("extractor", 60_000);
    const rows = await s.locator("table.fields tr").evaluateAll((trs) => trs.map((tr) => [tr.querySelector("th").textContent, tr.querySelector("td").textContent, tr.dataset.status]));
    console.log(`    ${rows.map(([k, v, st]) => `${k}=${v} (${st})`).join("; ")}`);
    for (const [k, v, st] of rows) if (st !== "missing") assert.ok(input.toLowerCase().includes(v.toLowerCase()), `${k}: "${v}" is in the text`);
    assert.equal(rows.find(([k]) => k === "email")[1], "rosa@pineconeworks.com");
  });

  await scenario("A text station reads a search result", async () => {
    await tile("Summarizer").click();
    const s = sheet("summarizer");
    const box = s.getByPlaceholder("or take text from a search result");
    await box.fill("friends");
    await box.press("Enter");
    await until("search hits", async () => (await s.locator(".from-search li button").count()) > 0, 10_000);
    await s.locator(".from-search li button").first().click();
    await until("text filled", async () => !(await s.getByLabel("Text").inputValue()).includes("Great Barrier Reef"), 10_000);
    const text = await s.getByLabel("Text").inputValue();
    assert.ok(text.length > 20, "page text");
    await s.getByRole("button", { name: "Draft", exact: true }).click();
    await finished("summarizer", 60_000);
    assert.ok((await s.locator("ol.summary li").count()) >= 1, "summary lines");
    console.log(`    summary: ${(await s.locator("ol.summary").textContent()).slice(0, 120)}`);
  });

  await scenario("A small launch kit", async () => {
    await page.getByLabel("Command").fill("An app that connects busy dog owners with trusted local walkers");
    await page.getByRole("button", { name: /Launch kit/ }).click();
    const kit = page.locator("section.kit").first();
    await until("kit sheet", async () => (await kit.count()) === 1, 5000);
    assert.equal(await kit.getByLabel("Main thing (plural)").inputValue(), "walkers");
    assert.equal(await kit.getByLabel("Who uses it").inputValue(), "dog owner");
    assert.ok((await kit.getByLabel("Name").inputValue()).length > 0);
    for (const name of ["Categorizer", "UI Logic", "CRUD API", "Motion", "3D Asset", "Article"]) await kit.getByRole("checkbox", { name }).uncheck();
    await kit.getByRole("button", { name: "Build 2 sheets" }).click();
    await until("kit built", async () => {
      const st = await kit.locator("section.sheet").evaluateAll((els) => els.map((e) => e.dataset.status));
      if (st.includes("error")) throw new Error("a kit sheet failed");
      return st.length === 2 && st.every((x) => x === "done");
    }, 120_000);
    const frame = kit.locator('section.sheet[data-station="game_logic"] iframe');
    assert.equal(await frame.getAttribute("sandbox"), "allow-scripts");
    assert.ok((await kit.locator('section.sheet[data-station="idea"] .idea-pitch').textContent()).includes("dog owners"));
    await page.waitForTimeout(1000);
    await kit.screenshot({ path: path.join(SHOTS, "studio-kit.png") });
  });

  await scenario("Sixteen concepts of one station", async () => {
    await page.getByLabel("Command").fill("");
    await page.getByRole("button", { name: /16 concepts/ }).click();
    assert.ok(await tile("Router").isDisabled(), "text stations are off in concept mode");
    await tile("3D Asset").click();
    const grid = page.locator("section.grid-sheet").first();
    await until("grid sheet", async () => (await grid.count()) === 1, 5000);
    assert.equal(await grid.locator(".concept").count(), 16);
    const before = runs.length;
    await grid.getByRole("button", { name: "Draw 16" }).click();
    await until("sixteen concepts drawn", async () => {
      const st = await grid.locator(".concept").evaluateAll((els) => els.map((e) => e.dataset.status));
      if (st.includes("error")) throw new Error("a concept failed: " + (await grid.locator('.concept[data-status="error"] pre').first().textContent()));
      assert.ok(st.filter((x) => x === "running").length <= 1, "one at a time");
      return st.every((x) => x === "done");
    }, 600_000);
    const sent = runs.slice(before);
    assert.equal(sent.length, 16);
    assert.ok(sent.every((r) => r.specialist === "asset_3d" && r.text === sent[0].text && r.temperature === 0.8), "same opening, sampled");
    assert.equal(new Set(sent.map((r) => r.seed)).size, 16, "a seed per cell");
    assert.equal(await grid.locator(".concept-zoom .asset-view img").count(), 16);
    assert.equal(await grid.locator("canvas").count(), 0, "no live WebGL context left");
    const titles = await grid.locator(".concept-title").allTextContents();
    console.log(`    titles: ${titles.join(" | ")} (${await grid.locator(".sheet-status").textContent()})`);
    await grid.screenshot({ path: path.join(SHOTS, "studio-concepts.png") });

    const n = runs.length;
    await grid.locator(".concept").nth(4).hover();
    await grid.locator(".concept").nth(4).getByRole("button", { name: "again" }).click();
    await until("cell 5 redrawn", async () => runs.length === n + 1 && (await grid.locator(".concept").nth(4).getAttribute("data-status")) === "done", 90_000);
    assert.ok(!sent.some((r) => r.seed === runs.at(-1).seed), "new seed");

    const n2 = runs.length;
    const title3 = (await grid.locator(".concept-title").nth(2).textContent()).trim();
    await grid.getByRole("button", { name: "Open Concept 3" }).click();
    const opened = page.locator('section.sheet:not(.grid-sheet)[data-station="asset_3d"]').first();
    await until("concept opened", async () => (await opened.getAttribute("data-status")) === "done", 5000);
    assert.equal((await opened.locator(".g-feature").textContent()).replace(/^Feature:\s*/, "").trim().toLowerCase(), title3.toLowerCase());
    assert.equal(await opened.locator(".asset-view canvas").count(), 1);
    assert.ok(await page.evaluate(() => { const a = document.querySelector("section.sheet:not(.grid-sheet)[data-station='asset_3d']"); const g = document.querySelector("section.grid-sheet"); return !!(a.compareDocumentPosition(g) & Node.DOCUMENT_POSITION_FOLLOWING); }), "above the grid");
    assert.equal(runs.length, n2, "no run requested");
  });
} finally {
  await browser?.close();
  await world.close();
}

const failed = results.filter((r) => !r.ok).length;
console.log(`\n${results.length - failed}/${results.length} scenarios passed`);
process.exit(failed ? 1 : 0);
