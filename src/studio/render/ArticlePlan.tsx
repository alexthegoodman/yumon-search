// short_article: the blueprint of the article. Sections in reading order with the instruction
// each one carries; the word budget split evenly across them.
import { type RenderProps, cap, first, lines } from "./util.ts";

const ORDER = [/opening hook/i, /key point 1/i, /key point 2/i, /key point 3/i, /concrete example/i, /common pitfall/i, /closing/i];

export function ArticlePlan({ spec, onPoint }: RenderProps) {
  const ls = lines("short_article", spec);
  const g = (k: string) => first(ls, k);
  const words = Number(g("g.budget").words) || 0;
  const sections = spec.scenarios
    .map((s, i) => ({ s, i, at: ORDER.findIndex((re) => re.test(s.title)) }))
    .sort((a, b) => (a.at < 0 ? 99 : a.at) - (b.at < 0 ? 99 : b.at));
  const each = words && sections.length ? Math.round(words / sections.length / 10) * 10 : 0;
  return (
    <article className="plan">
      <header>
        <h3>{cap(spec.title)}</h3>
        {g("g.thesis").thesis && <p className="plan-thesis">{cap(g("g.thesis").thesis)}.</p>}
        <div className="chips">
          {[g("g.audience").audience && `for ${g("g.audience").audience}`, g("g.tone").tone, g("g.format").format, words ? `${words} words` : ""]
            .filter(Boolean)
            .map((c) => (
              <span key={c}>{c}</span>
            ))}
        </div>
      </header>
      <ol>
        {sections.map(({ s, i }) => (
          <li key={i} onMouseEnter={() => onPoint?.(i)} onMouseLeave={() => onPoint?.(null)}>
            <div className="plan-sec">
              <strong>{cap(s.title.replace(/^key point \d+ - /i, ""))}</strong>
              {each > 0 && <em>~{each} words</em>}
            </div>
            {ls
              .filter((l) => l.scenario === i && l.step.role === "then")
              .map((l, k) => (
                <p key={k}>{cap(l.step.text)}</p>
              ))}
          </li>
        ))}
      </ol>
    </article>
  );
}
