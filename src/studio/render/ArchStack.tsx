// ml_arch: the network as a stack, input at the top. Blocks come from the scenarios in the order the
// data flows (stem, backbone, attention/routing/loop/latent, skip, head), training plan beside it.
import { type RenderProps, cap, first, lines } from "./util.ts";

const FLOW = [/input stem/i, /core .* block/i, /attention/i, /mixture of experts/i, /recurrent depth/i, /latent/i, /skip and residual/i, /output head/i];

export function ArchStack({ spec, onPoint }: RenderProps) {
  const ls = lines("ml_arch", spec);
  const g = (k: string) => first(ls, k);
  const depth = g("g.depth");
  const order = spec.scenarios
    .map((s, i) => ({ s, i, at: FLOW.findIndex((re) => re.test(s.title)) }))
    .filter((x) => x.at >= 0)
    .sort((a, b) => a.at - b.at);
  const train = spec.scenarios.findIndex((s) => /optimization/i.test(s.title));
  const repeated = (title: string) => /core .* block|attention|mixture|recurrent/i.test(title);
  return (
    <div className="arch">
      <div className="arch-stack">
        <div className="arch-io">
          <span>input</span>
          <code>{g("g.input").in_shape ?? "?"}</code>
        </div>
        {order.map(({ s, i }) => (
          <div key={i} className={`arch-block${repeated(s.title) ? " is-rep" : ""}`} onMouseEnter={() => onPoint?.(i)} onMouseLeave={() => onPoint?.(null)}>
            <div className="arch-head">
              <strong>{cap(s.title)}</strong>
              {repeated(s.title) && depth.layers && <em>x{depth.layers}</em>}
            </div>
            {ls
              .filter((l) => l.scenario === i && l.step.role === "then")
              .map((l, k) => (
                <p key={k}>{l.step.text}</p>
              ))}
          </div>
        ))}
        <div className="arch-io">
          <span>output</span>
          <code>{g("g.output").out_shape ?? "?"}</code>
        </div>
      </div>
      <dl className="arch-side">
        {(
          [
            ["Task", g("g.task").task],
            ["Width", depth.width],
            ["Blocks", depth.layers],
            ["Norm", g("g.norm").norm],
            ["Activation", g("g.act").act],
            ["Loss", g("g.loss").loss],
            ["Optimizer", g("g.opt").opt && `${g("g.opt").opt} @ ${g("g.opt").lr}`],
          ] as [string, string | undefined][]
        )
          .filter(([, v]) => v)
          .map(([k, v]) => (
            <div key={k}>
              <dt>{k}</dt>
              <dd>{v}</dd>
            </div>
          ))}
        {train >= 0 && (
          <div onMouseEnter={() => onPoint?.(train)} onMouseLeave={() => onPoint?.(null)}>
            <dt>Schedule</dt>
            <dd>{ls.filter((l) => l.scenario === train).map((l) => l.step.text).join("; ")}</dd>
          </div>
        )}
      </dl>
    </div>
  );
}
