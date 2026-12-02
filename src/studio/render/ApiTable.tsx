// crud_api: one row per endpoint (ids shown as :id, query strings kept as a note), with the
// statuses the scenarios promise and which scenario promises each.
import { type RenderProps, cap, lines } from "./util.ts";

const METHOD: Record<string, string> = { "w.get": "GET", "w.post": "POST", "w.put": "PUT", "w.patch": "PATCH", "w.delete": "DELETE" };

interface Row {
  method: string;
  path: string;
  queries: Set<string>;
  outcomes: { status: string; scenario: number; title: string; auth: string }[];
}

export function ApiTable({ spec, onPoint }: RenderProps) {
  const ls = lines("crud_api", spec);
  const rows = new Map<string, Row>();
  spec.scenarios.forEach((sc, i) => {
    const mine = ls.filter((l) => l.scenario === i);
    const call = mine.find((l) => l.m && METHOD[l.m.key]);
    if (!call?.m) return;
    const [raw, query] = call.m.slots.path.split("?");
    const path = raw.replace(/\/\d+(?=\/|$)/g, "/:id");
    const method = METHOD[call.m.key];
    const key = `${method} ${path}`;
    const row = rows.get(key) ?? { method, path, queries: new Set(), outcomes: [] };
    if (query) row.queries.add(query.replace(/=[^&]*/g, ""));
    const status = mine.find((l) => /status should be/.test(l.step.text))?.step.text.match(/(\d{3})/)?.[1] ?? "?";
    const auth = mine.some((l) => l.m?.key === "g.api_unauth") ? "no token" : mine.find((l) => l.m?.key === "g.api_auth")?.m?.slots.a_role ?? "";
    row.outcomes.push({ status, scenario: i, title: sc.title, auth });
    rows.set(key, row);
  });
  if (!rows.size) return <p className="empty">No request lines to tabulate yet.</p>;
  const order = ["GET", "POST", "PUT", "PATCH", "DELETE"];
  return (
    <table className="api">
      <thead>
        <tr>
          <th>Method</th>
          <th>Path</th>
          <th>Promises</th>
        </tr>
      </thead>
      <tbody>
        {[...rows.values()]
          .sort((a, b) => a.path.localeCompare(b.path) || order.indexOf(a.method) - order.indexOf(b.method))
          .map((r) => (
            <tr key={`${r.method} ${r.path}`}>
              <td>
                <span className={`verb verb-${r.method.toLowerCase()}`}>{r.method}</span>
              </td>
              <td>
                <code>{r.path}</code>
                {[...r.queries].map((q) => (
                  <small key={q}> ?{q}</small>
                ))}
              </td>
              <td>
                {r.outcomes.map((o, k) => (
                  <button key={k} className="outcome" data-ok={o.status.startsWith("2")} onMouseEnter={() => onPoint?.(o.scenario)} onMouseLeave={() => onPoint?.(null)}>
                    <b>{o.status}</b> {cap(o.title)}
                    {o.auth && <i> · {o.auth}</i>}
                  </button>
                ))}
              </td>
            </tr>
          ))}
      </tbody>
    </table>
  );
}
