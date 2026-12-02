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

export interface Template {
  key: string;
  /** Lowercase literals; null = a slot (one or more characters, no newline). */
  segs: (string | null)[];
  re: RegExp;
}

type Kind = "g" | "w" | "t_";
const KIND: Record<string, Kind> = { given: "g", when: "w", then: "t_" };
const STEP = /^(given|when|then|and|but) /;

export interface CompiledGrammar {
  titles: Template[];
  steps: Record<Kind, Template[]>;
}

function template(key: string, text: string): Template {
  const segs: (string | null)[] = [];
  let src = "";
  for (const part of text.toLowerCase().split(/(\{\w+\})/)) {
    if (!part) continue;
    if (/^\{\w+\}$/.test(part)) {
      segs.push(null);
      src += "[^\\n]+?";
    } else {
      segs.push(part);
      src += part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    }
  }
  return { key, segs, re: new RegExp(`^${src}$`) };
}

export function compileGrammar(templates: Record<string, string>): CompiledGrammar {
  const g: CompiledGrammar = { titles: [], steps: { g: [], w: [], t_: [] } };
  for (const [key, text] of Object.entries(templates)) {
    if (key.startsWith("t.")) g.titles.push(template(key, text));
    else if (key.startsWith("t_.")) g.steps.t_.push(template(key, text));
    else if (key.startsWith("g.")) g.steps.g.push(template(key, text));
    else if (key.startsWith("w.")) g.steps.w.push(template(key, text));
  }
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

/** Line-level state from the text before the current line. */
interface State {
  body: boolean;
  scenarios: number;
  /** The step keyword "and" continues, or null at the start of a block. */
  kind: Kind | null;
}

const isTitle = (line: string) => /^scenario:/.test(line);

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
    st.scenarios++;
    st.kind = null;
    return true;
  }
  const m = STEP.exec(line);
  if (!m) return false;
  const kind = KIND[m[1]] ?? st.kind;
  if (!kind) return false;
  const rest = line.slice(m[0].length);
  if (!g.steps[kind].some((t) => t.re.test(rest))) return false;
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
  const rest = line.slice(m[0].length);
  return g.steps[kind].some((t) => viable(rest, t.segs));
}

export interface Constraint {
  /** May a token with this text come next? */
  allows(tokenText: string): boolean;
  /** May the text end here (EOS)? */
  canEnd(): boolean;
  /** Commit a chosen token's text. */
  push(tokenText: string): void;
}

/**
 * A constraint over `prompt` (the decoded prompt, lowercase) and everything pushed after it. The
 * prompt itself is never checked: the header and anything the user typed stand as written.
 */
export function constraint(g: CompiledGrammar, prompt: string): Constraint {
  const st: State = { body: false, scenarios: 0, kind: null };
  const lines = prompt.toLowerCase().split("\n");
  let current = lines.pop() ?? "";
  for (const l of lines) {
    // The user's own lines: track state, never reject.
    const trial = { ...st };
    if (complete(g, trial, l)) Object.assign(st, trial);
    else if (!st.body && (l.trim() === "background:" || isTitle(l.trim()))) st.body = true;
    else if (isTitle(l.trim())) (st.scenarios++, (st.kind = null));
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
  };
}
