// idea: the spec as a one-page pitch. Every field is read straight off one template line.
import { type RenderProps, cap, first, lines } from "./util.ts";

export function IdeaCard({ spec, onPoint }: RenderProps) {
  const ls = lines("idea", spec);
  const g = (k: string) => first(ls, k);
  const by = (scenario: number) => ls.filter((l) => l.scenario === scenario);
  const sc = (re: RegExp) => spec.scenarios.findIndex((s) => re.test(s.title));
  const loop = sc(/core user loop/i);
  const v1 = sc(/first release/i);
  const stay = sc(/why users stay/i);
  const grow = sc(/spreads/i);
  const pay = sc(/revenue/i);
  const facts: [string, string | undefined][] = [
    ["For", g("g.audience").audience],
    ["Problem", g("g.problem").problem],
    ["Runs as", g("g.channel").channel],
    ["Model", g("g.pricing").pricing],
    ["Goal", g("g.stage").goal],
  ];
  const text = (i: number) => by(i).map((l) => l.step.text);
  const block = (i: number, label: string) =>
    i >= 0 && (
      <section className="idea-block" onMouseEnter={() => onPoint?.(i)} onMouseLeave={() => onPoint?.(null)}>
        <h4>{label}</h4>
        <ul>
          {text(i).map((t, k) => (
            <li key={k}>{cap(t)}</li>
          ))}
        </ul>
      </section>
    );
  const loopSteps = loop >= 0 ? by(loop) : [];
  return (
    <div className="idea">
      <p className="idea-pitch">{spec.description[0] ? cap(spec.description[0]) : spec.title}</p>
      <dl className="idea-facts">
        {facts
          .filter(([, v]) => v)
          .map(([k, v]) => (
            <div key={k}>
              <dt>{k}</dt>
              <dd>{v}</dd>
            </div>
          ))}
      </dl>
      {loop >= 0 && (
        <section className="idea-loop" onMouseEnter={() => onPoint?.(loop)} onMouseLeave={() => onPoint?.(null)}>
          <h4>Core loop</h4>
          <ol>
            {loopSteps.map((l, k) => (
              <li key={k} data-role={l.step.role}>
                <span>{l.step.role}</span>
                {l.step.text}
              </li>
            ))}
          </ol>
        </section>
      )}
      <div className="idea-grid">
        {block(v1, "Version one")}
        {block(stay, "Why they stay")}
        {block(grow, "How it spreads")}
        {block(pay, "Revenue")}
      </div>
    </div>
  );
}
