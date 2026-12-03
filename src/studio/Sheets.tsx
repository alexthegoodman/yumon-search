// Sheets on the desk: one per run of a station (Gherkin or text), and the launch kit, which holds
// one station sheet per station it feeds.
import { type ReactNode, lazy, Suspense, useMemo, useRef, useState } from "react";
import { type RunResult, pageText, runStream, searchPages, type PageHit } from "./client.ts";
import { parse, serialize } from "./gherkin.ts";
import { type KitBrief, KIT_STATIONS, kitBriefs } from "./kit.ts";
import { ArchStack } from "./render/ArchStack.tsx";
import { ApiTable } from "./render/ApiTable.tsx";
import { ArticlePlan } from "./render/ArticlePlan.tsx";
import { IdeaCard } from "./render/IdeaCard.tsx";
import { UiStoryboard } from "./render/UiStoryboard.tsx";
import type { RenderProps } from "./render/util.ts";
import { type Brief, report, repair } from "./repair.ts";
import { SpecPane, type SpecView } from "./SpecPane.tsx";
import { STATION, STATIONS, type Station, type StationId } from "./stations.ts";
import { checkCategory, checkExtract, checkRoute, checkSummary, sentences } from "./text-tools.ts";

export interface RunState {
  status: "idle" | "running" | "done" | "error";
  live: string;
  result?: RunResult;
  error?: string;
}

export interface StationSheetData {
  kind: "station";
  key: string;
  station: StationId;
  brief: Brief;
  run: RunState;
  /** The user's own text for the spec, when they edited it. */
  edited: string | null;
  kit?: string;
}

export interface KitSheetData {
  kind: "kit";
  key: string;
  brief: KitBrief;
  include: StationId[];
  children: string[];
}

export interface GridCell {
  seed: number;
  run: RunState;
}

/** Sixteen sampled takes of one station from one brief, shown 4x4. */
export interface GridSheetData {
  kind: "grid";
  key: string;
  station: StationId;
  brief: Brief;
  temperature: number;
  cells: GridCell[];
}

export type SheetData = StationSheetData | KitSheetData | GridSheetData;

// Three.js, Konva and the game runtime load only when a sheet needs them.
const AssetView = lazy(() => import("./render/AssetView.tsx").then((m) => ({ default: m.AssetView })));
const MotionPlayer = lazy(() => import("./render/MotionPlayer.tsx").then((m) => ({ default: m.MotionPlayer })));
const GamePlay = lazy(() => import("./render/GamePlay.tsx").then((m) => ({ default: m.GamePlay })));

export const RENDER: Partial<Record<StationId, (p: RenderProps) => ReactNode>> = {
  idea: IdeaCard,
  ml_arch: ArchStack,
  game_logic: GamePlay,
  crud_api: ApiTable,
  ui_logic: UiStoryboard,
  short_article: ArticlePlan,
  motion_video: MotionPlayer,
  asset_3d: AssetView,
};

const num = (id: StationId) => String(STATIONS.findIndex((s) => s.id === id) + 1).padStart(2, "0");
const secs = (r?: RunResult) =>
  r ? `${r.tokens} tokens · ${((r.prefillMs + r.msPerToken * r.tokens) / 1000).toFixed(1)} s${r.constrained ? ` · ${r.overridden ?? 0} masked` : ""}` : "";

/** The text a run sends for a station and brief. */
export function inputFor(station: Station, brief: Brief) {
  if (station.mode === "gherkin") return { text: station.opening!(brief), options: {} };
  return { text: brief.text ?? "", options: { style: brief.style, fields: brief.fields } };
}

// ---- brief form -------------------------------------------------------------------------------

