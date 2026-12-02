// Copies the int8 Yumon checkpoint (config.json, tokenizer.json, model-int8.safetensors, reference.json,
// grammar.json when there is one) from
// hyperfield/public/models/<name> into models/<name>-int8/ for the server. models/ is gitignored.
// The source comes from yumon-pet export_dec_safetensors + hyperfield `npm run quantize:yumon`.
// Usage: npm run link:yumon [-- <hyperfield model dir>...] (default ../hyperfield/public/models/yumon-shinebird-maxfly)
//        npm run link:studio  (the Studio specialists: yumon-studio-* and yumon-gherkin-game-maxfly)
import { copyFileSync, existsSync, mkdirSync, readdirSync, rmSync, statSync } from "node:fs";
import { basename, join, resolve } from "node:path";

const root = join(import.meta.dirname, "..");
const models = join(root, "..", "hyperfield", "public", "models");
const args = process.argv.slice(2);
const srcs =
  args[0] === "--studio"
    ? [...readdirSync(models).filter((n) => n.startsWith("yumon-studio-")), "yumon-gherkin-game-maxfly"].map((n) => join(models, n))
    : (args.length ? args : [join(models, "yumon-shinebird-maxfly")]).map((a) => resolve(a));
for (const src of srcs) link(src);

function link(src) {
const out = join(root, "models", `${basename(src)}-int8`);
mkdirSync(out, { recursive: true });

// reference.json (Burn f32 logits + greedy replies) is only for tests/yumon.test.mjs.
// grammar.json (Gherkin specialists only): the step templates the checkpoint was trained on.
for (const file of ["config.json", "tokenizer.json", "model-int8.safetensors", "reference.json", "grammar.json"]) {
  const from = join(src, file);
  if (file === "grammar.json" && !existsSync(from)) {
    rmSync(join(out, file), { force: true });
    continue;
  }
  if (!existsSync(from)) {
    console.error(`missing ${from}`);
    process.exit(1);
  }
  const to = join(out, file);
  if (existsSync(to) && statSync(to).size === statSync(from).size && statSync(to).mtimeMs >= statSync(from).mtimeMs) {
    console.log(`have ${file}`);
    continue;
  }
  copyFileSync(from, to);
  console.log(`copied ${file} (${(statSync(to).size / 1e6).toFixed(1)} MB)`);
}
console.log(`-> ${out}`);
}
