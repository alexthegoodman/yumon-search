// Concept grid: one station, one brief, sixteen sampled drafts in a 4x4 grid. Each cell is the same
// repair + renderer a station sheet uses, drawn as a still thumbnail; open one to keep working on it.
import { memo, Suspense, useMemo } from "react";
import { repair } from "./repair.ts";
import { BriefForm, type GridCell, type GridSheetData, RENDER } from "./Sheets.tsx";
import { STATION, STATIONS } from "./stations.ts";

export const GRID_SIZE = 16;
export const VARIETY: { label: string; temperature: number }[] = [
  { label: "greedy", temperature: 0.0 },
  { label: "tight", temperature: 0.6 },
  { label: "moderate", temperature: 0.75 },
  { label: "varied", temperature: 0.9 },
  { label: "creative", temperature: 1.0 },
  { label: "confused", temperature: 1.2 }
];

export const newSeed = () => Math.floor(Math.random() * 2 ** 31);
export const freshCells = (): GridCell[] => Array.from({ length: GRID_SIZE }, () => ({ seed: newSeed(), run: { status: "idle", live: "" } }));

const num = (id: string) => String(STATIONS.findIndex((s) => s.id === id) + 1).padStart(2, "0");

interface GridProps {
  grid: GridSheetData;
  setGrid: (patch: Partial<GridSheetData>) => void;
  /** Runs the given cells (all when omitted), one after another. */
  run: (only?: number[]) => void;
  stop: () => void;
  running: boolean;
  /** Another grid is drawing; one at a time. */
  blocked: boolean;
  remove: () => void;
  open: (cell: number) => void;
}

export function GridSheet({ grid, setGrid, run, stop, running, blocked, remove, open }: GridProps) {
  const station = STATION[grid.station];
  const done = grid.cells.filter((c) => c.run.status === "done").length;
  const ran = grid.cells.some((c) => c.run.status !== "idle");
  const total = grid.cells.reduce((ms, c) => ms + (c.run.result ? c.run.result.prefillMs + c.run.result.msPerToken * c.run.result.tokens : 0), 0);
  return (
    <section className="sheet grid-sheet" style={{ "--accent": station.accent } as React.CSSProperties} data-station={station.id} data-status={running ? "running" : done === GRID_SIZE ? "done" : "idle"}>
      <header className="sheet-head">
        <span className="sheet-num">{num(station.id)}</span>
        <h3>
          {station.name} <em>x16</em>
        </h3>
        <span className="sheet-does">sixteen sampled drafts of one brief</span>
        <span className="sheet-status">
          {done}/{GRID_SIZE} drawn{total > 0 && ` · ${(total / 1000).toFixed(0)} s on the GPU`}
        </span>
        <button className="x" onClick={remove} aria-label="Remove sheet">
          ×
        </button>
      </header>
      <BriefForm
        station={station}
        brief={grid.brief}
        onChange={(brief) => setGrid({ brief })}
        onRun={() => (running ? stop() : run())}
        busy={blocked}
        ran={ran}
        go={running ? "Stop" : ran ? "Draw 16 again" : "Draw 16"}
        extra={
          <label>
            <span>Variety</span>
            <select value={grid.temperature} disabled={running} onChange={(e) => setGrid({ temperature: Number(e.target.value) })}>
              {VARIETY.map((v) => (
                <option key={v.label} value={v.temperature}>
                  {v.label} (temperature {v.temperature})
                </option>
              ))}
            </select>
          </label>
        }
        more={<span className="muted">{blocked ? "Another grid is drawing." : "One draft at a time on the shared GPU; a full grid takes a few minutes."}</span>}
      />
      <ol className="concepts">
        {grid.cells.map((c, i) => (
          <Concept key={i} grid={grid} cell={c} i={i} busy={running || blocked} reroll={() => run([i])} open={() => open(i)} />
        ))}
      </ol>
    </section>
  );
}

const Concept = memo(function Concept({ grid, cell, i, busy, reroll, open }: { grid: GridSheetData; cell: GridCell; i: number; busy: boolean; reroll: () => void; open: () => void }) {
  const station = STATION[grid.station];
  const prompt = cell.run.result?.prompt ?? station.opening!(grid.brief);
  const output = cell.run.result?.text ?? cell.run.live;
  const status = cell.run.status;
  const fixed = useMemo(() => (status === "done" ? repair(station.id, prompt + output, grid.brief, cell.run.result?.ended ?? "eos") : null), [status, station.id, prompt, output, grid.brief, cell.run.result?.ended]);
  const Render = RENDER[station.id];
  const label = `Concept ${i + 1}`;
  return (
    <li className="concept" data-status={status}>
      {fixed ? (
        <button className="concept-view" onClick={open} title={`Open ${label} as a sheet`} aria-label={`Open ${label}`}>
          <div className="concept-zoom" aria-hidden>
            {Render && (
              <Suspense fallback={null}>
                <Render spec={fixed.spec} still />
              </Suspense>
            )}
          </div>
        </button>
      ) : (
        <pre className="concept-live">{status === "running" ? output.slice(-420) || "…" : status === "error" ? cell.run.error : "waiting"}</pre>
      )}
      <footer>
        <span className="concept-num">{String(i + 1).padStart(2, "0")}</span>
        <span className="concept-title">{fixed ? fixed.spec.title || "Untitled" : status === "running" ? "drawing" : status === "error" ? "failed" : ""}</span>
        {fixed && fixed.understood !== null && <span className="concept-score" title="Step lines on the station's grammar">{Math.round(fixed.understood * 100)}%</span>}
        <button className="reroll" onClick={reroll} disabled={busy} title="Draw this cell again with a new seed">
          again
        </button>
      </footer>
    </li>
  );
});
