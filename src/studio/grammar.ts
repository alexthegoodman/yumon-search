// Step templates -> matchers. A template like "move it to x {x}, y {y}, z {z}" becomes a regex
// with one lazy group per slot; matching is case-insensitive because Yumon writes lowercase.
import { GRAMMAR } from "./grammar.gen.ts";

export interface Match {
  key: string;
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

const cache = new Map<string, Compiled[]>();

function compile(id: string): Compiled[] {
  let c = cache.get(id);
  if (c) return c;
  const table = GRAMMAR[id] ?? {};
  c = Object.entries(table)
    // h.* (feature/pitch/background) and t.* (scenario titles) are headers, not steps.
    .filter(([key]) => /^(g|w|t_)\./.test(key))
    .map(([key, template]) => {
      const names: string[] = [];
      const src = template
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
      return { key, template, re: new RegExp(`^${src}$`, "i"), names, weight: template.replace(/\{[a-z0-9_]+\}/g, "").length };
    })
    .sort((a, b) => b.weight - a.weight);
  cache.set(id, c);
  return c;
}

export function match(id: string, text: string): Match | null {
  const line = text.trim().replace(/\s+/g, " ");
  for (const t of compile(id)) {
    const m = t.re.exec(line);
    if (m) return { key: t.key, slots: Object.fromEntries(t.names.map((n, i) => [n, m[i + 1]])) };
  }
  return null;
}

/** The template with its slots filled: the inverse of match. */
export function fill(id: string, key: string, slots: Record<string, string>): string {
  const template = GRAMMAR[id]?.[key];
  if (!template) throw new Error(`${id}: no template ${key}`);
  return template.replace(/\{([a-z0-9_]+)\}/g, (_, n) => slots[n] ?? `{${n}}`).toLowerCase();
}

export function hasGrammar(id: string): boolean {
  return Object.hasOwn(GRAMMAR, id);
}
