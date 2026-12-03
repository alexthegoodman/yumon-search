// The left half of a Gherkin sheet: the spec Yumon wrote, three ways.
// - Read: the repaired spec, each line marked on/off the station's grammar, reroll per scenario
// - Edit: plain text; edits render at once, Complete Gherkin has Yumon continue from the text
// - Raw: exactly what Yumon saw (dim) and wrote, before any correction
import type { Spec } from "./gherkin.ts";
import { stepLine } from "./gherkin.ts";
import type { Fix, LineReport } from "./repair.ts";
import { cap } from "./render/util.ts";

export type SpecView = "read" | "edit" | "raw";

interface Props {
  view: SpecView;
  setView: (v: SpecView) => void;
  spec: Spec;
  lines: LineReport[];
  understood: number | null;
  fixes: Fix[];
  edited: boolean;
  text: string;
  onEdit: (text: string) => void;
  onResetEdit: () => void;
  prompt: string;
  output: string;
  live: boolean;
  point: number | null;
  rerolling: number | null;
  onReroll: (scenario: number) => void;
  busy: boolean;
  /** Edit tab: Yumon continues the text as written. */
  onComplete: () => void;
  completing: boolean;
  canComplete: boolean;
}

export function SpecPane(p: Props) {
  const off = new Set(p.lines.filter((l) => !l.key).map((l) => `${l.where}\u0000${l.text}`));
  const mark = (where: string, text: string) => (off.has(`${where}\u0000${text}`) ? "off" : "on");
  return (
    <div className="spec">
      <div className="spec-tabs" role="tablist">
        {(["read", "edit", "raw"] as const).map((v) => (
          <button key={v} role="tab" aria-selected={p.view === v} onClick={() => p.setView(v)}>
            {v === "read" ? "Spec" : v === "edit" ? "Edit" : "Raw Yumon"}
          </button>
        ))}
        {p.understood !== null && !p.live && (
          <span className="spec-score" title="Step lines that match the grammar the station was trained on">
            {Math.round(p.understood * 100)}% on grammar
          </span>
        )}
      </div>

      {p.view === "read" && (
        <div className="spec-read">
          <div className="g-feature">
            <b>Feature:</b> {cap(p.spec.title)}
          </div>
          {p.spec.description.map((d, i) => (
            <div key={i} className="g-desc">
              {cap(d)}
            </div>
          ))}
          {p.spec.background.length > 0 && (
            <div className="g-block">
              <div className="g-head">Background</div>
              {p.spec.background.map((s, i) => (
                <div key={i} className={`g-step ${mark("Background", s.text)}`}>
                  {stepLine(s)}
                </div>
              ))}
            </div>
          )}
          {p.spec.scenarios.map((sc, i) => (
            <div key={i} className={`g-block${p.point === i ? " is-point" : ""}${p.rerolling === i ? " is-rerolling" : ""}`}>
              <div className="g-head">
                <span>Scenario: {cap(sc.title)}</span>
                <button className="reroll" disabled={p.busy} onClick={() => p.onReroll(i)} title="Ask Yumon for a different version of just this scenario">
                  {p.rerolling === i ? "rewriting" : "reroll"}
                </button>
              </div>
              {sc.steps.map((s, k) => (
                <div key={k} className={`g-step ${mark(sc.title, s.text)}`}>
                  {stepLine(s)}
                </div>
              ))}
            </div>
          ))}
          {p.live && <div className="g-caret" aria-hidden />}
        </div>
      )}

      {p.view === "edit" && (
        <div className="spec-edit">
          <textarea value={p.text} spellCheck={false} readOnly={p.completing} onChange={(e) => p.onEdit(e.target.value)} aria-label="Spec text" />
          <button className="link" disabled={!p.canComplete} onClick={p.onComplete} title="Yumon writes the rest of the spec after your text (title, background, first scenario...)">
            {p.completing ? "Completing" : "Complete Gherkin"}
          </button>
          {p.edited && !p.completing && (
            <button className="link" onClick={p.onResetEdit}>
              Discard my edits
            </button>
          )}
        </div>
      )}

      {p.view === "raw" && (
        <pre className="spec-raw">
          <span className="raw-prompt">{p.prompt}</span>
          <span className="raw-out">{p.output}</span>
        </pre>
      )}

      {!p.live && (p.fixes.length > 0 || p.edited || p.lines.some((l) => !l.key)) && (
        <details className="fixes" open={p.fixes.length > 0 && p.fixes.length <= 3}>
          <summary>
            {p.edited ? "Your edits are rendered as written" : `Corrections (${p.fixes.length})`}
            {p.lines.some((l) => !l.key) && <span> · {p.lines.filter((l) => !l.key).length} off-grammar</span>}
          </summary>
          {!p.edited && (
            <ul>
              {p.fixes.map((f, i) => (
                <li key={i} data-kind={f.kind}>
                  <b>{f.kind}</b> {f.note}
                </li>
              ))}
            </ul>
          )}
          {p.lines.some((l) => !l.key) && (
            <p className="fixes-off">Off-grammar lines are kept in the spec but no renderer reads them.</p>
          )}
        </details>
      )}
    </div>
  );
}
