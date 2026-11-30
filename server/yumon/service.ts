// One Yumon for the whole server. Loads in the background when the server starts (YUMON=off skips
// it); chat turns run one at a time in arrival order, since they share the GPU and the model.
import path from "node:path";
import type { Memory } from "./model.ts";
import { type Loaded, type Reply, type ReplyOptions, MODEL_DIR, WEIGHTS, loadYumon, reply } from "./runtime.ts";

export type YumonStatus = "off" | "loading" | "ready" | "error";

const MAX_MESSAGE = 4000;
const MAX_MEMORIES = 32;
const MAX_TOKENS = 256;

export interface ChatRequest {
  message: string;
  memories?: Memory[];
  temperature?: number;
  topK?: number;
  maxTokens?: number;
  seed?: number;
}

const bad = (msg: string) => Object.assign(new Error(msg), { status: 400 });
const num = (v: unknown, name: string, lo: number, hi: number) => {
  if (v === undefined || v === null) return undefined;
  const n = Number(v);
  if (!Number.isFinite(n) || n < lo || n > hi) throw bad(`${name} must be a number in ${lo}..${hi}`);
  return n;
};

/** Validates a request body (400 on anything malformed). */
export function parseChat(body: any): ChatRequest {
  const message = typeof body?.message === "string" ? body.message.trim() : "";
  if (!message) throw bad("message is required");
  if (message.length > MAX_MESSAGE) throw bad(`message is over ${MAX_MESSAGE} characters`);
  const memories = body?.memories ?? [];
  if (!Array.isArray(memories) || memories.length > MAX_MEMORIES || memories.some((m) => typeof m?.human !== "string" || typeof m?.yumon !== "string"))
    throw bad(`memories must be up to ${MAX_MEMORIES} {human, yumon} string pairs`);
  return {
    message,
    memories: memories.map((m: Memory) => ({ human: m.human.slice(0, MAX_MESSAGE), yumon: m.yumon.slice(0, MAX_MESSAGE) })),
    temperature: num(body?.temperature, "temperature", 0, 2),
    topK: num(body?.topK, "topK", 1, 100),
    maxTokens: num(body?.maxTokens, "maxTokens", 1, MAX_TOKENS),
    seed: num(body?.seed, "seed", 0, 2 ** 32 - 1),
  };
}

export class YumonService {
  status: YumonStatus = "off";
  error: string | null = null;
  private loaded: Loaded | null = null;
  private loading: Promise<void> | null = null;
  private tail: Promise<unknown> = Promise.resolve();
  private waiting = 0;
  private served = 0;
  private log: (level: "info" | "error", msg: string) => void;

  constructor(log: (level: "info" | "error", msg: string) => void) {
    this.log = log;
  }

  load(): Promise<void> {
    this.loading ??= (async () => {
      this.status = "loading";
      try {
        this.loaded = await loadYumon();
        this.status = "ready";
        const l = this.loaded;
        this.log("info", `yumon: ${path.basename(l.dir)} int8 on ${l.backend} (${l.adapter}), ${(l.yumon.fileBytes / 1e6).toFixed(1)} MB file, loaded in ${(l.loadMs / 1000).toFixed(1)} s`);
      } catch (e: any) {
        this.status = "error";
        this.error = e?.message ?? String(e);
        this.log("error", `yumon failed to load: ${this.error}`);
      }
    })();
    return this.loading;
  }

  info() {
    const l = this.loaded;
    return {
      status: this.status,
      error: this.error,
      model: path.basename(l?.dir ?? MODEL_DIR),
      weights: WEIGHTS,
      backend: l?.backend ?? null,
      adapter: l?.adapter ?? null,
      fileBytes: l?.yumon.fileBytes ?? null,
      deviceBytes: l?.deviceBytes ?? null,
      loadMs: l ? Math.round(l.loadMs) : null,
      context: l?.yumon.config.max_seq_len ?? null,
      waiting: this.waiting,
      served: this.served,
    };
  }

  /** Runs one chat turn after the ones already queued. `onText` gets the cleaned reply so far. */
  chat(req: ChatRequest, onText: (text: string) => void = () => {}, signal?: AbortSignal): Promise<Reply> {
    if (this.status !== "ready" || !this.loaded) {
      const msg = this.status === "error" ? `yumon failed to load: ${this.error}` : this.status === "loading" ? "yumon is still loading" : "yumon is off (YUMON=off)";
      return Promise.reject(Object.assign(new Error(msg), { status: 503 }));
    }
    const { yumon } = this.loaded;
    const opts: ReplyOptions = { temperature: req.temperature, topK: req.topK, maxTokens: req.maxTokens, seed: req.seed, signal };
    this.waiting++;
    const run = this.tail.then(async () => {
      this.waiting--;
      if (signal?.aborted) throw Object.assign(new Error("request closed before its turn"), { status: 499 });
      const out = await reply(yumon, req.message, req.memories ?? [], onText, opts);
      this.served++;
      return out;
    });
    this.tail = run.catch(() => {});
    return run;
  }
}
