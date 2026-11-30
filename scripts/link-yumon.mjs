// Copies the int8 Yumon checkpoint (config.json, tokenizer.json, model-int8.safetensors, reference.json) from
// hyperfield/public/models/<name> into models/<name>-int8/ for the server. models/ is gitignored.
// The source comes from yumon-pet export_dec_safetensors + hyperfield `npm run quantize:yumon`.
// Usage: npm run link:yumon [-- <hyperfield model dir, default ../hyperfield/public/models/yumon-shinebird-maxfly>]
import { copyFileSync, existsSync, mkdirSync, statSync } from "node:fs";
import { basename, join, resolve } from "node:path";

const root = join(import.meta.dirname, "..");
const src = resolve(process.argv[2] ?? join(root, "..", "hyperfield", "public", "models", "yumon-shinebird-maxfly"));
const out = join(root, "models", `${basename(src)}-int8`);
mkdirSync(out, { recursive: true });

// reference.json (Burn f32 logits + greedy replies) is only for tests/yumon.test.mjs.
for (const file of ["config.json", "tokenizer.json", "model-int8.safetensors", "reference.json"]) {
  const from = join(src, file);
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
