// Offline check that Studio and the checkpoints agree on the grammar. Run after every
// `npm run link:studio` (new weights = possibly new templates):
//   1. every Gherkin specialist's model folder has a grammar.json (format 1, templates present)
//   2. every template key a renderer reads (first(ls, "g.x"), l.m?.key === "w.y", ...) exists
//      in the grammar of the station that renderer draws, so a renamed or dropped template in
//      yumon-pet fails here instead of silently blanking part of a sheet
// Usage: node tests/studio-grammar.test.mjs
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { SPECIALISTS } from "../server/studio/specialists.ts";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const MODELS = path.resolve(ROOT, process.env.STUDIO_MODELS_DIR ?? "models");
const RENDER = path.join(ROOT, "src", "studio", "render");

const results = [];
function scenario(name, fn) {
  try {
    fn();
    results.push(true);
    console.log(`  [PASS] ${name}`);
  } catch (err) {
    results.push(false);
    console.error(`  [FAIL] ${name}\n    ${String(err.message).replaceAll("\n", "\n    ")}`);
  }
}

console.log("Feature: Studio grammar comes from the checkpoints");
const grammars = {};
scenario("Every Gherkin specialist ships its grammar.json", () => {
  const missing = [];
  for (const s of Object.values(SPECIALISTS)) {
    if (s.mode !== "gherkin") continue;
    const file = path.join(MODELS, `${s.model}-int8`, "grammar.json");
    if (!fs.existsSync(file)) {
      missing.push(`${s.id} (${file})`);
      continue;
    }
    const g = JSON.parse(fs.readFileSync(file, "utf8"));
    assert.equal(g.format, 1, `${file}: format`);
    assert.ok(Object.keys(g.templates ?? {}).length, `${file}: no templates`);
    grammars[s.id] = g;
  }
  assert.deepEqual(missing, [], "rerun yumon-pet export_dec_safetensors and npm run link:studio");
});

scenario("Every template key a renderer reads is in its station's grammar", () => {
  const problems = [];
  for (const file of fs.readdirSync(RENDER).filter((f) => f.endsWith(".tsx"))) {
    const src = fs.readFileSync(path.join(RENDER, file), "utf8");
    const station = /\blines\("([a-z_0-9]+)"/.exec(src)?.[1];
    if (!station) continue;
    const g = grammars[station];
    if (!g) {
      problems.push(`${file}: no grammar for ${station}`);
      continue;
    }
    const keys = new Set(Object.keys(g.templates).map((k) => k.replace(/~1$/, "")));
    const used = new Set([...src.matchAll(/"((?:g|w|t_)\.[a-z0-9_]+)"/g)].map((m) => m[1]));
    for (const k of used) if (!keys.has(k)) problems.push(`${file} reads ${k}, not in ${station}'s grammar (${g.generator}, ${g.sha256.slice(0, 12)})`);
    console.log(`    ${file}: ${used.size} keys vs ${station} (${keys.size} templates)`);
  }
  assert.deepEqual(problems, []);
});

const failed = results.filter((ok) => !ok).length;
console.log(`\n${results.length - failed}/${results.length} scenarios passed`);
process.exit(failed ? 1 : 0);