export function BriefForm({ station, brief, onChange, onRun, onAgain, busy, ran, extra, go, more }: { station: Station; brief: Brief; onChange: (b: Brief) => void; onRun: () => void; onAgain?: () => void; busy: boolean; ran: boolean; extra?: ReactNode; go?: string; more?: ReactNode }) {
  return (
    <form
      className="brief"
      onSubmit={(e) => {
        e.preventDefault();
        onRun();
      }}
    >
      {station.fields.map((f) => (
        <label key={f.key} className={f.long ? "is-long" : ""}>
          <span>{f.label}</span>
          {f.options ? (
            <select value={brief[f.key] ?? f.options[0]} onChange={(e) => onChange({ ...brief, [f.key]: e.target.value })}>
              {f.options.map((o) => (
                <option key={o}>{o}</option>
              ))}
            </select>
          ) : f.long ? (
            <textarea rows={station.mode === "text" && f.key === "text" ? 4 : 2} value={brief[f.key] ?? ""} onChange={(e) => onChange({ ...brief, [f.key]: e.target.value })} />
          ) : (
            <input value={brief[f.key] ?? ""} onChange={(e) => onChange({ ...brief, [f.key]: e.target.value })} />
          )}
        </label>
      ))}
      {extra}
      <div className="brief-go">
        <button type="submit" className="go" disabled={busy}>
          {go ?? (busy ? "Writing" : ran ? "Draft again" : "Draft")}
        </button>
        {ran && onAgain && station.mode === "gherkin" && (
          <button type="button" disabled={busy} onClick={onAgain} title="Sample a different draft (temperature 0.8)">
            Another take
          </button>
        )}
        {more}
      </div>
    </form>
  );
}

