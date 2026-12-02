// Shared by the renderers: every step of a spec with its template match.
import type { Spec, Step } from "../gherkin.ts";
import { type Match, match } from "../grammar.ts";

export interface Line {
  where: string;
  /** Index into spec.scenarios, -1 for the Background. */
  scenario: number;
  step: Step;
  m: Match | null;
}

export function lines(id: string, spec: Spec): Line[] {
  return [
    ...spec.background.map((step) => ({ where: "Background", scenario: -1, step, m: match(id, step.text) })),
    ...spec.scenarios.flatMap((sc, i) => sc.steps.map((step) => ({ where: sc.title, scenario: i, step, m: match(id, step.text) }))),
  ];
}

/** The first matched slots for `key`, or {}. */
export function first(ls: Line[], key: string): Record<string, string> {
  return ls.find((l) => l.m?.key === key)?.m?.slots ?? {};
}

export const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

export interface RenderProps {
  spec: import("../gherkin.ts").Spec;
  /** Highlight a scenario's lines in the spec pane. */
  onPoint?: (scenario: number | null) => void;
  /** Thumbnail mode (concept grid): one still frame, no controls, no live WebGL context or game loop. */
  still?: boolean;
}
