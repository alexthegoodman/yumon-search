// Studio API client: POST /api/studio/run/stream (SSE) and GET /api/studio.
import type { Ended } from "./repair.ts";
import type { StationId } from "./stations.ts";

export interface RunResult {
  specialist: StationId;
  prompt: string;
  text: string;
  tokens: number;
  promptTokens: number;
  ended: Ended;
  msPerToken: number;
  prefillMs: number;
  /** Decoding was held to the checkpoint's grammar. */
  constrained?: boolean;
  /** Steps where the model's top token was off the grammar and was masked. */
  overridden?: number;
}

// Grammar lock: Gherkin runs mask tokens off the station's grammar (server default). Per browser.
const LOCK = "yumon-studio-grammar-lock";
let lock = (() => {
  try {
    return localStorage.getItem(LOCK) !== "off";
  } catch {
    return true;
  }
})();
export const grammarLock = () => lock;
export function setGrammarLock(on: boolean) {
  lock = on;
  try {
    localStorage.setItem(LOCK, on ? "on" : "off");
  } catch {}
}

export interface StudioInfo {
  specialists: { id: StationId; model: string; mode: string; status: "off" | "loading" | "ready" | "error"; error: string | null; runs: number; loadMs: number | null }[];
  waiting: number;
}

export interface RunInput {
  specialist: StationId;
  text: string;
  options?: { style?: string; fields?: string };
  temperature?: number;
  seed?: number;
  maxTokens?: number;
  /** Default: the grammar lock setting. */
  constrain?: boolean;
}

export async function studioInfo(): Promise<StudioInfo> {
  const r = await fetch("/api/studio");
  if (!r.ok) throw new Error(`GET /api/studio: ${r.status}`);
  return r.json();
}

/** Streams one run. `onText` gets the continuation so far. Abort with `signal` (the server stops too). */
export async function runStream(input: RunInput, onText: (text: string) => void, signal?: AbortSignal): Promise<RunResult> {
  const r = await fetch("/api/studio/run/stream", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ constrain: lock, ...input }), signal });
  if (!r.ok || !r.body) {
    const body = await r.json().catch(() => ({}));
    throw new Error(body.error ?? `run failed: ${r.status}`);
  }
  const reader = r.body.pipeThrough(new TextDecoderStream()).getReader();
  let buf = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += value;
    let i: number;
    while ((i = buf.indexOf("\n\n")) >= 0) {
      const chunk = buf.slice(0, i);
      buf = buf.slice(i + 2);
      const event = /^event: (.+)$/m.exec(chunk)?.[1];
      const data = /^data: (.+)$/m.exec(chunk)?.[1];
      if (!event || !data) continue;
      const d = JSON.parse(data);
      if (event === "text") onText(d.text);
      else if (event === "done") return d as RunResult;
      else if (event === "error") throw new Error(d.error);
    }
  }
  throw new Error("the stream ended without a result");
}

export interface PageHit {
  id: number;
  title: string | null;
  url: string;
  domain: string;
}

export async function searchPages(q: string): Promise<PageHit[]> {
  const r = await fetch(`/api/search?q=${encodeURIComponent(q)}&limit=6`);
  if (!r.ok) throw new Error(`search failed: ${r.status}`);
  const d = await r.json();
  return d.rows ?? [];
}

export async function pageText(id: number): Promise<string> {
  const r = await fetch(`/api/pages/${id}`);
  if (!r.ok) throw new Error(`page ${id}: ${r.status}`);
  const p = await r.json();
  return [p.description, p.body].filter(Boolean).join(" ");
}