/** Pull text from the search index into a text station. */
function FromSearch({ onPick }: { onPick: (text: string, title: string) => void }) {
  const [q, setQ] = useState("");
  const [hits, setHits] = useState<PageHit[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  return (
    <div className="from-search">
      <input
        placeholder="or take text from a search result"
        value={q}
        onChange={(e) => setQ(e.target.value)}
        onKeyDown={async (e) => {
          if (e.key !== "Enter") return;
          e.preventDefault();
          setErr(null);
          try {
            setHits(await searchPages(q));
          } catch (x: any) {
            setErr(x.message);
          }
        }}
      />
      {err && <p className="err">{err}</p>}
      {hits && (
        <ul>
          {hits.length === 0 && <li className="muted">No pages match.</li>}
          {hits.map((h) => (
            <li key={h.id}>
              <button
                type="button"
                onClick={async () => {
                  try {
                    const t = await pageText(h.id);
                    onPick(sentences(t).slice(0, 6).join(" "), h.title ?? h.url);
                    setHits(null);
                  } catch (x: any) {
                    setErr(x.message);
                  }
                }}
              >
                {h.title || h.url} <small>{h.domain}</small>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

// ---- station sheet ----------------------------------------------------------------------------

interface SheetProps {
  sheet: StationSheetData;
  update: (key: string, patch: Partial<StationSheetData> | ((s: StationSheetData) => Partial<StationSheetData>)) => void;
  remove: (key: string) => void;
  openStation: (id: StationId, brief: Brief) => void;
  /** Gherkin stations: open a 4x4 concept grid with this sheet's brief. */
  openGrid?: (id: StationId, brief: Brief) => void;
}

export async function runSheet(sheet: StationSheetData, update: SheetProps["update"], opts: { temperature?: number; seed?: number } = {}) {
  const station = STATION[sheet.station];
  const { text, options } = inputFor(station, sheet.brief);
  update(sheet.key, { run: { status: "running", live: "" }, edited: null });
  try {
    const result = await runStream({ specialist: sheet.station, text, options, ...opts }, (live) => update(sheet.key, (s) => ({ run: { ...s.run, live } })));
    update(sheet.key, { run: { status: "done", live: result.text, result } });
  } catch (e: any) {
    update(sheet.key, (s) => ({ run: { ...s.run, status: "error", error: e?.message ?? String(e) } }));
  }
}

export function StationSheet({ sheet, update, remove, openStation, openGrid }: SheetProps) {
  const station = STATION[sheet.station];
  const busy = sheet.run.status === "running";
  return (
    <section className={`sheet sheet-${station.mode}`} style={{ "--accent": station.accent } as React.CSSProperties} data-station={station.id} data-status={sheet.run.status}>
      <header className="sheet-head">
        <span className="sheet-num">{num(station.id)}</span>
        <h3>{station.name}</h3>
        <span className="sheet-does">{station.does}</span>
        <span className="sheet-status">
          {busy ? `writing · ${sheet.run.live.length} chars` : sheet.run.status === "done" ? secs(sheet.run.result) : sheet.run.status === "error" ? "failed" : "not run"}
        </span>
        <button className="x" onClick={() => remove(sheet.key)} aria-label="Remove sheet">
          ×
        </button>
      </header>
      <BriefForm
        station={station}
        brief={sheet.brief}
        onChange={(brief) => update(sheet.key, { brief })}
        onRun={() => runSheet(sheet, update)}
        onAgain={() => runSheet(sheet, update, { temperature: 0.8, seed: Math.floor(Math.random() * 2 ** 31) })}
        busy={busy}
        ran={sheet.run.status !== "idle"}
        extra={station.mode === "text" && station.id !== "router" ? <FromSearch onPick={(text) => update(sheet.key, { brief: { ...sheet.brief, text } })} /> : undefined}
        more={
          openGrid &&
          station.mode === "gherkin" && (
            <button type="button" onClick={() => openGrid(station.id, sheet.brief)} title="Sixteen sampled drafts of this brief, side by side">
              16 concepts
            </button>
          )
        }
      />
      {sheet.run.status === "error" && <p className="err">Yumon could not run: {sheet.run.error}</p>}
      {station.mode === "gherkin" ? <GherkinBody sheet={sheet} update={update} /> : sheet.run.status !== "idle" && <TextBody sheet={sheet} openStation={openStation} />}
    </section>
  );
}

function GherkinBody({ sheet, update }: { sheet: StationSheetData; update: SheetProps["update"] }) {
  const station = STATION[sheet.station];
  const [view, setView] = useState<SpecView>("read");
  const [point, setPoint] = useState<number | null>(null);
  const [rerolling, setRerolling] = useState<number | null>(null);
  const abort = useRef<AbortController | null>(null);
  const prompt = sheet.run.result?.prompt ?? station.opening!(sheet.brief);
  const output = sheet.run.result?.text ?? sheet.run.live;
  const live = sheet.run.status === "running";
  const fixed = useMemo(() => repair(station.id, prompt + output, sheet.brief, live ? "eos" : sheet.run.result?.ended ?? "eos"), [station.id, prompt, output, sheet.brief, live, sheet.run.result?.ended]);
  const shown = useMemo(() => {
    if (sheet.edited === null) return fixed;
    const spec = parse(sheet.edited);
    return { ...fixed, spec, text: sheet.edited, fixes: [], ...report(station.id, spec) };
  }, [fixed, sheet.edited, station.id]);

  const reroll = async (i: number) => {
    const head = { ...shown.spec, scenarios: shown.spec.scenarios.slice(0, i) };
    const prefix = serialize(head) + "\n  Scenario:";
    setRerolling(i);
    abort.current = new AbortController();
    let got = "";
    try {
      await runStream({ specialist: station.id, text: prefix, temperature: 0.8, seed: Math.floor(Math.random() * 2 ** 31) }, (t) => {
        got = t;
        // One scenario is enough: stop once Yumon starts the next.
        if (/\n\s*scenario:/i.test(t)) abort.current?.abort();
      }, abort.current.signal);
    } catch (e: any) {
      if (e?.name !== "AbortError") {
        setRerolling(null);
        return update(sheet.key, (s) => ({ run: { ...s.run, error: e?.message ?? String(e) } }));
      }
    }
    const fresh = parse(prefix + got.split(/\n\s*scenario:/i)[0]).scenarios[i];
    setRerolling(null);
    if (!fresh?.steps.length) return;
    const next = { ...shown.spec, scenarios: shown.spec.scenarios.map((s, k) => (k === i ? fresh : s)) };
    update(sheet.key, { edited: serialize(next) });
  };

  // Complete: Yumon continues the Edit text as written (title, background, a scenario...).
  const [completing, setCompleting] = useState(false);
  const complete = async () => {
    const prefix = shown.text.replace(/\s+$/, "") + "\n";
    setCompleting(true);
    try {
      await runStream({ specialist: station.id, text: prefix }, (t) => update(sheet.key, { edited: prefix + t }));
    } catch (e: any) {
      update(sheet.key, (s) => ({ run: { ...s.run, error: e?.message ?? String(e) } }));
    }
    setCompleting(false);
  };

  const Render = RENDER[station.id];
  const hasSpec = shown.spec.background.length > 0 || shown.spec.scenarios.length > 0;
  return (
    <div className="sheet-body">
      <SpecPane
        view={view}
        setView={setView}
        spec={shown.spec}
        lines={shown.lines}
        understood={shown.understood}
        fixes={shown.fixes}
        edited={sheet.edited !== null}
        text={shown.text}
        onEdit={(t) => update(sheet.key, { edited: t })}
        onResetEdit={() => update(sheet.key, { edited: null })}
        prompt={prompt}
        output={output}
        live={live}
        point={point}
        rerolling={rerolling}
        onReroll={reroll}
        busy={live || rerolling !== null || completing || sheet.run.status === "idle"}
        onComplete={complete}
        completing={completing}
        canComplete={!live && rerolling === null && !completing}
      />
      <div className="render">
        {sheet.run.status === "idle" && sheet.edited === null ? (
          <p className="empty">
            {station.output}. Press Draft: Yumon continues the opening shown under <b>Raw Yumon</b>.
          </p>
        ) : live && !hasSpec ? (
          <p className="empty">Yumon is writing.</p>
        ) : (
          Render && (
            <Suspense fallback={<p className="empty">Loading the renderer.</p>}>
              <Render spec={shown.spec} onPoint={setPoint} />
            </Suspense>
          )
        )}
      </div>
    </div>
  );
}

// ---- text stations ----------------------------------------------------------------------------

function TextBody({ sheet, openStation }: { sheet: StationSheetData; openStation: SheetProps["openStation"] }) {
  const out = sheet.run.result?.text ?? sheet.run.live;
  const input = sheet.run.result ? sheet.run.result.prompt.split("\n").slice(1, -1).join("\n") : sheet.brief.text ?? "";
  const done = sheet.run.status === "done";
  const raw = (
    <details className="raw-io">
      <summary>Raw Yumon</summary>
      <pre>
        <span className="raw-prompt">{sheet.run.result?.prompt ?? ""}</span>
        <span className="raw-out">{out}</span>
      </pre>
    </details>
  );
  if (!done) return <pre className="text-live">{out || "…"}</pre>;
  const fixes = (list: { kind: string; note: string }[]) =>
    list.length > 0 && (
      <ul className="fixes-inline">
        {list.map((f, i) => (
          <li key={i} data-kind={f.kind}>
            <b>{f.kind}</b> {f.note}
          </li>
        ))}
      </ul>
    );

  if (sheet.station === "router") {
    const c = checkRoute(input, out, STATIONS.map((s) => s.id));
    const pick = c.pick.specialist as StationId | null;
    return (
      <div className="text-out">
        <div className="route">
          <div>
            <small>Yumon</small>
            <b>{c.yumon.specialist ?? "?"}</b>
            <i>{c.yumon.topic || "no topic"}</i>
          </div>
          <div>
            <small>Keywords</small>
            <b>{c.keywords.specialist ?? "no match"}</b>
            <i>{c.keywords.topic}</i>
          </div>
          <div className="route-pick">
            <small>Going with</small>
            <b>{pick ? STATION[pick].name : "nothing"}</b>
            {pick && (
              <button className="go" onClick={() => openStation(pick, briefFromTopic(pick, c.pick.topic))}>
                Open {STATION[pick].name} with "{c.pick.topic}"
              </button>
            )}
          </div>
        </div>
        {fixes(c.fixes)}
        {raw}
      </div>
    );
  }
  if (sheet.station === "summarizer") {
    const c = checkSummary(input, out);
    const src = sentences(input);
    const used = new Set(c.lines.map((l) => l.source));
    return (
      <div className="text-out">
        <ol className="summary">
          {c.lines.map((l, i) => (
            <li key={i} data-snapped={l.snapped}>
              {l.text}
              {l.source !== null && <sup>s{l.source + 1}</sup>}
            </li>
          ))}
        </ol>
        <p className="source">
          {src.map((s, i) => (
            <span key={i} className={used.has(i) ? "is-used" : ""}>
              <sup>s{i + 1}</sup> {s}{" "}
            </span>
          ))}
        </p>
        {fixes(c.fixes)}
        {raw}
      </div>
    );
  }
  if (sheet.station === "extractor") {
    const c = checkExtract(input, out, sheet.brief.fields ?? STATION.extractor.example.fields);
    return (
      <div className="text-out">
        <table className="fields">
          <tbody>
            {c.fields.map((f) => (
              <tr key={f.key} data-status={f.status}>
                <th>{f.key}</th>
                <td>{f.value || <i>not found</i>}</td>
                <td className="muted">{f.status === "found" ? "Yumon, in the text" : f.status === "corrected" ? `pattern (Yumon: ${f.yumon ?? "nothing"})` : `Yumon: ${f.yumon ?? "nothing"}`}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {raw}
      </div>
    );
  }
  const c = checkCategory(input, out);
  return (
    <div className="text-out">
      <div className="category">
        <b>{c.pick.category ?? "?"}</b>
        {c.pick.tags.map((t) => (
          <span key={t}>{t}</span>
        ))}
      </div>
      <ul className="votes">
        <li className={c.yumon.category === c.pick.category ? "is-pick" : ""}>Yumon: {c.yumon.category ?? "nothing"}</li>
        {c.votes.map((v) => (
          <li key={v.cat} className={v.cat === c.pick.category ? "is-pick" : ""}>
            {v.cat}: {v.hits.join(", ")}
          </li>
        ))}
      </ul>
      {fixes(c.fixes)}
      {raw}
    </div>
  );
}

/** A routed topic dropped into the station's main field. */
export function briefFromTopic(id: StationId, topic: string): Brief {
  const s = STATION[id];
  const b: Brief = { ...s.example };
  const main = [...s.fields].reverse().find((f) => !f.options);
  if (main && topic) b[main.key] = topic;
  return b;
}

// ---- launch kit -------------------------------------------------------------------------------

export function KitSheet({ kit, children, setKit, build, remove, building }: { kit: KitSheetData; children: ReactNode; setKit: (patch: Partial<KitSheetData>) => void; build: () => void; remove: () => void; building: boolean }) {
  const briefs = kitBriefs(kit.brief);
  const set = (patch: Partial<KitBrief>) => setKit({ brief: { ...kit.brief, ...patch } });
  return (
    <section className="kit">
      <header className="kit-head">
        <span className="kit-tag">Launch kit</span>
        <h3>{kit.brief.name || "Untitled"}</h3>
        <button className="x" onClick={remove} aria-label="Remove kit">
          ×
        </button>
      </header>
      <div className="kit-form">
        <label className="is-long">
          <span>Pitch</span>
          <textarea rows={2} value={kit.brief.pitch} onChange={(e) => set({ pitch: e.target.value })} />
        </label>
        <label>
          <span>Name</span>
          <input value={kit.brief.name} onChange={(e) => set({ name: e.target.value })} />
        </label>
        <label>
          <span>Main thing (plural)</span>
          <input value={kit.brief.resource} onChange={(e) => set({ resource: e.target.value })} />
        </label>
        <label>
          <span>Who uses it</span>
          <input value={kit.brief.role} onChange={(e) => set({ role: e.target.value })} />
        </label>
      </div>
      <table className="kit-plan">
        <tbody>
          {KIT_STATIONS.map(({ id }) => {
            const s = STATION[id];
            const on = kit.include.includes(id);
            return (
              <tr key={id} className={on ? "" : "is-off"} style={{ "--accent": s.accent } as React.CSSProperties}>
                <td>
                  <label className="kit-check">
                    <input type="checkbox" checked={on} onChange={() => setKit({ include: on ? kit.include.filter((x) => x !== id) : [...kit.include, id] })} />
                    {s.name}
                  </label>
                </td>
                <td className="muted">
                  {Object.entries(briefs[id])
                    .map(([k, v]) => `${k}: ${v}`)
                    .join(" · ")}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <div className="brief-go">
        <button className="go" disabled={building || !kit.include.length || !kit.brief.pitch.trim()} onClick={build}>
          {building ? "Building" : kit.children.length ? "Build again" : `Build ${kit.include.length} sheets`}
        </button>
        <span className="muted">Runs one station at a time; about 10 s per spec.</span>
      </div>
      <div className="kit-sheets">{children}</div>
    </section>
  );
}
