// Drives tests/yumon.feature. The logit scenario loads the model in this process on Dawn; the rest
// start the real server (node server/main.ts, crawler idle on a temp PGlite) and talk HTTP to it.
// Needs models/yumon-shinebird-maxfly-int8 (npm run link:yumon) and a WebGPU adapter.
// Usage: node tests/yumon.test.mjs
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const MODEL_DIR = path.join(ROOT, "models", "yumon-shinebird-maxfly-int8");
const reference = JSON.parse(await fs.readFile(path.join(MODEL_DIR, "reference.json"), "utf8"));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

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
  }
}

console.log("Feature: Yumon chat on the server");

await scenario("int8 logits on Dawn stay close to the Burn f32 export", async () => {
  const hf = await import("hyperfield");
  const { loadYumon } = await import("../server/yumon/runtime.ts");
  const l = await loadYumon(MODEL_DIR, "webgpu");
  let maxErr = 0;
  let agree = 0;
  let positions = 0;
  // Only the first cases carry teacher-forced logits (export_dec_safetensors REPLIES).
  for (const c of reference.cases.filter((c) => c.logits)) {
    const got = await hf.scope(async () => hf.noGrad(() => l.yumon.model.logitsFor(c.tokens)).data());
    const vocab = got.length / c.tokens.length;
    c.logits.forEach((row, t) => {
      let [best, bestRef] = [0, 0];
      for (let v = 0; v < vocab; v++) {
        maxErr = Math.max(maxErr, Math.abs(got[t * vocab + v] - row[v]));
        if (got[t * vocab + v] > got[t * vocab + best]) best = v;
        if (row[v] > row[bestRef]) bestRef = v;
      }
      agree += best === bestRef ? 1 : 0;
      positions++;
    });
  }
  console.log(`    ${l.adapter}: max logit err ${maxErr.toFixed(4)}, argmax = f32 on ${agree}/${positions}`);
  assert.ok(maxErr < 0.5, `max logit error ${maxErr}`);
  assert.ok(agree / positions >= 0.95, `argmax agreement ${agree}/${positions}`);
});

// ---- server -----------------------------------------------------------------------------------

const PORT = 19500 + Math.floor(Math.random() * 400);
const API = `http://127.0.0.1:${PORT}`;
const TMP = await fs.mkdtemp(path.join(os.tmpdir(), "yumon-chat-"));
const seedFile = path.join(TMP, "seeds.json");
await fs.writeFile(seedFile, "[]");
const serverLog = [];
const proc = spawn(process.execPath, ["server/main.ts"], {
  cwd: ROOT,
  env: { ...process.env, PORT: String(PORT), PGLITE_DIR: path.join(TMP, "db"), SEED_FILE: seedFile, DATABASE_URL: "", YUMON: "on", YUMON_BACKEND: "webgpu" },
  stdio: ["ignore", "pipe", "pipe"],
});
proc.stdout.on("data", (d) => serverLog.push(String(d)));
proc.stderr.on("data", (d) => serverLog.push(String(d)));

async function api(method, p, body) {
  const res = await fetch(API + p, { method, headers: { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
  const json = await res.json();
  return { status: res.status, json };
}
const chat = async (body) => {
  const { status, json } = await api("POST", "/api/yumon/chat", body);
  assert.equal(status, 200, JSON.stringify(json));
  return json;
};

/** Reads an SSE response into [{event, data}]. */
async function streamEvents(body) {
  const res = await fetch(API + "/api/yumon/chat/stream", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  assert.equal(res.status, 200);
  const events = [];
  for (const block of (await res.text()).split("\n\n")) {
    const event = /^event: (.*)$/m.exec(block)?.[1];
    const data = /^data: (.*)$/m.exec(block)?.[1];
    if (event && data) events.push({ event, data: JSON.parse(data) });
  }
  return events;
}

try {
  await scenario("Background: server started, Yumon ready on Dawn", async () => {
    const deadline = Date.now() + 120_000;
    let info;
    while (Date.now() < deadline) {
      info = await api("GET", "/api/yumon").then((r) => r.json, () => null);
      if (info && info.status !== "loading" && info.status !== "off") break;
      await sleep(500);
    }
    assert.equal(info?.status, "ready", JSON.stringify(info));
    assert.equal(info.backend, "webgpu");
    assert.notEqual(info.adapter, "cpu");
    assert.equal(info.weights, "model-int8.safetensors");
    assert.ok(info.fileBytes > 11e6 && info.fileBytes < 13e6, `file ${info.fileBytes}`);
    console.log(`    ${info.adapter}, ${(info.fileBytes / 1e6).toFixed(1)} MB file, ${(info.deviceBytes / 1e6).toFixed(1)} MB on device, loaded in ${info.loadMs} ms`);
  });

  await scenario("Greedy replies match the f32 export's greedy replies", async () => {
    for (const c of reference.cases) {
      const r = await chat({ message: c.prompt, temperature: 0, maxTokens: 40 });
      console.log(`    ${JSON.stringify(c.prompt)} -> ${JSON.stringify(r.text)} (${r.tokens} tokens, ${r.msPerToken.toFixed(1)} ms/token, prefill ${r.prefillMs.toFixed(0)} ms)`);
      assert.equal(r.text, c.greedyText);
    }
  });

  await scenario("A streamed reply grows and ends with the full reply", async () => {
    const events = await streamEvents({ message: "Tell me about friendship.", seed: 7, maxTokens: 40 });
    const texts = events.filter((e) => e.event === "text").map((e) => e.data.text);
    const done = events.find((e) => e.event === "done")?.data;
    assert.ok(texts.length >= 2, `${texts.length} text events`);
    assert.ok(done, JSON.stringify(events.at(-1)));
    assert.equal(done.text, texts.at(-1));
    assert.ok(done.tokens > 0 && done.msPerToken > 0);
  });

  await scenario("Earlier turns go into the prompt", async () => {
    const memories = [
      { human: "hi yumon", yumon: "hello! how are you?" },
      { human: "i am good. i like plants.", yumon: "plants are nice." },
    ];
    const r = await chat({ message: "what do i like?", memories, seed: 3 });
    assert.equal(r.memories, 2);
    assert.equal(r.message, "what do i like?");
  });

  await scenario("Concurrent requests take turns and seeds are reproducible", async () => {
    const before = (await api("GET", "/api/yumon")).json.served;
    const body = { message: "What is the universe?", seed: 42, temperature: 0.9, topK: 10, maxTokens: 30 };
    const replies = await Promise.all([chat(body), chat(body), chat(body)]);
    assert.equal(new Set(replies.map((r) => r.text)).size, 1, JSON.stringify(replies.map((r) => r.text)));
    assert.equal((await api("GET", "/api/yumon")).json.served, before + 3);
  });

  await scenario("Malformed requests are refused", async () => {
    for (const body of [{}, { message: "  " }, { message: "hi", temperature: 9 }, { message: "hi", memories: [{ human: 1 }] }]) {
      const { status, json } = await api("POST", "/api/yumon/chat", body);
      assert.equal(status, 400, JSON.stringify(body));
      assert.ok(json.error, JSON.stringify(json));
    }
  });
} finally {
  proc.kill();
  await sleep(500);
  await fs.rm(TMP, { recursive: true, force: true }).catch(() => {});
}

const failed = results.filter((r) => !r.ok).length;
console.log(`\n${results.length - failed}/${results.length} scenarios passed`);
if (failed) {
  console.log("--- server log ---\n" + serverLog.join("").slice(-4000));
  process.exit(1);
}
process.exit(0);
