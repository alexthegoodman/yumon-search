// Grammar lock on vs off, per station: the same briefs and seeds both ways, scored by how many
// step lines and scenario titles land on the checkpoint's grammar (what the renderers can read).
// Runs the specialists in-process on the server's backend (no HTTP server). Keep it targeted:
// each run is up to --max-tokens tokens on the GPU.
//
//   node scripts/eval-constrain.mjs [--stations idea,crud_api] [--seeds 2] [--max-tokens 300] [--temperature 0.8]
//
// The station's example brief plus a few extra briefs per station (BRIEFS) are used; writes a
// JSON report to test-output/eval-constrain-<time>.json. Same flags + same checkpoints = same
// numbers, so it doubles as the per-station baseline when the models are retrained.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { StudioService } from "../server/studio/service.ts";
import { readGrammar } from "../server/studio/grammar.ts";
import { SPECIALISTS } from "../server/studio/specialists.ts";
import { STATIONS } from "../src/studio/stations.ts";
import { parse } from "../src/studio/gherkin.ts";
import { match, setGrammar } from "../src/studio/grammar.ts";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const args = Object.fromEntries(process.argv.slice(2).reduce((acc, a, i, all) => (a.startsWith("--") && acc.push([a.slice(2), all[i + 1]]), acc), []));
const stations = (args.stations ?? "idea,crud_api,ui_logic,asset_3d").split(",");
const seeds = Number(args.seeds ?? 2);
const maxTokens = Number(args["max-tokens"] ?? 300);
const temperature = Number(args.temperature ?? 0.8);

const BRIEFS = {
  idea: [{ pitch: "A budgeting app for freelancers with irregular income" }],
  crud_api: [{ resource: "invoices" }],
  ui_logic: [{ entity: "bookmarks", role: "researcher" }],
  asset_3d: [{ kind: "prop", object: "street lamp" }],
  ml_arch: [{ family: "transformer", task: "sentiment analysis" }],
  short_article: [{ kind: "howto", topic: "home composting" }],
  motion_video: [{ kind: "social reel", subject: "coffee subscription", duration: "10" }],
  game_logic: [{ title: "Moth Lantern", pitch: "Guide a moth between lanterns before dawn" }],
};

const grammars = {};
for (const id of stations) {
  const g = await readGrammar(path.join(ROOT, "models", `${SPECIALISTS[id].model}-int8`));
  if (!g) throw new Error(`${id}: no grammar.json (npm run link:studio)`);
  grammars[id] = g;
}
setGrammar(grammars);

function score(id, prompt, text, ended) {
  // A run cut by maxTokens ends mid-line: that line is unfinished, not off the grammar.
  if (ended === "length" && !text.endsWith("\n")) text = text.slice(0, text.lastIndexOf("\n") + 1);
  const spec = parse(prompt + text);
  const promptSpec = parse(prompt);
  // Only what the model wrote: skip the steps and titles the opening already had.
  const skipSteps = promptSpec.background.length + promptSpec.scenarios.reduce((n, s) => n + s.steps.length, 0);
  const steps = [...spec.background, ...spec.scenarios.flatMap((s) => s.steps)].slice(skipSteps);
  const titles = spec.scenarios.slice(promptSpec.scenarios.length).map((s) => s.title);
  const titleRe = Object.entries(grammars[id].templates).filter(([k]) => k.startsWith("t.")).map(([, t]) => new RegExp(`^${t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\\\{\w+\\\}/g, ".+?")}$`, "i"));
  return {
    steps: steps.length,
    onSteps: steps.filter((s) => match(id, s.text)).length,
    titles: titles.length,
    onTitles: titles.filter((t) => titleRe.some((re) => re.test(`Scenario: ${t}`))).length,
  };
}

const log = () => {};
const studio = new StudioService(log);
const runs = [];
for (const id of stations) {
  const station = STATIONS.find((s) => s.id === id);
  const briefs = [station.example, ...(BRIEFS[id] ?? [])];
  for (const [b, brief] of briefs.entries()) {
    const prompt = station.opening(brief);
    for (let seed = 1; seed <= seeds; seed++) {
      for (const constrain of [false, true]) {
        const r = await studio.run({ specialist: id, text: prompt, options: {}, temperature, maxTokens, seed, constrain });
        const s = score(id, prompt, r.text, r.ended);
        runs.push({ station: id, brief: b, seed, constrain, ...s, tokens: r.tokens, ended: r.ended, msPerToken: r.msPerToken, overridden: r.overridden ?? null, text: r.text });
        console.log(`${id.padEnd(13)} brief ${b} seed ${seed} ${constrain ? "lock" : "free"}: steps ${s.onSteps}/${s.steps} titles ${s.onTitles}/${s.titles} · ${r.tokens} tok ${r.ended} · ${r.msPerToken.toFixed(1)} ms/tok${constrain ? ` · ${r.overridden} masked` : ""}`);
      }
    }
  }
}

console.log("\nstation        mode  steps on grammar   titles on grammar   ms/token   masked/run");
const sum = (xs, f) => xs.reduce((n, x) => n + f(x), 0);
for (const id of stations) {
  for (const constrain of [false, true]) {
    const rs = runs.filter((r) => r.station === id && r.constrain === constrain);
    const pct = (a, b) => (b ? `${((100 * a) / b).toFixed(1)}%` : "-");
    console.log(
      `${id.padEnd(14)} ${constrain ? "lock" : "free"}  ${`${pct(sum(rs, (r) => r.onSteps), sum(rs, (r) => r.steps))} of ${sum(rs, (r) => r.steps)}`.padEnd(18)} ${`${pct(sum(rs, (r) => r.onTitles), sum(rs, (r) => r.titles))} of ${sum(rs, (r) => r.titles)}`.padEnd(19)} ${(sum(rs, (r) => r.msPerToken) / rs.length).toFixed(1).padEnd(10)} ${constrain ? (sum(rs, (r) => r.overridden) / rs.length).toFixed(1) : "-"}`,
    );
  }
}
const out = path.join(ROOT, "test-output", `eval-constrain-${Date.now()}.json`);
fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(out, JSON.stringify({ stations, seeds, maxTokens, temperature, runs }, null, 2));
console.log(`\nwrote ${path.relative(ROOT, out)}`);
process.exit(0);
