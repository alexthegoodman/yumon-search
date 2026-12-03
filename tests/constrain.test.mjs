// Offline checks for grammar-constrained decoding (server/yumon/constrain.ts). No GPU, no server.
//   1. Sound: every training sample of every Gherkin specialist (../yumon-pet/training-cache/<dataset>,
//      first 300 each), fed token by token after its header, is allowed at every step and may end.
//   2. Strict: off-grammar lines, an opening "and", a late "background:" and EOS mid-slot are refused.
//   3. Cheap enough: the worst case (every candidate in the vocabulary checked) per step.
// Usage: node tests/constrain.test.mjs   (needs models/ from npm run link:studio)
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as hf from "hyperfield";
import { compileGrammar, constraint } from "../server/yumon/constrain.ts";
import { tokenTextTable } from "../server/yumon/model.ts";
import { SPECIALISTS } from "../server/studio/specialists.ts";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const MODELS = path.join(ROOT, "models");
const CACHE = path.join(ROOT, "..", "yumon-pet", "training-cache");
const DATASET = { idea: "gherkin-idea", ml_arch: "gherkin-ml-arch", game_logic: "gherkin-game", crud_api: "gherkin-crud-api", ui_logic: "gherkin-ui-logic", short_article: "gherkin-article", motion_video: "gherkin-motion", asset_3d: "gherkin-3d-v3" };
const SAMPLES = 300;

const results = [];
async function scenario(name, fn) {
  try {
    await fn();
    results.push(true);
    console.log(`  [PASS] ${name}`);
  } catch (err) {
    results.push(false);
    console.error(`  [FAIL] ${name}\n    ${String(err.message).replaceAll("\n", "\n    ")}`);
  }
}

const load = (id) => {
  const dir = path.join(MODELS, `${SPECIALISTS[id].model}-int8`);
  const tok = hf.text.Tokenizer.fromJSON(fs.readFileSync(path.join(dir, "tokenizer.json"), "utf8"));
  const grammar = compileGrammar(JSON.parse(fs.readFileSync(path.join(dir, "grammar.json"), "utf8")).templates);
  return { tok, grammar, texts: tokenTextTable(tok, 8192) };
};

console.log("Feature: Grammar-constrained decoding");

await scenario("Every training sample stays allowed, token by token", () => {
  const problems = [];
  for (const [id, dataset] of Object.entries(DATASET)) {
    const file = path.join(CACHE, dataset, "units.jsonl");
    if (!fs.existsSync(file)) {
      problems.push(`${id}: no ${file}`);
      continue;
    }
    const { tok, grammar, texts } = load(id);
    const units = fs.readFileSync(file, "utf8").split("\n").filter(Boolean).slice(0, SAMPLES).map((l) => JSON.parse(l).text);
    let tokens = 0;
    for (const [n, text] of units.entries()) {
      const ids = tok.encode(text, { addSpecialTokens: false });
      // The prompt: whole tokens up to the end of the header (the first blank line).
      const header = text.toLowerCase().indexOf("\n\n") + 2;
      let k = 0;
      let len = 0;
      while (k < ids.length && len < header) len += texts[ids[k++]].length;
      const c = constraint(grammar, ids.slice(0, k).map((i) => texts[i]).join(""));
      let sofar = "";
      for (const i of ids.slice(k)) {
        if (!c.allows(texts[i])) {
          problems.push(`${id} #${n}: refused ${JSON.stringify(texts[i])} after ${JSON.stringify(sofar.split("\n").at(-1))}`);
          break;
        }
        c.push(texts[i]);
        sofar += texts[i];
        tokens++;
      }
      if (!problems.some((p) => p.startsWith(`${id} #${n}:`)) && !c.canEnd()) problems.push(`${id} #${n}: may not end after ${JSON.stringify(sofar.slice(-60))}`);
      if (problems.length > 12) break;
    }
    console.log(`    ${id}: ${units.length} samples, ${tokens} tokens`);
  }
  assert.deepEqual(problems, []);
});

