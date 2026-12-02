// A small Gherkin reader/writer for Studio specs: Feature, description lines, Background steps and
// Scenarios. Yumon writes lowercase (its tokenizer lowercases), so keywords are matched in any case
// and written back capitalized. Anything that is not one of these is kept as a note line.

export type Role = "given" | "when" | "then";
export interface Step {
  /** The keyword as written: given / when / then / and / but. */
  kw: string;
  /** given / when / then, with And/But resolved to the step before. */
  role: Role;
  text: string;
}
export interface Scenario {
  title: string;
  steps: Step[];
}
export interface Spec {
  title: string;
  description: string[];
  background: Step[];
  scenarios: Scenario[];
  /** Lines that are none of the above (kept so nothing silently disappears). */
  stray: string[];
}

const STEP = /^(given|when|then|and|but)\b\s*(.*)$/i;

export function parse(text: string): Spec {
  const spec: Spec = { title: "", description: [], background: [], scenarios: [], stray: [] };
  let block: Step[] | null = null;
  let role: Role = "given";
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    let m: RegExpExecArray | null;
    if ((m = /^feature:\s*(.*)$/i.exec(line))) {
      spec.title = m[1];
      block = null;
    } else if (/^background:/i.test(line)) {
      block = spec.background;
      role = "given";
    } else if ((m = /^scenario(?: outline)?:\s*(.*)$/i.exec(line))) {
      const sc: Scenario = { title: m[1], steps: [] };
      spec.scenarios.push(sc);
      block = sc.steps;
      role = "given";
    } else if ((m = STEP.exec(line)) && block) {
      const kw = m[1].toLowerCase();
      if (kw === "given" || kw === "when" || kw === "then") role = kw;
      block.push({ kw, role, text: m[2] });
    } else if (!block && spec.title && !spec.background.length && !spec.scenarios.length) {
      spec.description.push(line);
    } else {
      spec.stray.push(line);
    }
  }
  return spec;
}

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

export function stepLine(s: Step): string {
  return `${cap(s.kw)} ${s.text}`;
}

/** Canonical text: two-space blocks, four-space steps, capitalized keywords. */
export function serialize(spec: Spec): string {
  const out = [`Feature: ${cap(spec.title)}`, ...spec.description.map((d) => `  ${cap(d)}`)];
  if (spec.background.length) out.push("", "  Background:", ...spec.background.map((s) => `    ${stepLine(s)}`));
  for (const sc of spec.scenarios) out.push("", `  Scenario: ${cap(sc.title)}`, ...sc.steps.map((s) => `    ${stepLine(s)}`));
  return out.join("\n") + "\n";
}

/** Every step with where it lives, for reports and renderers. */
export function allSteps(spec: Spec): { where: string; step: Step }[] {
  return [
    ...spec.background.map((step) => ({ where: "Background", step })),
    ...spec.scenarios.flatMap((sc) => sc.steps.map((step) => ({ where: sc.title, step }))),
  ];
}
