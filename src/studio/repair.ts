// The corrective layer between Yumon and the renderers. Yumon's specs are well-formed but drift: it
// repeats scenarios, runs out of context mid-scenario, and swaps the requested subject for one it saw
// in training ("recipes" -> "products"). Each pass here is a plain rule over the parsed spec and
// logs a Fix, so the UI can list every change and show the raw output next to the repaired one.
import { type Spec, type Step, parse, serialize } from "./gherkin.ts";
import { fill, hasGrammar, match } from "./grammar.ts";

export interface Fix {
  kind: "dedupe" | "cut" | "rename" | "retarget" | "clamp";
  /** Short human line: what changed and why. */
  note: string;
  /** How many lines it touched. */
  lines: number;
}

export interface LineReport {
  where: string;
  text: string;
  /** Template key when the line is on the specialist's grammar, else null. */
  key: string | null;
}

export interface Repaired {
  spec: Spec;
  text: string;
  fixes: Fix[];
  lines: LineReport[];
  /** Share of step lines that matched the grammar (null when the specialist has none here). */
  understood: number | null;
}

export type Ended = "eos" | "length" | "context" | "stopped";
export type Brief = Record<string, string>;

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/** Generic passes every Gherkin specialist gets. */
function generic(spec: Spec, ended: Ended, fixes: Fix[]) {
  let steps = 0;
  const dedupeSteps = (block: Step[]) => {
    const seen = new Set<string>();
    return block.filter((s) => {
      const k = s.text.toLowerCase();
      if (seen.has(k)) return (steps++, false);
      seen.add(k);
      return true;
    });
  };
  spec.background = dedupeSteps(spec.background);
  for (const sc of spec.scenarios) sc.steps = dedupeSteps(sc.steps);
  if (steps) fixes.push({ kind: "dedupe", note: `removed ${steps} repeated step line${steps > 1 ? "s" : ""}`, lines: steps });

  if (ended !== "eos" && spec.scenarios.length) {
    const last = spec.scenarios.pop()!;
    fixes.push({ kind: "cut", note: `dropped the last scenario ("${last.title}"): Yumon ran out of ${ended === "context" ? "context" : "tokens"} inside it`, lines: last.steps.length + 1 });
  }

  const titles = new Set<string>();
  const before = spec.scenarios.length;
  const dropped: string[] = [];
  spec.scenarios = spec.scenarios.filter((sc) => {
    const k = sc.title.toLowerCase();
    if (!sc.steps.length || titles.has(k)) return (dropped.push(sc.title), false);
    titles.add(k);
    return true;
  });
  if (dropped.length)
    fixes.push({ kind: "dedupe", note: `removed ${before - spec.scenarios.length} repeated or empty scenario${dropped.length > 1 ? "s" : ""} (${[...new Set(dropped)].map((t) => `"${t}"`).join(", ")})`, lines: dropped.length });
}

/** Rewrites matched lines through `edit`, refilling the template; returns how many changed. */
function rewrite(id: string, spec: Spec, edit: (key: string, slots: Record<string, string>) => boolean): number {
  let n = 0;
  for (const block of [spec.background, ...spec.scenarios.map((s) => s.steps)]) {
    for (const step of block) {
      const m = match(id, step.text);
      if (!m || !edit(m.key, m.slots)) continue;
      const next = fill(id, m.template, m.slots);
      if (!same(next, step.text)) {
        step.text = next;
        n++;
      }
    }
  }
  return n;
}

export function singularize(plural: string): string {
  const p = plural.trim().toLowerCase();
  if (p.endsWith("ies")) return p.slice(0, -3) + "y";
  if (/(ches|shes|sses|xes)$/.test(p)) return p.slice(0, -2);
  if (p.endsWith("s") && !p.endsWith("ss")) return p.slice(0, -1);
  return p;
}
const article = (w: string) => (/^[aeiou]/i.test(w) ? "an" : "a");

