// How the asset_3d specialist names its parts under the grammar lock: per run, the scenario titles,
// how many extend an earlier name (near-repeats) and how many copy an earlier scenario's geometry.
// In-process, no HTTP server.
//   node scripts/eval-part-names.mjs [--seeds 2] [--max-tokens 700] [--temperature 0.8] [--label x]
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { StudioService } from "../server/studio/service.ts";
import { STATIONS } from "../src/studio/stations.ts";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const args = Object.fromEntries(process.argv.slice(2).reduce((acc, a, i, all) => (a.startsWith("--") && acc.push([a.slice(2), all[i + 1]]), acc), []));
const seeds = Number(args.seeds ?? 2);
const maxTokens = Number(args["max-tokens"] ?? 700);
const temps = (args.temperature ?? "0,0.8").split(",").map(Number);
const BRIEFS = [
  { kind: "prop", object: "teapot" }, { kind: "furniture", object: "office chair" }, { kind: "vehicle", object: "go kart" },
  { kind: "creature", object: "fox companion" }, { kind: "building", object: "watch tower" }, { kind: "machine", object: "desk fan" },
  { kind: "instrument", object: "acoustic guitar" }, { kind: "weapon", object: "war hammer" },
];
const station = STATIONS.find((s) => s.id === "asset_3d");
const studio = new StudioService(() => {});
const runs = [];
for (const brief of BRIEFS) {
  for (const temperature of temps) {
    for (let seed = 1; seed <= (temperature ? seeds : 1); seed++) {
      const r = await studio.run({ specialist: "asset_3d", text: station.opening(brief), options: {}, temperature, maxTokens, seed });
      const blocks = r.text.split(/\n\s*scenario: add the /i).slice(1).map((b) => {
        const [title, ...rest] = b.split("\n");
        return { name: title.trim().toLowerCase(), body: rest.filter((l) => /^\s*(then|and)/i.test(l) && !/^\s*and (set|place)/i.test(l)).map((l) => l.trim().toLowerCase().replace(/^(then|and) /, "")).join("|") };
      });
      // A near-repeat extends an earlier name ("main panel 2", "main panel tip"); a copy has the
      // same create/repeat/mirror steps as an earlier scenario (placement aside).
      let near = 0, copies = 0;
      blocks.forEach((b, i) => {
        const before = blocks.slice(0, i);
        if (before.some((e) => b.name.startsWith(e.name + " "))) near++;
        if (before.some((e) => e.body === b.body)) copies++;
      });
      const row = { object: brief.object, temperature, seed, tokens: r.tokens, ended: r.ended, parts: blocks.length, unique: new Set(blocks.map((b) => b.name)).size, near, copies, longest: Math.max(...r.text.split("\n").map((l) => l.length)), names: blocks.map((b) => b.name), text: r.text };
      runs.push(row);
      console.log(`${brief.object.padEnd(16)} t${temperature} s${seed}: ${row.parts} parts, ${row.unique} distinct, ${near} near-repeats, ${copies} copied shapes, longest line ${row.longest} · ${r.tokens} tok ${r.ended}\n    ${row.names.join(" / ")}`);
    }
  }
}
const sum = (f) => runs.reduce((n, r) => n + f(r), 0);
console.log(`\n${runs.length} runs: ${sum((r) => r.parts)} parts, ${sum((r) => r.unique)} distinct names, ${sum((r) => r.near)} near-repeats, ${sum((r) => r.copies)} copied shapes`);
const out = path.join(ROOT, "test-output", `eval-part-names-${args.label ?? "run"}-${Date.now()}.json`);
fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(out, JSON.stringify(runs, null, 2));
console.log(`wrote ${path.relative(ROOT, out)}`);
process.exit(0);
