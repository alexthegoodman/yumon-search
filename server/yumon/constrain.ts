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
// Slots ({x}) are free text without a newline, so the model still writes the content; the grammar
// only fixes the shape. EOS is allowed at a line boundary or after a complete line.
//
// Named parts (a title template with a {part} slot, asset_3d's "scenario: add the {part}"): every
// scenario's part name is unique. A title that repeats an earlier name gets the next free number
// when the model ends the line ("add the main horn" -> "add the main horn 1", see amend), a {part}
// step slot must be that scenario's name ("when the main horn 1 is added"), and a {parent} slot
// must be one of the earlier parts' names ("set it on the top of the main horn").

export interface Template {
  key: string;
  /** Lowercase literals; null = a slot (one or more characters, no newline). */
  segs: (string | null)[];
  /** Slot names, in order (one per null in segs). */
  slots: string[];
  /** Whole-line match; group i + 1 = slots[i]. */
  re: RegExp;
}

/** A literal, a free slot (null), or a slot that must be one of these names. */
type Seg = string | null | string[];

type Kind = "g" | "w" | "t_";
const KIND: Record<string, Kind> = { given: "g", when: "w", then: "t_" };
const STEP = /^(given|when|then|and|but) /;

export interface CompiledGrammar {
  titles: Template[];
  steps: Record<Kind, Template[]>;
  /** A title template names a {part}: part names are tracked and kept unique (see the top). */
  parts: boolean;
}

function template(key: string, text: string): Template {
  const segs: (string | null)[] = [];
  const slots: string[] = [];
  let src = "";
  for (const part of text.toLowerCase().split(/(\{\w+\})/)) {
    if (!part) continue;
    if (/^\{\w+\}$/.test(part)) {
      segs.push(null);
      slots.push(part.slice(1, -1));
      src += "([^\\n]+?)";
    } else {
      segs.push(part);
      src += part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    }
  }
  return { key, segs, slots, re: new RegExp(`^${src}$`) };
}

export function compileGrammar(templates: Record<string, string>): CompiledGrammar {
  const g: CompiledGrammar = { titles: [], steps: { g: [], w: [], t_: [] }, parts: false };
  for (const [key, text] of Object.entries(templates)) {
    if (key.startsWith("t.")) g.titles.push(template(key, text));
    else if (key.startsWith("t_.")) g.steps.t_.push(template(key, text));
    else if (key.startsWith("g.")) g.steps.g.push(template(key, text));
    else if (key.startsWith("w.")) g.steps.w.push(template(key, text));
  }
  g.parts = g.titles.some((t) => t.slots.includes("part"));
  return g;
}

/** Can `s` (from `pos`) still grow into a full match of segs[si..]? */
function viable(s: string, segs: (string | null)[], si = 0, pos = 0): boolean {
  if (pos === s.length) return true;
  if (si === segs.length) return false;
  const seg = segs[si];
  if (seg === null) return true; // a slot takes the rest of what is there; it may still end later
  const n = Math.min(seg.length, s.length - pos);
  if (s.slice(pos, pos + n) !== seg.slice(0, n)) return false;
  return n < seg.length || viable(s, segs, si + 1, pos + seg.length);
}

/**
 * viable (whole = false) or a full match (whole = true) over segs that may hold name lists. When a
 * name list comes later, a free slot followed by a literal ends at that literal's first occurrence,
 * so "set it on the top of the zzz" is refused at "zzz", not only once the line ends.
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
  if (seg) return seg.some(lit);
  const later = segs.slice(si + 1).some(Array.isArray);
  if (!whole && !later) return true;
  const next = segs[si + 1];
  if (typeof next === "string") {
    if (later) {
      const at = s.indexOf(next, pos + 1);
      return at < 0 ? !whole : fits(s, segs, whole, si + 1, at);
    }
    for (let at = s.indexOf(next, pos + 1); at >= 0; at = s.indexOf(next, at + 1)) if (fits(s, segs, whole, si + 1, at)) return true;
    return false;
  }
  for (let end = pos + 1; end <= s.length; end++) if (fits(s, segs, whole, si + 1, end)) return true;
  return !whole;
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

/** A step template with {part} / {parent} bound to the state, or null when it has neither. */
function bound(g: CompiledGrammar, st: State, t: Template): Seg[] | null {
  if (!g.parts || !t.slots.some((n) => (n === "part" && st.part !== null) || n === "parent")) return null;
  let k = 0;
  return t.segs.map((seg) => {
    if (seg !== null) return seg;
    const name = t.slots[k++];
    if (name === "part" && st.part !== null) return st.part;
    if (name === "parent") return st.names.filter((n) => n !== st.part);
    return null;
  });
}

/** Does `rest` (a step line after its keyword) match, or still grow into, one of kind's templates? */
function stepFits(g: CompiledGrammar, st: State, kind: Kind, rest: string, whole: boolean): boolean {
  return g.steps[kind].some((t) => {
    const segs = bound(g, st, t);
    if (segs) return fits(rest, segs, whole);
    return whole ? t.re.test(rest) : viable(rest, t.segs);
  });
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
    if (!g.titles.some((t) => t.re.test(line))) return false;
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
  if (!st.scenarios && "background:".startsWith(line)) return true;
  if (line.startsWith("background:")) return !st.scenarios && line.trimEnd() === "background:";
  if ("scenario:".startsWith(line)) return true;
  if (isTitle(line)) return g.titles.some((t) => viable(line, t.segs));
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
   * What to write instead of a refused token, or null. A token that ends a title repeating an
   * earlier part name comes back with the next free number before its newline (" 1\n").
   */
  amend(tokenText: string): string | null;
}

/**
 * A constraint over `prompt` (the decoded prompt, lowercase) and everything pushed after it. The
 * prompt itself is never checked: the header and anything the user typed stand as written.
 */
export function constraint(g: CompiledGrammar, prompt: string): Constraint {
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
    amend: (t) => {
      const i = t.indexOf("\n");
      if (!g.parts || !st.body || freeLine || i < 0) return null;
      const line = (current + t.slice(0, i)).trim().replace(/\s+/g, " ");
      const part = isTitle(line) ? titlePart(g, line) : null;
      if (part === null || !st.names.includes(part)) return null;
      let n = 1;
      while (st.names.includes(`${part} ${n}`)) n++;
      const text = `${t.slice(0, i)} ${n}${t.slice(i)}`;
      return check(text, false) ? text : null;
    },
  };
}
