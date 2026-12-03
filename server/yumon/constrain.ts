// Grammar-constrained decoding for the Gherkin specialists: before each token is sampled, every
// candidate whose text would leave the checkpoint's own grammar (grammar.json, see
// server/studio/grammar.ts) is masked out.
//
// Works on characters, not token ids: a token's text is fixed (decode(ids) == the concatenation
// of each id's text in this vocabulary), so a candidate is allowed when the current line plus its
// text is still a prefix of some allowed line, and any line it completes is a whole allowed line.
//
// Lines, matched lowercase after leading spaces:
// - header (Feature, story / pitch lines): free, until the first `background:` or scenario title
// - blank
// - `background:` (before the first scenario)
// - a scenario title: one of the t.* templates ("scenario: core user loop")
// - `given|when|then|and|but <step>`: given -> g.*, when -> w.*, then -> t_.* templates; and/but
//   continue the previous keyword of the same block, and cannot open one
// Slots ({x}) follow what they held in the training data (grammar.json `slots`, yumon-pet
// grammar.mjs): a closed slot (few distinct values: sides, axes, colours, the snapped numbers) must
// be one of its values, a free slot (names) is at most as many words as its longest training value,
// in the characters its values used. Without that, a free slot never has to end: "set it on the {side} of
// the {parent}" took "top of therow, 1 up and 3 front, 0 up and ..." to the token limit, every
// token still "on the way" to " of the ". A grammar without `slots` leaves every slot free and
// unbounded. Inside a body line, words are one space apart (no training line has a tab or a double
// space after its indent): matching collapses whitespace, so "of the" + endless spaces and tabs
// would otherwise stay a prefix of "of the deck". EOS is allowed at a line boundary or after a complete line.
//
// Named parts (a title template with a {part} slot, asset_3d's "scenario: add the {part}"): every
// scenario's part name is unique. A title cannot end on an earlier part's name, and while the
// model writes the name, a candidate that keeps it on course for an earlier name loses NOVELTY
// logits (Constraint.penalty), so the model turns to a new part before it gets there instead of
// being refused at the newline. Soft, because "main horn tip" may follow "main horn". A {part}
// step slot must be that scenario's name, and a {parent} slot must be one of the earlier parts'
// names ("set it on the top of the main horn").
//
// The training data never repeats a part name. Renaming a repeat ("main horn 1", the earlier
// approach) put text into the context the model had never seen; it then copied the pattern
// ("main horn 2 1", "2 2", ...) with the same geometry until the token limit.

/** Logits taken off a title candidate that keeps the part name a prefix of an earlier part's. */
export const NOVELTY = 4;

export interface Template {
  key: string;
  /** Lowercase literals and slots, in order. */
  segs: Seg[];
  /** Per seg: the slot's name, or null for a literal. */
  slotOf: (string | null)[];
  /** Slot names, in order. */
  slots: string[];
  /** Loose whole-line match (every slot free); group i + 1 = slots[i]. */
  re: RegExp;
}

/** A free slot: one or more characters, no newline, at most `words` words, from `chars` (any when null). */
interface Free {
  words: number;
  chars: Set<string> | null;
}

/** A literal, a free slot, or a slot that must be one of these values (or names). */
type Seg = string | Free | string[];

export type SlotTable = Record<string, Record<string, { values: string[] } | { words: number; chars?: string }>>;

type Kind = "g" | "w" | "t_";
const KIND: Record<string, Kind> = { given: "g", when: "w", then: "t_" };
const STEP = /^(given|when|then|and|but) /;

export interface CompiledGrammar {
  titles: Template[];
  steps: Record<Kind, Template[]>;
  /** A title template names a {part}: part names are tracked and kept unique (see the top). */
  parts: boolean;
}

const FREE: Free = { words: Infinity, chars: null };

function template(key: string, text: string, table?: SlotTable[string]): Template {
  const segs: Seg[] = [];
  const slotOf: (string | null)[] = [];
  const slots: string[] = [];
  let src = "";
  for (const part of text.toLowerCase().split(/(\{\w+\})/)) {
    if (!part) continue;
    if (/^\{\w+\}$/.test(part)) {
      const name = part.slice(1, -1);
      const seen = table?.[name];
      // {part} / {parent} are bound per scenario (see bound), never to the training names.
      const closed = seen && "values" in seen && name !== "part" && name !== "parent";
      segs.push(closed ? seen.values : seen && "words" in seen ? { words: seen.words, chars: seen.chars ? new Set(seen.chars) : null } : FREE);
      slotOf.push(name);
      slots.push(name);
      src += "([^\\n]+?)";
    } else {
      segs.push(part);
      slotOf.push(null);
      src += part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    }
  }
  return { key, segs, slotOf, slots, re: new RegExp(`^${src}$`) };
}

