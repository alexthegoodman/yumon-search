// Drives tests/asset-view.feature: Studio's AssetView against a 3D dataset's own grammar and samples,
// with no server and no model. Builds tests/support/asset-harness with Vite, serves it, and runs it
// in the system Chrome (SwiftShader WebGL, like tests/studio.test.mjs).
// Usage: node tests/asset-view.test.mjs
//   ASSET_DATA=<dataset dir with units.jsonl + grammar.json>  (default ../yumon-pet/training-cache/gherkin-3d-v3)
//   ASSET_SAMPLES=300  SCREENSHOT_DIR=test-output
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "vite";
import react from "@vitejs/plugin-react";
import { chromium } from "playwright-core";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DATA = path.resolve(ROOT, process.env.ASSET_DATA ?? "../yumon-pet/training-cache/gherkin-3d-v3");
const SAMPLES = Number(process.env.ASSET_SAMPLES ?? 300);
const SHOTS = process.env.SCREENSHOT_DIR ?? path.join(ROOT, "test-output");
const OUT = path.join(ROOT, "test-output", "asset-harness");
fs.mkdirSync(SHOTS, { recursive: true });

const grammar = JSON.parse(fs.readFileSync(path.join(DATA, "grammar.json"), "utf8"));
const units = fs.readFileSync(path.join(DATA, "units.jsonl"), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));

const results = [];
let page;
async function scenario(name, fn) {
  try {
    await fn();
    results.push(true);
    console.log(`  [PASS] ${name}`);
  } catch (err) {
    results.push(false);
    console.error(`  [FAIL] ${name}\n    ${String(err.message).replaceAll("\n", "\n    ")}`);
    await page?.screenshot({ path: path.join(SHOTS, `fail-asset-view-${name.replace(/\W+/g, "-")}.png`), fullPage: true }).catch(() => {});
  }
}

await build({
  root: path.join(ROOT, "tests", "support", "asset-harness"),
  base: "./",
  logLevel: "warn",
  plugins: [react()],
  build: { outDir: OUT, emptyOutDir: true, chunkSizeWarningLimit: 4000 },
});
const TYPES = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css" };
const server = http.createServer((req, res) => {
  const file = path.join(OUT, decodeURIComponent(new URL(req.url, "http://x").pathname).replace(/^\/$/, "/index.html"));
  if (!file.startsWith(OUT) || !fs.existsSync(file)) return res.writeHead(404).end();
  res.writeHead(200, { "content-type": TYPES[path.extname(file)] ?? "application/octet-stream" }).end(fs.readFileSync(file));
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const URL_ = `http://127.0.0.1:${server.address().port}/`;

const browser = await chromium.launch({ channel: "chrome", headless: true, args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
try {
  page = await (await browser.newContext({ viewport: { width: 1260, height: 1000 } })).newPage();
  page.on("pageerror", (e) => console.error("    page error:", e.message));
  await page.goto(URL_);
  await page.waitForFunction(() => window.ready === true);
  await page.evaluate((t) => window.setup(t), grammar.templates);

  console.log(`Feature: Studio's 3D asset view draws what the spec says (${path.relative(ROOT, DATA)}, ${units.length} samples)`);

  await scenario(`Every sample is understood and every part is placed (first ${Math.min(SAMPLES, units.length)})`, async () => {
    const problems = [];
    for (const u of units.slice(0, SAMPLES)) {
      const r = await page.evaluate((t) => window.report(t), u.text);
      const where = `${u.file} (${u.domain})`;
      if (r.unmatched.length) problems.push(`${where}: unmatched ${JSON.stringify(r.unmatched.slice(0, 2))}`);
      if (!r.parts.length) problems.push(`${where}: no parts`);
      if (r.orphans.length) problems.push(`${where}: no parent for ${r.orphans.join(", ")}`);
      if (r.outside.length) problems.push(`${where}: outside the box: ${r.outside.join(", ")}`);
      if (r.box) {
        // Width/depth are the span, height is from the ground; nothing below it.
        const [lo, hi] = [r.bounds.min, r.bounds.max];
        const off = [Math.abs(hi[0] - lo[0] - r.box.w), Math.abs(hi[1] - r.box.h), Math.abs(hi[2] - lo[2] - r.box.d), Math.max(0, -lo[1])];
        // 0.06 world units for v2; v3's whole units round each size, so 1% of the largest side.
        if (Math.max(...off) > Math.max(0.06, 0.01 * Math.max(r.box.w, r.box.h, r.box.d))) problems.push(`${where}: parts span ${lo.map((v) => v.toFixed(2))}..${hi.map((v) => v.toFixed(2))}, box ${r.box.w} x ${r.box.h} x ${r.box.d}`);
      }
    }
    assert.equal(problems.length, 0, `${problems.length} problems:\n${problems.slice(0, 15).join("\n")}`);
  });

  await scenario("A contact sheet of different assets renders", async () => {
    const picks = [];
    const seen = new Set();
    for (const u of units) {
      if (seen.has(u.domain)) continue;
      seen.add(u.domain);
      picks.push(u.text);
      if (picks.length === 24) break;
    }
    await page.evaluate((t) => window.show(t, true), picks);
    await page.waitForFunction((n) => document.querySelectorAll(".asset-view img").length === n, picks.length, { timeout: 60_000 });
    const blank = await page.evaluate(async () => {
      const out = [];
      for (const img of document.querySelectorAll(".asset-view img")) {
        await img.decode();
        const c = Object.assign(document.createElement("canvas"), { width: 64, height: 46 });
        const g = c.getContext("2d");
        g.drawImage(img, 0, 0, 64, 46);
        const d = g.getImageData(0, 0, 64, 46).data;
        let lit = 0;
        for (let i = 3; i < d.length; i += 4) if (d[i] > 0 && d[i - 1] + d[i - 2] + d[i - 3] > 120) lit++;
        out.push(lit);
      }
      return out;
    });
    assert.ok(blank.every((n) => n > 20), `lit pixels per still: ${blank}`);
    await page.screenshot({ path: path.join(SHOTS, "asset-view-sheet.png"), fullPage: true });
  });

  await scenario("The live view orbits a model", async () => {
    await page.evaluate((t) => window.show([t], false), units[0].text);
    await page.waitForSelector(".asset-view canvas");
    assert.ok((await page.locator(".asset-parts li b").count()) >= 2, "parts listed");
    assert.equal(await page.locator(".asset-part-warn").count(), 0, "no part flagged");
    await page.waitForTimeout(600);
    await page.screenshot({ path: path.join(SHOTS, "asset-view-live.png") });
  });
} finally {
  await browser.close();
  server.close();
}
const failed = results.filter((ok) => !ok).length;
console.log(`\n${results.length - failed}/${results.length} scenarios passed`);
process.exit(failed ? 1 : 0);
