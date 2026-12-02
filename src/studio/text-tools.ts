// Checks for the four text specialists. Their training sets were small and procedural, so on new
// input they guess (the extractor invents names from its training pool, the categorizer leans on
// "devtools"). Each check compares Yumon's answer with the input and says plainly when it disagrees.
import type { Fix } from "./repair.ts";

// ---- router -----------------------------------------------------------------------------------

/** The request phrasings the router was trained on (yumon-pet scripts/non_gherkin ROUTES), plus a few plain words. */
const ROUTE_WORDS: Record<string, string[]> = {
  summarizer: ["summarize", "summary", "tldr", "gist", "condense", "boil down", "shorten"],
  extractor: ["extract", "pull out", "list the", "find the", "parse", "contact info", "fields"],
  categorizer: ["categorize", "tag", "classify", "label", "sort", "category"],
  idea: ["brainstorm", "pitch", "spec out", "startup idea", "app idea", "business idea"],
  ml_arch: ["neural network", "ml architecture", "spec a model", "transformer", "architect a network", "model for"],
  game_logic: ["2d game", "game rules", "retro game", "platformer", "survival game", "game where", "game about"],
  crud_api: ["rest api", "crud", "http routes", "endpoints", "backend", "api for"],
  ui_logic: ["ui form", "dashboard", "toolbar", "permissions ui", "frontend", "screen", "form for"],
  short_article: ["article", "essay", "guide on", "explainer", "blog post", "write a post"],
  motion_video: ["motion video", "animated intro", "promo reel", "title sequence", "transitions", "promo video", "video for", "animation"],
  asset_3d: ["3d", "low-poly", "geometry", "prop of", "model a"],
};
const FILLER = /^(please |can you |yumon,? |help me |i want to |i need to |let's )+|( quickly| in detail| for my project| please)+$/gi;

export interface Route {
  specialist: string | null;
  topic: string;
  format: string | null;
}

export function parseRoute(text: string): Route {
  const get = (k: string) => new RegExp(`${k}:\\s*([^|\\n]+)`, "i").exec(text)?.[1].trim() ?? null;
  return { specialist: get("specialist"), format: get("format"), topic: get("topic") ?? "" };
}

/** Keyword vote on the request: the specialist whose phrases match the most (longest phrase breaks ties). */
export function keywordRoute(request: string): { specialist: string | null; topic: string } {
  const lc = ` ${request.toLowerCase()} `;
  let best: { id: string; hits: number; len: number; phrase: string } | null = null;
  for (const [id, words] of Object.entries(ROUTE_WORDS)) {
    const hit = words.filter((w) => lc.includes(w));
    if (!hit.length) continue;
    const len = Math.max(...hit.map((w) => w.length));
    if (!best || hit.length > best.hits || (hit.length === best.hits && len > best.len))
      best = { id, hits: hit.length, len, phrase: hit.sort((a, b) => b.length - a.length)[0] };
  }
  // Topic: what follows the matched phrase (and a joining word), filler trimmed.
  let topic = request.trim().replace(FILLER, "");
  if (best) {
    const i = topic.toLowerCase().indexOf(best.phrase);
    if (i >= 0) topic = topic.slice(i + best.phrase.length).replace(/^\s*(about|for|of|on|with|where|a|an|the|this|these|my)\s+/i, "");
  }
  topic = topic.trim().replace(FILLER, "").replace(/^((model|prop|spec|version|kind|type) of\s+)?(a|an|the|my|this|these)\s+/i, "").trim();
  return { specialist: best?.id ?? null, topic };
}

export interface RouteCheck {
  yumon: Route;
  keywords: { specialist: string | null; topic: string };
  /** What the Studio goes with: keywords when they matched and disagree, else Yumon. */
  pick: { specialist: string | null; topic: string };
  fixes: Fix[];
}

export function checkRoute(request: string, output: string, known: string[]): RouteCheck {
  const yumon = parseRoute(output);
  const keywords = keywordRoute(request);
  const fixes: Fix[] = [];
  let specialist = yumon.specialist && known.includes(yumon.specialist) ? yumon.specialist : null;
  if (yumon.specialist && !specialist) fixes.push({ kind: "retarget", note: `Yumon named "${yumon.specialist}", which is not a station`, lines: 1 });
  // Keywords only overrule Yumon when none of its pick's own phrases are in the request.
  const own = specialist ? (ROUTE_WORDS[specialist] ?? []).some((w) => request.toLowerCase().includes(w)) : false;
  if (keywords.specialist && keywords.specialist !== specialist && !own) {
    if (specialist) fixes.push({ kind: "retarget", note: `Yumon picked ${specialist}; the request's words point to ${keywords.specialist}`, lines: 1 });
    specialist = keywords.specialist;
  }
  // Yumon's topic is only kept when it appears in the request (it often copies one from training).
  let topic = yumon.topic;
  if (!topic || !request.toLowerCase().includes(topic.toLowerCase())) {
    if (topic) fixes.push({ kind: "retarget", note: `Yumon's topic "${topic}" is not in the request; using "${keywords.topic}"`, lines: 1 });
    topic = keywords.topic;
  }
  return { yumon, keywords, pick: { specialist, topic }, fixes };
}

// ---- summarizer -------------------------------------------------------------------------------

const words = (s: string) => new Set(s.toLowerCase().match(/[a-z0-9']+/g) ?? []);
function overlap(a: string, b: string) {
  const A = words(a), B = words(b);
  if (!A.size || !B.size) return 0;
  let n = 0;
  for (const w of A) if (B.has(w)) n++;
  return n / Math.max(A.size, B.size);
}
export const sentences = (text: string) => text.replace(/\s+/g, " ").split(/(?<=[.!?])\s+(?=[A-Z0-9"'])/).map((s) => s.trim()).filter((s) => s.length > 3);

export interface SummaryCheck {
  /** Final lines (one for 1-sentence, bullets for 3-bullets). */
  lines: { text: string; source: number | null; snapped: boolean }[];
  fixes: Fix[];
}

/**
 * The summarizer was trained to copy lead sentences (extractive). A line that mostly matches a
 * source sentence but garbles it is replaced by that sentence; repeats are dropped.
 */
export function checkSummary(input: string, output: string): SummaryCheck {
  const src = sentences(input);
  const raw = output.split(/\n/).map((l) => l.replace(/^\s*[-*•]\s*/, "").trim()).filter(Boolean);
  const fixes: Fix[] = [];
  const used = new Set<number>();
  const lines: SummaryCheck["lines"] = [];
  let snapped = 0, dropped = 0;
  for (const line of raw) {
    let best = -1, score = 0;
    src.forEach((s, i) => {
      const o = overlap(line, s);
      if (o > score) [best, score] = [i, o];
    });
    if (best >= 0 && used.has(best)) {
      dropped++;
      continue;
    }
    if (best >= 0 && score >= 0.35 && score < 0.98) {
      used.add(best);
      lines.push({ text: src[best], source: best, snapped: true });
      snapped++;
    } else {
      if (best >= 0 && score >= 0.98) used.add(best);
      lines.push({ text: line, source: score >= 0.98 ? best : null, snapped: false });
    }
  }
  if (snapped) fixes.push({ kind: "retarget", note: `${snapped} line${snapped > 1 ? "s" : ""} garbled a source sentence; replaced with the sentence itself`, lines: snapped });
  if (dropped) fixes.push({ kind: "dedupe", note: `dropped ${dropped} line${dropped > 1 ? "s" : ""} repeating a sentence already used`, lines: dropped });
  return { lines, fixes };
}

// ---- extractor --------------------------------------------------------------------------------

// Patterns for each field, written against the shapes of the extractor's training prose
// ("<name> works as <role> at <company> in <city>. Reach them at <email>.", "<host> is hosting
// <event> in <city> starting at <time>.", ...), so a correction is grounded in the input text.
const FINDERS: Record<string, RegExp> = {
  email: /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/,
  time: /\b\d{1,2}:\d{2}\b/,
  price: /\$\s?\d[\d,.]*(?:\s?\/\s?(?:mo|month|yr|year))?/i,
  amount: /\$\s?\d[\d,]*(?:\.\d+)?/,
  seats: /\b(\d+)\s+(?:seats?|users?|members?)\b/i,
  invoice_id: /\b[A-Z]{2,5}-?\d{2,}\b/,
  due_date: /\b(?:\d{4}-\d{2}-\d{2}|(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.? \d{1,2}(?:, \d{4})?)\b/i,
  name: /\b([A-Z][a-z]+ [A-Z][a-z]+)\b/,
  host: /(?:hosted by|with) ([A-Z][a-z]+ [A-Z][a-z]+)|\b([A-Z][a-z]+ [A-Z][a-z]+) is hosting/,
  role: /works as (?:an? |the )?(.+?) at /i,
  company: / at ([A-Za-z][\w&' -]*?) in [A-Z]/,
  city: /\bin ([A-Z][a-z]+(?: [A-Z][a-z]+)?)\b/,
  event: /(?:hosting|join) (?:the |a |an )?(.+?)(?: hosted by| in [A-Z]| at \d|\.|$)/i,
  vendor: /(?:from|by) ([A-Z][\w&' -]+?)(?: for| due|,|\.)/,
  plan: /\b(starter|pro|team|enterprise|basic|business|free)\b/i,
};

export interface ExtractCheck {
  fields: { key: string; value: string; status: "found" | "corrected" | "missing"; yumon: string | null }[];
  fixes: Fix[];
}

/** Every value must occur in the input. Ones that do not are replaced by a pattern match, or left empty. */
export function checkExtract(input: string, output: string, schema: string): ExtractCheck {
  const keys = schema.split(",").map((k) => k.trim());
  const said = new Map<string, string>();
  for (const line of output.split(/\n/)) {
    const m = /^\s*([a-z_]+)\s*:\s*(.*)$/i.exec(line);
    if (m) said.set(m[1].toLowerCase(), m[2].trim());
  }
  const lc = input.toLowerCase();
  const fixes: Fix[] = [];
  const extra = [...said.keys()].filter((k) => !keys.includes(k));
  if (extra.length) fixes.push({ kind: "dedupe", note: `dropped field${extra.length > 1 ? "s" : ""} not in the schema: ${extra.join(", ")}`, lines: extra.length });
  const fields = keys.map((key) => {
    const y = said.get(key) ?? null;
    if (y && lc.includes(y.toLowerCase())) return { key, value: y, status: "found" as const, yumon: y };
    const re = FINDERS[key];
    const m = re ? re.exec(input) : null;
    const value = m ? (m.slice(1).find(Boolean) ?? m[0]).trim().replace(/[.,;]+$/, "") : "";
    fixes.push({ kind: "retarget", note: y ? `${key}: "${y}" is not in the text; ${value ? `found "${value}"` : "left empty"}` : `${key}: Yumon left it out; ${value ? `found "${value}"` : "not found either"}`, lines: 1 });
    return { key, value, status: value ? ("corrected" as const) : ("missing" as const), yumon: y };
  });
  return { fields, fixes };
}

// ---- categorizer ------------------------------------------------------------------------------

/** yumon-pet scripts/non_gherkin CAT_RULES: the keyword rules that labelled the training set. */
export const CAT_RULES = [
  { cat: "fintech", kw: ["bank", "loan", "finance", "credit", "payment", "invoice", "invest", "money", "budget"], tags: ["finance", "payments", "billing"] },
  { cat: "healthcare", kw: ["doctor", "patient", "health", "clinic", "medical", "care", "wellness"], tags: ["health", "medical", "care"] },
  { cat: "edtech", kw: ["student", "course", "teacher", "learn", "school", "mentor", "university"], tags: ["education", "learning", "courses"] },
  { cat: "ecommerce", kw: ["shop", "buy", "sell", "store", "product", "order", "restaurant", "meal"], tags: ["commerce", "retail", "marketplace"] },
  { cat: "devtools", kw: ["api", "software", "developer", "code", "cloud", "data", "analytics", "platform"], tags: ["software", "tools", "engineering"] },
  { cat: "creative", kw: ["design", "music", "video", "art", "photo", "write", "book", "story"], tags: ["media", "creative", "content"] },
  { cat: "productivity", kw: ["team", "remote", "workflow", "manage", "task", "schedule", "meeting", "hr"], tags: ["productivity", "teams", "workflow"] },
];

export interface CategoryCheck {
  yumon: { category: string | null; tags: string[] };
  /** Keyword votes per category, most first (only categories with a hit). */
  votes: { cat: string; hits: string[] }[];
  pick: { category: string | null; tags: string[] };
  fixes: Fix[];
}

export function checkCategory(input: string, output: string): CategoryCheck {
  const category = /category:\s*([a-z]+)/i.exec(output)?.[1].toLowerCase() ?? null;
  const tags = (/tags:\s*(.+)$/im.exec(output)?.[1] ?? "").split(",").map((t) => t.trim()).filter(Boolean);
  const lc = input.toLowerCase();
  const votes = CAT_RULES.map((r) => ({ cat: r.cat, hits: r.kw.filter((k) => new RegExp(`\\b${k}`).test(lc)) }))
    .filter((v) => v.hits.length)
    .sort((a, b) => b.hits.length - a.hits.length);
  const fixes: Fix[] = [];
  let pick = { category, tags };
  const top = votes[0];
  if (top && top.cat !== category && !(category && votes.some((v) => v.cat === category && v.hits.length === top.hits.length))) {
    fixes.push({ kind: "retarget", note: `Yumon said ${category ?? "nothing"}; the text's words (${top.hits.join(", ")}) say ${top.cat}`, lines: 1 });
    pick = { category: top.cat, tags: CAT_RULES.find((r) => r.cat === top.cat)!.tags };
  }
  return { yumon: { category, tags }, votes, pick, fixes };
}