/** `slots` = grammar.json's slot table; without it every slot is free and unbounded. */
export function compileGrammar(templates: Record<string, string>, slots?: SlotTable): CompiledGrammar {
  const g: CompiledGrammar = { titles: [], steps: { g: [], w: [], t_: [] }, parts: false };
  for (const [key, text] of Object.entries(templates)) {
    const t = () => template(key, text, slots?.[key]);
    if (key.startsWith("t.")) g.titles.push(t());
    else if (key.startsWith("t_.")) g.steps.t_.push(t());
    else if (key.startsWith("g.")) g.steps.g.push(t());
    else if (key.startsWith("w.")) g.steps.w.push(t());
  }
  g.parts = g.titles.some((t) => t.slots.includes("part"));
  return g;
}

const words = (t: string) => (t.trim() ? t.trim().split(" ").length : 0);
const isList = (seg: Seg): seg is string[] => Array.isArray(seg);

/**
 * Does `s` (from `pos`) match segs[si..] whole (whole = true), or can it still grow into a match
 * (whole = false)? A free slot ends before the next literal, within its word limit. When a list
 * comes later, a free slot followed by a literal ends at that literal's first occurrence, so "set
 * it on the top of the zzz" is refused at "zzz", not only once the line ends.
 */
function fits(s: string, segs: Seg[], whole: boolean, si = 0, pos = 0): boolean {
  if (si === segs.length) return pos === s.length;
  if (pos === s.length && !whole) return true;
  const lit = (t: string) => {
    const n = Math.min(t.length, s.length - pos);
    if (s.slice(pos, pos + n) !== t.slice(0, n)) return false;
    return n < t.length ? !whole : fits(s, segs, whole, si + 1, pos + t.length);
  };
  const seg = segs[si];
  if (typeof seg === "string") return lit(seg);
  if (isList(seg)) return seg.some(lit);
  // A free slot: still being written (to the end of s), or ended at `end` with the rest to match.
  const within = (t: string) => (seg.words === Infinity || words(t) <= seg.words) && (!seg.chars || [...t].every((c) => seg.chars!.has(c)));
  if (!whole && within(s.slice(pos))) return true;
  const ends = (end: number) => end > pos && within(s.slice(pos, end)) && fits(s, segs, whole, si + 1, end);
  const next = segs[si + 1];
  if (typeof next === "string") {
    if (segs.slice(si + 1).some(isList)) {
      const at = s.indexOf(next, pos + 1);
      return at >= 0 && ends(at);
    }
    for (let at = s.indexOf(next, pos + 1); at >= 0; at = s.indexOf(next, at + 1)) if (ends(at)) return true;
    return false;
  }
  for (let end = pos + 1; end <= s.length; end++) if (ends(end)) return true;
  return false;
}

/** Line-level state from the text before the current line. */
interface State {
  body: boolean;
  scenarios: number;
  /** The step keyword "and" continues, or null at the start of a block. */
  kind: Kind | null;
  /** Part names so far, in order (replaced, never mutated: states are copied shallowly). */
  names: string[];
  /** This scenario's part name, or null. */
  part: string | null;
}

const isTitle = (line: string) => /^scenario:/.test(line);

/**
 * The name written so far in an unfinished title line (normalized, no newline), when the title
 * template ends in its {part} slot after literals only and the line is past them; else null.
 */
function partSoFar(g: CompiledGrammar, line: string): string | null {
  for (const t of g.titles) {
    const last = t.segs.length - 1;
    if (t.slotOf[last] !== "part" || t.slots.length !== 1) continue;
    const head = t.segs.slice(0, last).join("");
    if (line.length > head.length && line.startsWith(head)) return line.slice(head.length).trimStart() || null;
  }
  return null;
}

/** The {part} of a complete title line, or null. */
function titlePart(g: CompiledGrammar, line: string): string | null {
  if (!g.parts) return null;
  for (const t of g.titles) {
    const i = t.slots.indexOf("part");
    const m = i < 0 ? null : t.re.exec(line);
    if (m) return m[i + 1].trim();
  }
  return null;
}

/** A step template's segs, {part} / {parent} bound to the state when the grammar names parts. */
function bound(g: CompiledGrammar, st: State, t: Template): Seg[] {
  if (!g.parts || !t.slots.some((n) => (n === "part" && st.part !== null) || n === "parent")) return t.segs;
  return t.segs.map((seg, i) => {
    if (t.slotOf[i] === "part" && st.part !== null) return st.part;
    if (t.slotOf[i] === "parent") return st.names.filter((n) => n !== st.part);
    return seg;
  });
}

/** Does `rest` (a step line after its keyword) match, or still grow into, one of kind's templates? */
function stepFits(g: CompiledGrammar, st: State, kind: Kind, rest: string, whole: boolean): boolean {
  return g.steps[kind].some((t) => fits(rest, bound(g, st, t), whole));
}

