// ui_logic: one wireframe frame per scenario. The frame shows the page, the fields the user fills,
// the buttons they press (in order), and the checks that follow. Lines off the grammar are listed
// under the frame, not drawn.
import { type RenderProps, cap, lines } from "./util.ts";

export function UiStoryboard({ spec, onPoint }: RenderProps) {
  const ls = lines("ui_logic", spec);
  const bg = ls.filter((l) => l.scenario === -1);
  if (!spec.scenarios.length) return <p className="empty">No scenarios yet.</p>;
  return (
    <div className="board">
      {spec.scenarios.map((sc, i) => {
        const mine = [...bg, ...ls.filter((l) => l.scenario === i)];
        const page = mine.map((l) => l.m?.slots.page ?? (l.m?.slots.one && /on_new|on_one/.test(l.m.key) ? `new ${l.m.slots.one}` : null)).find(Boolean);
        const inputs: { label: string; value: string; kind: string }[] = [];
        const actions: { label: string; n: number }[] = [];
        const checks: string[] = [];
        const loose: string[] = [];
        let n = 0;
        for (const l of mine) {
          const m = l.m;
          if (!m) {
            if (l.scenario === i) loose.push(l.step.text);
            continue;
          }
          const s = m.slots;
          if (m.key === "w.fill" || m.key === "w.change") inputs.push({ label: s.label, value: s.value, kind: "text" });
          else if (m.key === "w.select") inputs.push({ label: s.label, value: s.value, kind: "select" });
          else if (m.key === "w.check" || m.key === "w.uncheck") inputs.push({ label: s.label, value: m.key === "w.check" ? "on" : "off", kind: "check" });
          else if (m.key === "w.leave_empty" || m.key === "w.clear") inputs.push({ label: s.label, value: "", kind: "text" });
          else if (/^w\.(click_button|click_link|tb_click|menu_choose|submit|confirm|cancel_dialog|press|search)/.test(m.key)) actions.push({ label: s.button ?? s.link ?? s.item ?? s.key ?? s.q ?? l.step.text.replace(/^i /, ""), n: ++n });
          else if (l.step.role === "then") checks.push(l.step.text);
        }
        return (
          <figure key={i} className="frame" onMouseEnter={() => onPoint?.(i)} onMouseLeave={() => onPoint?.(null)}>
            <figcaption>
              <span>{String(i + 1).padStart(2, "0")}</span> {cap(sc.title)}
            </figcaption>
            <div className="screen">
              <div className="screen-bar">{page ? cap(page) : cap(spec.title)}</div>
              {inputs.map((f, k) => (
                <label key={k} className={`wf wf-${f.kind}`}>
                  <span>{f.label}</span>
                  <b>{f.kind === "check" ? (f.value === "on" ? "[x]" : "[ ]") : f.value || " "}</b>
                </label>
              ))}
              <div className="wf-actions">
                {actions.map((a) => (
                  <span key={a.n} className="wf-btn">
                    <i>{a.n}</i>
                    {a.label}
                  </span>
                ))}
              </div>
            </div>
            {checks.length > 0 && (
              <ul className="checks">
                {checks.map((c, k) => (
                  <li key={k}>{cap(c)}</li>
                ))}
              </ul>
            )}
            {loose.length > 0 && <p className="loose">Not drawn: {loose.map((t) => `"${t}"`).join(", ")}</p>}
          </figure>
        );
      })}
    </div>
  );
}
