// Yumon on the server: the int8 checkpoint in YUMON_MODEL_DIR (default models/yumon-shinebird-maxfly-int8,
// filled by `npm run link:yumon`), on Hyperfield's WebGPU backend through Dawn (npm `webgpu`), or the
// CPU backend when YUMON_BACKEND=cpu. No silent fallback: if Dawn has no adapter, loading fails.
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as hf from "hyperfield";
import { type CompiledGrammar, constraint } from "./constrain.ts";
import { type Memory, type Yumon, type YumonConfig, TURN_STOPS, chatPromptIds, cleanReply, decodeText, fromStateDict, generate, rawPromptIds, weightBytes } from "./model.ts";

export const WEIGHTS = "model-int8.safetensors";
const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
export const MODEL_DIR = path.resolve(ROOT, process.env.YUMON_MODEL_DIR ?? "models/yumon-shinebird-maxfly-int8");

export type BackendName = "webgpu" | "cpu";
export interface Loaded {
  yumon: Yumon;
  backend: BackendName;
  /** Dawn adapter (vendor / architecture / description), or "cpu". */
  adapter: string;
  dir: string;
  loadMs: number;
  /** Bytes the weights take on the backend (packed int8 + f32 scales). */
  deviceBytes: number;
}

// Dawn's GPU object must outlive the device: if it is garbage collected, the process segfaults.
let dawn: GPU | null = null;

async function dawnDevice(): Promise<{ device: GPUDevice; adapter: string }> {
  const { create, globals } = await import("webgpu");
  Object.assign(globalThis, globals); // GPUBufferUsage, GPUMapMode, ... used by the backend
  dawn ??= create([]);
  const adapter = await dawn.requestAdapter({ powerPreference: "high-performance" });
  if (!adapter) throw new Error("Dawn found no WebGPU adapter (set YUMON_BACKEND=cpu to run on the CPU backend)");
  const device = await adapter.requestDevice({
    requiredLimits: {
      maxStorageBufferBindingSize: adapter.limits.maxStorageBufferBindingSize,
      maxBufferSize: adapter.limits.maxBufferSize,
    },
  });
  const i = adapter.info;
  return { device, adapter: [i.vendor, i.architecture, i.description].filter(Boolean).join(" / ") || "unknown" };
}

let backendReady: Promise<{ backend: BackendName; adapter: string }> | null = null;

/** Starts Hyperfield once per process; every model after the first shares the device. */
export function initBackend(backend: BackendName = (process.env.YUMON_BACKEND as BackendName) ?? "webgpu") {
  backendReady ??= (async () => {
    if (backend !== "webgpu" && backend !== "cpu") throw new Error(`YUMON_BACKEND must be webgpu or cpu, not ${backend}`);
    if (backend === "cpu") {
      await hf.init({ backend: "cpu" });
      return { backend, adapter: "cpu" };
    }
    const dawn = await dawnDevice();
    await hf.init({ backend: "webgpu", device: dawn.device });
    return { backend, adapter: dawn.adapter };
  })();
  backendReady.catch(() => (backendReady = null));
  return backendReady;
}

export async function loadYumon(dir = MODEL_DIR): Promise<Loaded> {
  const t0 = performance.now();
  const { backend, adapter } = await initBackend();
  const read = (f: string) =>
    fs.readFile(path.join(dir, f)).catch((e) => {
      throw new Error(`${path.join(dir, f)}: ${e.code ?? e.message} (run npm run link:yumon)`);
    });
  const [configFile, tokenizerFile, bytes] = await Promise.all([read("config.json"), read("tokenizer.json"), read(WEIGHTS)]);
  const config = JSON.parse(configFile.toString("utf8")).model as YumonConfig;
  const tokenizer = hf.text.Tokenizer.fromJSON(tokenizerFile.toString("utf8"));
  const model = fromStateDict(config, hf.io.loadSafetensors(new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength)));
  await hf.sync();
  const b = hf.getBackend();
  if (b instanceof hf.WebGpuBackend) b.trim(); // drop the random-init buffers loadStateDict replaced
  const yumon: Yumon = { model, tokenizer, config, variant: "int8", fileBytes: bytes.byteLength };
  return { yumon, backend, adapter, dir, loadMs: performance.now() - t0, deviceBytes: weightBytes(model) };
}

export interface ReplyOptions {
  /** 0 = greedy. Default 0.9. */
  temperature?: number;
  topK?: number;
  maxTokens?: number;
  /** Seed for sampling (default: time). */
  seed?: number;
  signal?: AbortSignal;
}
export interface Reply {
  text: string;
  /** The message as it went into the prompt (shortened when over-long). */
  message: string;
  tokens: number;
  /** Mean time between tokens, prefill left out. */
  msPerToken: number;
  prefillMs: number;
  /** Earlier turns that fit into the context. */
  memories: number;
  stopped: boolean;
}