/** Applies one complete line to the state; false if the line is not allowed. */
function complete(g: CompiledGrammar, st: State, raw: string): boolean {
  const line = raw.trim().replace(/\s+/g, " ");
  if (!line) return true;
  if (!st.body) {
    if (line === "background:" || g.titles.some((t) => t.re.test(line)) || isTitle(line)) {
      st.body = true;
      return complete(g, st, raw);
    }
    return true;
  }
  if (line === "background:") {
    if (st.scenarios) return false;
    st.kind = null;
    return true;
  }
  if (isTitle(line)) {
    if (!g.titles.some((t) => fits(line, t.segs, true))) return false;
    const part = titlePart(g, line);
    if (part !== null && st.names.includes(part)) return false;
    st.scenarios++;
    st.kind = null;
    st.part = part;
    if (part !== null) st.names = [...st.names, part];
    return true;
  }
  const m = STEP.exec(line);
  if (!m) return false;
  const kind = KIND[m[1]] ?? st.kind;
  if (!kind) return false;
  if (!stepFits(g, st, kind, line.slice(m[0].length), true)) return false;
  st.kind = kind;
  return true;
}

/** Is `raw` (the unfinished current line) a prefix of an allowed line? */
function partial(g: CompiledGrammar, st: State, raw: string): boolean {
  const line = raw.trimStart().replace(/\s+/g, " ");
  if (!line) return true;
  if (!st.body) return true; // header: free (a title or background: switches on completion)
  if (/\t| {2}/.test(raw.trimStart())) return false;
  if (!st.scenarios && "background:".startsWith(line)) return true;
  if (line.startsWith("background:")) return !st.scenarios && line.trimEnd() === "background:";
  if ("scenario:".startsWith(line)) return true;
  if (isTitle(line)) return g.titles.some((t) => fits(line, t.segs, false));
  // A keyword, possibly unfinished.
  for (const kw of ["given", "when", "then", "and", "but"]) {
    if (kw.startsWith(line) || (kw + " ").startsWith(line)) {
      if ((kw === "and" || kw === "but") && !st.kind) continue;
      return true;
    }
  }
  const m = STEP.exec(line);
  if (!m) return false;
  const kind = KIND[m[1]] ?? st.kind;
  if (!kind) return false;
  return stepFits(g, st, kind, line.slice(m[0].length), false);
}

export interface Constraint {
  /** May a token with this text come next? */
  allows(tokenText: string): boolean;
  /** May the text end here (EOS)? */
  canEnd(): boolean;
  /** Commit a chosen token's text. */
  push(tokenText: string): void;
  /**
   * Logits to take off each candidate at this step, or null when none (most steps): only while a
   * title's {part} name is being written, `novelty` off a candidate that keeps the name a prefix
   * of an earlier part's.
   */
  penalty(): ((tokenText: string) => number) | null;
}

/**
 * A constraint over `prompt` (the decoded prompt, lowercase) and everything pushed after it. The
 * prompt itself is never checked: the header and anything the user typed stand as written.
 */
export function constraint(g: CompiledGrammar, prompt: string, { novelty = NOVELTY }: { novelty?: number } = {}): Constraint {
  const st: State = { body: false, scenarios: 0, kind: null, names: [], part: null };
  const lines = prompt.toLowerCase().split("\n");
  let current = lines.pop() ?? "";
  for (const l of lines) {
    // The user's own lines: track state, never reject.
    const trial = { ...st };
    if (complete(g, trial, l)) Object.assign(st, trial);
    else if (!st.body && (l.trim() === "background:" || isTitle(l.trim()))) st.body = true;
    else if (isTitle(l.trim())) {
      // A title the grammar refuses (e.g. a part name the user repeated): still a new scenario.
      const part = titlePart(g, l.trim().replace(/\s+/g, " "));
      st.scenarios++;
      st.kind = null;
      st.part = part;
      if (part !== null && !st.names.includes(part)) st.names = [...st.names, part];
    }
  }
  // An unfinished prompt line that is already off the grammar is left alone: free until its newline.
  let freeLine = !partial(g, st, current);

  const check = (text: string, commit: boolean): boolean => {
    const s = { ...st };
    let cur = current;
    let free = freeLine;
    const parts = (cur + text).split("\n");
    for (let i = 0; i < parts.length - 1; i++) {
      if (!free && !complete(g, s, parts[i])) return false;
      free = false;
    }
    cur = parts[parts.length - 1];
    if (!free && !partial(g, s, cur)) return false;
    if (commit) {
      Object.assign(st, s);
      current = cur;
      freeLine = free;
    }
    return true;
  };

  return {
    allows: (t) => check(t, false),
    canEnd: () => freeLine || !current.trim() || complete(g, { ...st }, current),
    push: (t) => {
      if (!check(t, true)) {
        // The caller fell back to an unchecked token: keep going, the line is free until its end.
        const parts = (current + t).split("\n");
        current = parts[parts.length - 1];
        freeLine = parts.length === 1;
      }
    },
    penalty: () => {
      if (!g.parts || !novelty || !st.body || freeLine || !st.names.length) return null;
      const line = current.trimStart().replace(/\s+/g, " ");
      if (!isTitle(line)) return null;
      const names = st.names;
      return (t) => {
        if (t.includes("\n")) return 0; // ends the title: an earlier name is refused outright
        const name = partSoFar(g, (line + t).replace(/\s+/g, " "));
        return name && names.some((n) => n.startsWith(name)) ? novelty : 0;
      };
    },
  };
}