/** crud_api / ui_logic: one resource per feature, so every resource slot becomes the requested one. */
function renameResource(id: string, spec: Spec, plural: string, fixes: Fix[]) {
  const many = plural.trim().toLowerCase();
  const one = singularize(many);
  const seen = new Set<string>();
  const n = rewrite(id, spec, (_key, s) => {
    let hit = false;
    for (const [slot, want] of [["one", one], ["many", many], ["a_one", `${article(one)} ${one}`]] as const) {
      if (s[slot] !== undefined && !same(s[slot], want)) {
        seen.add(s[slot].replace(/^an? /, ""));
        s[slot] = want;
        hit = true;
      }
    }
    for (const slot of ["path", "url"]) {
      const p = s[slot];
      if (p === undefined) continue;
      const next = p.replace(/^\/api\/[^/?]+/i, `/api/${many}`);
      if (next !== p) {
        seen.add(/^\/api\/([^/?]+)/i.exec(p)![1]);
        s[slot] = next;
        hit = true;
      }
    }
    return hit;
  });
  // Scenario titles use the same nouns ("Create a color without a name").
  const nouns = [...seen].filter((w) => !same(w, one) && !same(w, many));
  let titles = 0;
  for (const sc of spec.scenarios) {
    let t = sc.title;
    for (const w of nouns) t = t.replace(new RegExp(`\\b${w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "gi"), w.endsWith("s") ? many : one);
    if (t !== sc.title) {
      sc.title = t;
      titles++;
    }
  }
  if (n || titles) fixes.push({ kind: "rename", note: `Yumon wrote about ${nouns.map((w) => `"${w}"`).join(", ") || "other things"}; renamed to "${many}"`, lines: n + titles });
}

const PASSES: Record<string, (spec: Spec, brief: Brief, fixes: Fix[]) => void> = {
  crud_api(spec, brief, fixes) {
    if (brief.resource) renameResource("crud_api", spec, brief.resource, fixes);
  },
  ui_logic(spec, brief, fixes) {
    if (brief.entity) renameResource("ui_logic", spec, brief.entity, fixes);
    if (brief.role) {
      const role = `${article(brief.role)} ${brief.role.toLowerCase()}`;
      const n = rewrite("ui_logic", spec, (key, s) => (key === "g.logged_in" && !same(s.a_role, role) ? ((s.a_role = role), true) : false));
      if (n) fixes.push({ kind: "retarget", note: `signed-in role set back to "${brief.role}"`, lines: n });
    }
  },
  ml_arch(spec, brief, fixes) {
    const task = brief.task?.toLowerCase();
    const family = brief.family?.replace("_", " ").toLowerCase();
    let out = "";
    const n = rewrite("ml_arch", spec, (key, s) => {
      if (key === "g.task" && task && !same(s.task, task)) return ((s.task = task), true);
      if (key === "g.output") out = s.out_shape;
      return false;
    });
    if (n) fixes.push({ kind: "retarget", note: `task set back to "${task}"`, lines: n });
    if (family) {
      let t = 0;
      for (const sc of spec.scenarios) {
        const m = /^core (.+) block$/i.exec(sc.title);
        if (m && !same(m[1], family)) {
          sc.title = `core ${family} block`;
          t++;
        }
      }
      if (t) fixes.push({ kind: "retarget", note: `backbone block renamed to the requested ${family} family`, lines: t });
    }
    if (out) {
      const h = rewrite("ml_arch", spec, (key, s) => (key === "t_.head_out" && !same(s.out_shape, out) ? ((s.out_shape = out), true) : false));
      if (h) fixes.push({ kind: "clamp", note: `output head shape set to the Background's ${out}`, lines: h });
    }
  },
  motion_video(spec, brief, fixes) {
    const dur = Number(brief.duration);
    if (!dur) return;
    const n = rewrite("motion_video", spec, (key, s) => (key === "g.duration" && Number(s.dur) !== dur ? ((s.dur = String(dur)), true) : false));
    if (n) fixes.push({ kind: "retarget", note: `duration set back to ${dur} s`, lines: n });
    let max = 0;
    rewrite("motion_video", spec, (key, s) => {
      if (s.time !== undefined && /^w\./.test(key)) max = Math.max(max, Number(s.time) || 0);
      return false;
    });
    if (max >= dur) {
      const scale = (dur - 1) / max;
      const c = rewrite("motion_video", spec, (key, s) => {
        if (s.time === undefined || !/^w\./.test(key)) return false;
        s.time = String(Math.round(Number(s.time) * scale));
        return true;
      });
      if (c) fixes.push({ kind: "clamp", note: `cue times ran to ${max} s in a ${dur} s video; scaled them into 0..${dur - 1} s`, lines: c });
    }
  },
  asset_3d(spec, _brief, fixes) {
    let w = 0, d = 0, h = 0;
    const slots = new Set<string>();
    rewrite("asset_3d", spec, (key, s) => {
      if (key === "g.size") [w, d, h] = [Number(s.w), Number(s.d), Number(s.h)];
      if (key === "g.material") slots.add(s.slot.trim().toLowerCase());
      return false;
    });
    if (w && d && h) {
      // A part's center belongs inside the Background's box (its copies and mirrors follow it).
      const clamp = (v: string, lo: number, hi: number) => String(Math.round(Math.min(hi, Math.max(lo, Number(v))) * 100) / 100);
      const half: Record<string, number> = { right: w / 2, left: w / 2, front: d / 2, back: d / 2 };
      const n = rewrite("asset_3d", spec, (key, s) => {
        if (!/^t_\.place\d?$/.test(key)) return false;
        let next: Record<string, string>;
        if (s.x !== undefined) next = { x: clamp(s.x, -w / 2, w / 2), y: clamp(s.y, 0, h), z: clamp(s.z, -d / 2, d / 2) };
        else {
          // v3: "place it 12 left, 3 front, 0 up" - offsets by their direction word, the base height in 0..h.
          next = { y: clamp(s.y, 0, h) };
          for (const k of ["a", "b"]) {
            const lim = half[(s[`${k}dir`] ?? "").trim().toLowerCase()];
            if (s[k] !== undefined && lim !== undefined) next[k] = clamp(s[k], 0, lim);
          }
        }
        const changed = Object.entries(next).some(([k, v]) => v !== String(Number(s[k])));
        Object.assign(s, next);
        return changed;
      });
      if (n) fixes.push({ kind: "clamp", note: `moved ${n} part${n > 1 ? "s" : ""} back inside the ${w} x ${h} x ${d} bounding box`, lines: n });
    }
    if (slots.size) {
      const fallback = slots.has("primary") ? "primary" : [...slots][0];
      const missing = new Set<string>();
      const n = rewrite("asset_3d", spec, (key, s) => {
        if (!["t_.shape", "t_.made", "t_.made1"].includes(key) || slots.has(s.slot.trim().toLowerCase())) return false;
        missing.add(s.slot.trim());
        s.slot = fallback;
        return true;
      });
      if (n) fixes.push({ kind: "retarget", note: `${[...missing].map((m) => `"${m}"`).join(", ")} is not a Background material; used ${fallback}`, lines: n });
    }
  },
  short_article(spec, brief, fixes) {
    const topic = brief.topic?.toLowerCase();
    if (!topic) return;
    let drift = "";
    rewrite("short_article", spec, (key, s) => {
      if (key === "g.thesis") drift = s.thesis.replace(/ works best when kept simple and repeatable$/i, "");
      return false;
    });
    if (!drift || same(drift, topic)) return;
    const re = new RegExp(drift.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "gi");
    let n = 0;
    for (const block of [spec.background, ...spec.scenarios.map((s) => s.steps)])
      for (const s of block) {
        const next = s.text.replace(re, topic);
        if (next !== s.text) {
          s.text = next;
          n++;
        }
      }
    if (n) fixes.push({ kind: "rename", note: `Yumon drifted to "${drift}"; set back to "${topic}"`, lines: n });
  },
};

/**
 * Parses `text` (the opening plus Yumon's continuation), applies the passes for `id` and returns the
 * repaired spec with its fixes and a per-line grammar report.
 */
export function repair(id: string, text: string, brief: Brief, ended: Ended = "eos"): Repaired {
  const spec = parse(text);
  const fixes: Fix[] = [];
  generic(spec, ended, fixes);
  PASSES[id]?.(spec, brief, fixes);
  return { spec, text: serialize(spec), fixes, ...report(id, spec) };
}

/** Which step lines are on the specialist's grammar. */
export function report(id: string, spec: Spec): { lines: LineReport[]; understood: number | null } {
  if (!hasGrammar(id)) return { lines: [], understood: null };
  const lines: LineReport[] = [
    ...spec.background.map((s) => ({ where: "Background", text: s.text, key: match(id, s.text)?.key ?? null })),
    ...spec.scenarios.flatMap((sc) => sc.steps.map((s) => ({ where: sc.title, text: s.text, key: match(id, s.text)?.key ?? null }))),
  ];
  return { lines, understood: lines.length ? lines.filter((l) => l.key).length / lines.length : null };
}