await scenario("Off-grammar continuations are refused", () => {
  const { grammar } = load("idea");
  const opening = "feature: a tool for bakers\n  a tool for bakers\n\n  background:\n    given the target user is a baker\n\n  scenario: core user loop\n";
  const c = () => constraint(grammar, opening);
  assert.ok(c().allows("    given the user needs fresh bread\n"), "an on-grammar step");
  assert.ok(!c().allows("    given the moon is made of cheese\n"), "an invented step");
  assert.ok(!c().allows("    given the moon"), "an invented step, unfinished");
  assert.ok(!c().allows("    then the user needs fresh bread\n"), "a Given template under Then");
  assert.ok(constraint(grammar, opening.replace("\n\n  scenario: core user loop\n", "\n")).allows("    and the user needs bread\n"), "and continues given");
  assert.ok(!c().allows("    and the user needs bread\n"), "and cannot open a block");
  assert.ok(!c().allows("  background:\n"), "background after a scenario");
  assert.ok(!c().allows("  scenario: a plan for world peace\n"), "an invented scenario title");
  assert.ok(c().allows("  scenario: revenue model\n"), "a trained scenario title");
  const mid = constraint(grammar, opening + "    given the user needs");
  assert.ok(!mid.canEnd(), "EOS before the slot is filled");
  assert.ok(constraint(grammar, opening + "    given the user needs bread\n").canEnd(), "EOS at a line boundary");
  // Header lines are free; whatever the user typed is never judged.
  assert.ok(constraint(grammar, "feature: x\n  anything at all").allows(" goes here\n"), "header is free");
  assert.ok(constraint(grammar, opening + "    given whatever the user typed").allows(" and more\n"), "an off-grammar prompt line runs free to its end");
});

await scenario("Repeated part names are numbered and references name a real part", () => {
  const { grammar } = load("asset_3d");
  const opening = "feature: fox companion\n  a 3d creature model of a fox companion\n\n  background:\n    given the asset is 100 wide, 53 tall and 100 deep\n    and the primary material is matte walnut\n\n";
  const first = opening + "  scenario: add the main horn\n    when the main horn is added\n    then create a box of size 4 by 60 by 2 in primary\n    and place it 1 back, 2 up\n\n";
  const again = constraint(grammar, first + "  scenario: add the main horn");
  assert.ok(!again.allows("\n"), "a repeated title cannot end as written");
  assert.equal(again.amend("\n"), " 1\n", "it gets the next number");
  assert.equal(constraint(grammar, first + "  scenario: add the tail").amend("\n"), null, "a new name is left alone");
  const second = first + "  scenario: add the main horn 1\n";
  assert.ok(!constraint(grammar, second).allows("    when the main horn is added\n"), "when must name this scenario's part");
  assert.ok(constraint(grammar, second).allows("    when the main horn 1 is added\n"));
  assert.ok(!constraint(grammar, second + "    when the main horn").allows(" is"), "the number is forced mid-line");
  const body = second + "    when the main horn 1 is added\n    then create a box of size 3 by 60 by 2 in primary\n";
  assert.ok(constraint(grammar, body).allows("    and set it on the bottom of the main horn\n"), "an earlier part");
  assert.ok(constraint(grammar, body).allows("    and set it on the top of the main horn, 1 back\n"), "an earlier part, with an offset");
  assert.ok(!constraint(grammar, body).allows("    and set it on the bottom of the main horn 1\n"), "not itself");
  assert.ok(!constraint(grammar, body).allows("    and set it on the top of the zz"), "an unknown part, refused mid-name");
  const third = constraint(grammar, body + "    and set it on the bottom of the main horn\n\n  scenario: add the main horn");
  assert.equal(third.amend("\n"), " 2\n", "numbers keep counting");
});

await scenario("Checking every candidate in the vocabulary stays cheap", () => {
  const { grammar, texts } = load("ui_logic");
  const opening = "feature: note editor\n  as a user\n  i want to keep notes together\n  so that i can find them later\n\n  background:\n    given i am logged in as a user\n\n  scenario: create a note\n    given i am on the new note page\n";
  const cases = [opening, opening + "    when i ", opening + "    when i fill in \"title\" with \"groceries\"\n    then i should "];
  const times = cases.map((p) => {
    const c = constraint(grammar, p);
    const t0 = performance.now();
    let n = 0;
    for (let i = 3; i < texts.length; i++) if (texts[i] && c.allows(texts[i])) n++;
    return { ms: performance.now() - t0, allowed: n };
  });
  console.log(`    full vocab scan (ui_logic, ${Object.values(grammar.steps).flat().length} step templates): ${times.map((t) => `${t.ms.toFixed(1)} ms / ${t.allowed} allowed`).join(", ")}`);
  assert.ok(times.every((t) => t.ms < 50), "a full scan should stay well under a token's 31-36 ms");
});

const failed = results.filter((ok) => !ok).length;
console.log(`\n${results.length - failed}/${results.length} scenarios passed`);
process.exit(failed ? 1 : 0);
