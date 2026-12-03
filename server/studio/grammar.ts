// Each Gherkin specialist's grammar.json: the step templates its training data was written with.
// yumon-pet writes it next to the dataset (scripts/gherkin/grammar.mjs), train.rs pins it to the
// run, export_dec_safetensors copies it beside the weights and `npm run link:studio` brings it
// here, so the grammar always belongs to the checkpoint in the same folder. Studio reads it only
// from there (GET /api/studio/grammar), never from a copy of the generators.
import { readFile } from "node:fs/promises";
import path from "node:path";

export const GRAMMAR_FORMAT = 1;

export interface Grammar {
  format: number;
  generator: string;
  sha256: string;
  /** Template key -> text with {slot}s. Keys ending in ~1 are the singular form used when {n} is 1. */
  templates: Record<string, string>;
  singular?: [string, string][];
  /**
   * What each template's slots held in the training data (yumon-pet grammar.mjs slotTable):
   * { values } = the slot was closed (lowercase, by use), { words, chars } = free, at most this
   * many words, only these characters.
   * Absent in grammars written before it; constrained decoding then leaves slots free.
   */
  slots?: SlotTable;
  /**
   * asset_3d grammar v4 only: part name -> Three.js object (src/studio/render/asset4.ts Library),
   * built by yumon-pet asset_3d_v4_import.mjs from its train split. It is what a part's name means.
   */
  library?: Record<string, unknown>;
}

export type SlotTable = Record<string, Record<string, { values: string[] } | { words: number; chars?: string }>>;

/** Reads <dir>/grammar.json; null when the model has none (the io specialists). */
export async function readGrammar(dir: string): Promise<Grammar | null> {
  let raw: string;
  try {
    raw = await readFile(path.join(dir, "grammar.json"), "utf8");
  } catch (e: any) {
    if (e?.code === "ENOENT") return null;
    throw e;
  }
  const g = JSON.parse(raw);
  if (g?.format !== GRAMMAR_FORMAT) throw new Error(`${dir}/grammar.json: format ${g?.format}, expected ${GRAMMAR_FORMAT}`);
  if (!g.templates || typeof g.templates !== "object") throw new Error(`${dir}/grammar.json: no templates`);
  return { format: g.format, generator: g.generator, sha256: g.sha256, templates: g.templates, singular: g.singular, slots: g.slots, library: g.library };
}