class Stopped extends Error {}

/** One chat turn, the way indie-machine's runtime runs it: KV cache, top-10 at 0.9 unless told otherwise. */
export async function reply(yumon: Yumon, prompt: string, memories: Memory[], onText: (text: string) => void, opts: ReplyOptions = {}): Promise<Reply> {
  const { temperature = 0.9, topK = 10, maxTokens = 120, seed, signal } = opts;
  const chat = chatPromptIds(yumon.tokenizer, prompt, memories, yumon.config.max_seq_len);
  let raw = "";
  let tokens = 0;
  let stopped = false;
  let stepTimes: number[] = [];
  const at: number[] = [performance.now()];
  try {
    const out = await generate(yumon, chat.ids, {
      maxTokens,
      temperature,
      topK,
      rng: new hf.Rng((seed ?? Date.now()) >>> 0),
      kvCache: true,
      stop: TURN_STOPS,
      onToken: (ids, text) => {
        at.push(performance.now());
        raw = text;
        tokens = ids.length;
        onText(cleanReply(text));
        if (signal?.aborted) throw new Stopped();
      },
    });
    raw = out.text;
    stepTimes = out.stepTimes;
  } catch (e) {
    if (!(e instanceof Stopped)) throw e;
    stopped = true;
  }
  const span = at.length > 2 ? at.slice(1) : at;
  const msPerToken = (span[span.length - 1] - span[0]) / Math.max(1, span.length - 1);
  const prefillMs = stepTimes.length ? stepTimes[0] * 1000 : at.length > 1 ? at[1] - at[0] : 0;
  return { text: cleanReply(raw), message: chat.message, tokens, msPerToken, prefillMs, memories: chat.memories, stopped };
}

export interface Continuation {
  /** The continuation only (the prompt is not repeated). */
  text: string;
  tokens: number;
  promptTokens: number;
  /** "eos" = the model ended it; "length" = maxTokens; "context" = the context is full; "stopped" = the client left. */
  ended: "eos" | "length" | "context" | "stopped";
  msPerToken: number;
  prefillMs: number;
  /** With a grammar: steps where the model's own top token was off the grammar and was masked. */
  overridden?: number;
}

/**
 * Plain continuation for checkpoints trained on whole texts ([BOS] text [EOS]: the Studio
 * specialists). Greedy unless told otherwise; runs until EOS, maxTokens or the context is full.
 */
export async function continueText(yumon: Yumon, text: string, onText: (text: string) => void, opts: ReplyOptions & { grammar?: CompiledGrammar } = {}): Promise<Continuation> {
  const { temperature = 0, topK = 10, maxTokens = 480, seed, signal, grammar } = opts;
  const ids = rawPromptIds(yumon.tokenizer, text);
  let overridden: number | undefined;
  const context = yumon.config.max_seq_len;
  if (ids.length >= context - 8) throw Object.assign(new Error(`prompt is ${ids.length} tokens, the context is ${context}`), { status: 400 });
  let raw = "";
  let tokens = 0;
  let stopped = false;
  let stepTimes: number[] = [];
  const at: number[] = [performance.now()];
  try {
    const out = await generate(yumon, ids, {
      maxTokens,
      temperature,
      topK,
      rng: new hf.Rng((seed ?? Date.now()) >>> 0),
      kvCache: true,
      // Judged on the prompt as the model sees it (the tokenizer lowercases).
      constraint: grammar ? constraint(grammar, decodeText(yumon.tokenizer, ids)) : undefined,
      onToken: (got, t) => {
        at.push(performance.now());
        raw = t;
        tokens = got.length;
        onText(t);
        if (signal?.aborted) throw new Stopped();
      },
    });
    raw = out.text;
    tokens = out.ids.length;
    stepTimes = out.stepTimes;
    overridden = out.overridden;
  } catch (e) {
    if (!(e instanceof Stopped)) throw e;
    stopped = true;
  }
  const span = at.length > 2 ? at.slice(1) : at;
  const msPerToken = (span[span.length - 1] - span[0]) / Math.max(1, span.length - 1);
  const prefillMs = stepTimes.length ? stepTimes[0] * 1000 : at.length > 1 ? at[1] - at[0] : 0;
  const ended = stopped ? "stopped" : ids.length + tokens >= context ? "context" : tokens >= maxTokens ? "length" : "eos";
  return { text: raw, tokens, promptTokens: ids.length, ended, msPerToken, prefillMs, ...(overridden !== undefined ? { overridden } : {}) };
}
