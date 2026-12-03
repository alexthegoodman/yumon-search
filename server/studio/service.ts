// Studio specialists on the shared Dawn device. Each checkpoint loads the first time it is asked
// for and stays loaded (12.1 MB int8 each); runs share the GPU queue with chat.
import path from "node:path";
import { fileURLToPath } from "node:url";
import { gpu } from "../yumon/queue.ts";
import { type Grammar, readGrammar } from "./grammar.ts";
import { type CompiledGrammar, compileGrammar } from "../yumon/constrain.ts";
import { type Continuation, type Loaded, continueText, loadYumon } from "../yumon/runtime.ts";
import { CATEGORIES, EXTRACT_SCHEMAS, type RunOptions, SPECIALISTS, SUMMARY_STYLES, type SpecialistId, buildPrompt } from "./specialists.ts";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const MODELS = path.resolve(ROOT, process.env.STUDIO_MODELS_DIR ?? "models");
const MAX_TEXT = 6000;
// Generation also stops when the checkpoint's context is full (512 for most, 1024 for asset_3d).
const MAX_TOKENS = 1024;

export interface RunRequest {
  specialist: SpecialistId;
  text: string;
  options: RunOptions;
  temperature?: number;
  topK?: number;
  maxTokens?: number;
  seed?: number;
  /** Gherkin specialists: mask tokens off the checkpoint's grammar (default true). */
  constrain?: boolean;
}

export interface RunResult extends Continuation {
  specialist: SpecialistId;
  /** The exact text the model continued. */
  prompt: string;
  /** Whether decoding was held to the grammar (false: off by request, or no grammar.json). */
  constrained: boolean;
}

const bad = (msg: string) => Object.assign(new Error(msg), { status: 400 });
const num = (v: unknown, name: string, lo: number, hi: number) => {
  if (v === undefined || v === null) return undefined;
  const n = Number(v);
  if (!Number.isFinite(n) || n < lo || n > hi) throw bad(`${name} must be a number in ${lo}..${hi}`);
  return n;
};

/** Validates a request body (400 on anything malformed). */
export function parseRun(body: any): RunRequest {
  const specialist = body?.specialist;
  if (typeof specialist !== "string" || !Object.hasOwn(SPECIALISTS, specialist)) throw bad(`specialist must be one of ${Object.keys(SPECIALISTS).join(", ")}`);
  const text = typeof body?.text === "string" ? body.text : "";
  if (!text.trim()) throw bad("text is required");
  if (text.length > MAX_TEXT) throw bad(`text is over ${MAX_TEXT} characters`);
  const o = body?.options ?? {};
  return {
    specialist: specialist as SpecialistId,
    text,
    options: { style: typeof o.style === "string" ? o.style : undefined, fields: typeof o.fields === "string" ? o.fields : undefined },
    temperature: num(body?.temperature, "temperature", 0, 2),
    topK: num(body?.topK, "topK", 1, 100),
    maxTokens: num(body?.maxTokens, "maxTokens", 1, MAX_TOKENS),
    seed: num(body?.seed, "seed", 0, 2 ** 32 - 1),
    constrain: body?.constrain === undefined ? undefined : body.constrain === true || body.constrain === "true" ? true : body.constrain === false || body.constrain === "false" ? false : (() => { throw bad("constrain must be true or false"); })(),
  };
}

interface Slot {
  status: "off" | "loading" | "ready" | "error";
  loaded?: Loaded;
  /** The model folder's grammar.json, compiled for decoding (null: none). */
  grammar?: CompiledGrammar | null;
  error?: string;
  promise?: Promise<Loaded>;
  runs: number;
}

export class StudioService {
  private slots = new Map<SpecialistId, Slot>();
  private log: (level: "info" | "error", msg: string) => void;

  constructor(log: (level: "info" | "error", msg: string) => void) {
    this.log = log;
    for (const id of Object.keys(SPECIALISTS) as SpecialistId[]) this.slots.set(id, { status: "off", runs: 0 });
  }

  private load(id: SpecialistId): Promise<Loaded> {
    const slot = this.slots.get(id)!;
    if (slot.promise) return slot.promise;
    slot.status = "loading";
    const dir = path.join(MODELS, `${SPECIALISTS[id].model}-int8`);
    slot.promise = Promise.all([loadYumon(dir), readGrammar(dir)]).then(
      ([l, g]) => {
        slot.grammar = g ? compileGrammar(g.templates, g.slots) : null;
        slot.status = "ready";
        slot.loaded = l;
        this.log("info", `studio: ${id} (${SPECIALISTS[id].model}) on ${l.backend}, loaded in ${(l.loadMs / 1000).toFixed(1)} s`);
        return l;
      },
      (e) => {
        slot.status = "error";
        slot.error = e?.message ?? String(e);
        slot.promise = undefined; // tried again on the next request
        this.log("error", `studio: ${id} failed to load: ${slot.error}`);
        throw Object.assign(new Error(`${id} failed to load: ${slot.error}`), { status: 503 });
      },
    );
    return slot.promise;
  }

  /**
   * The grammar.json of every Gherkin specialist, read from its model folder (no weights loaded).
   * A Gherkin specialist without one is reported, not skipped silently: its model folder predates
   * grammar.json, so rerun yumon-pet's export and `npm run link:studio`.
   */
  async grammar(): Promise<{ grammars: Partial<Record<SpecialistId, Grammar>>; missing: SpecialistId[] }> {
    const grammars: Partial<Record<SpecialistId, Grammar>> = {};
    const missing: SpecialistId[] = [];
    for (const s of Object.values(SPECIALISTS)) {
      if (s.mode !== "gherkin") continue;
      const g = await readGrammar(path.join(MODELS, `${s.model}-int8`));
      if (g) grammars[s.id] = g;
      else missing.push(s.id);
    }
    if (missing.length && !this.warned) {
      this.warned = true;
      this.log("error", `studio: no grammar.json for ${missing.join(", ")} - rerun the export and npm run link:studio`);
    }
    return { grammars, missing };
  }
  private warned = false;

  info() {
    return {
      specialists: Object.values(SPECIALISTS).map((s) => {
        const slot = this.slots.get(s.id)!;
        return { id: s.id, model: s.model, mode: s.mode, status: slot.status, error: slot.error ?? null, runs: slot.runs, loadMs: slot.loaded ? Math.round(slot.loaded.loadMs) : null };
      }),
      summaryStyles: SUMMARY_STYLES,
      extractSchemas: EXTRACT_SCHEMAS,
      categories: CATEGORIES.split(", "),
      waiting: gpu.waiting,
    };
  }

  /** Runs one specialist after the GPU jobs already queued. `onText` gets the continuation so far. */
  async run(req: RunRequest, onText: (text: string) => void = () => {}, signal?: AbortSignal): Promise<RunResult> {
    const s = SPECIALISTS[req.specialist];
    const prompt = buildPrompt(s, req.text, req.options);
    const { yumon } = await this.load(s.id);
    const grammar = s.mode === "gherkin" && req.constrain !== false ? this.slots.get(s.id)!.grammar ?? undefined : undefined;
    return gpu.run(async () => {
      const out = await continueText(yumon, prompt, onText, {
        temperature: req.temperature ?? 0,
        topK: req.topK,
        maxTokens: req.maxTokens ?? MAX_TOKENS,
        seed: req.seed,
        signal,
        grammar,
      });
      this.slots.get(s.id)!.runs++;
      return { ...out, specialist: s.id, prompt, constrained: !!grammar };
    }, signal);
  }
}
