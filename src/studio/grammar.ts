// Step templates -> matchers. A template like "move it to x {x}, y {y}, z {z}" becomes a regex
// with one lazy group per slot; matching is case-insensitive because Yumon writes lowercase.
// The templates are each checkpoint's own grammar.json (GET /api/studio/grammar), loaded once
// before the page renders, so they always match the weights the server is running.

import type { Library } from "./render/asset4.ts";

export interface Match {
  /** Template key, without the ~1 singular suffix: what the renderers look for. */
  key: string;
  /** The exact template that matched (key or key~1), for fill(). */
  template: string;
  slots: Record<string, string>;
}

interface Compiled {
  key: string;
  template: string;
  re: RegExp;
  names: string[];
  /** More literal text first, so "the {x} is created" does not win over a longer exact line. */
  weight: number;
}

export interface GrammarInfo {
  sha256: string;
  generator: string;
  templates: Record<string, string>;
  /** asset_3d v4: part name -> Three.js object (render/asset4.ts). */
  library?: Library;
}

let GRAMMAR: Record<string, GrammarInfo> = {};
let MISSING: string[] = [];
const cache = new Map<string, Compiled[]>();

export function setGrammar(grammars: Record<string, GrammarInfo>, missing: string[] = []) {
  GRAMMAR = grammars;
  MISSING = missing;
  cache.clear();
}

/** Loads every Gherkin station's grammar from the server. */
export async function loadGrammar(): Promise<void> {
  const r = await fetch("/api/studio/grammar");
  if (!r.ok) throw new Error(`GET /api/studio/grammar: ${r.status}`);
  const d = await r.json();
  setGrammar(d.grammars ?? {}, d.missing ?? []);
}

/** Gherkin stations whose model folder has no grammar.json. */
export const missingGrammar = () => MISSING;

function compile(id: string): Compiled[] {
  let c = cache.get(id);
  if (c) return c;
  const table = GRAMMAR[id]?.templates ?? {};
  c = Object.entries(table)
    // h.* (feature/pitch/background) and t.* (scenario titles) are headers, not steps.
    .filter(([key]) => /^(g|w|t_)\./.test(key))
    .map(([template, text]) => {
      const names: string[] = [];
      const src = text
        .split(/(\{[a-z0-9_]+\})/)
        .map((part) => {
          const m = /^\{([a-z0-9_]+)\}$/.exec(part);
          if (m) {
            names.push(m[1]);
            return "(.+?)";
          }
          return part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        })
        .join("");
      return { key: template.replace(/~1$/, ""), template, re: new RegExp(`^${src}$`, "i"), names, weight: text.replace(/\{[a-z0-9_]+\}/g, "").length };
    })
    .sort((a, b) => b.weight - a.weight);
  cache.set(id, c);
  return c;
}

export function match(id: string, text: string): Match | null {
  const line = text.trim().replace(/\s+/g, " ");
  for (const t of compile(id)) {
    const m = t.re.exec(line);
    if (m) return { key: t.key, template: t.template, slots: Object.fromEntries(t.names.map((n, i) => [n, m[i + 1]])) };
  }
  return null;
}

/** The template with its slots filled: the inverse of match. `key` may be a ~1 singular form. */
export function fill(id: string, key: string, slots: Record<string, string>): string {
  const template = GRAMMAR[id]?.templates[key];
  if (!template) throw new Error(`${id}: no template ${key}`);
  return template.replace(/\{([a-z0-9_]+)\}/g, (_, n) => slots[n] ?? `{${n}}`).toLowerCase();
}

/** The station's part library (asset_3d grammar v4), or an empty one. */
export function libraryOf(id: string): Library {
  return GRAMMAR[id]?.library ?? {};
}

export function hasGrammar(id: string): boolean {
  return Object.hasOwn(GRAMMAR, id);
}
