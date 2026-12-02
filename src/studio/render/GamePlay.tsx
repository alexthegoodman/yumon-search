// game_logic: the spec compiled by the game-logic compiler (vendor/gherkin-game, from indie-machine)
// and played in a sandboxed iframe. Its CSP allows inline script only, so the game cannot reach the
// network. Lines the compiler could not use are listed under the game.
import { useMemo } from "react";
import { serialize } from "../gherkin.ts";
import { buildGame } from "../vendor/gherkin-game/emit.ts";
import type { RenderProps } from "./util.ts";

export function GamePlay({ spec, still }: RenderProps) {
  const built = useMemo(() => {
    try {
      return { game: buildGame(serialize(spec)), error: null };
    } catch (e: any) {
      return { game: null, error: e?.message ?? String(e) };
    }
  }, [spec]);
  if (!built.game) return <p className="empty">The compiler stopped: {built.error}</p>;
  const g = built.game;
  if (still)
    return (
      <div className="game game-still">
        <b>{g.title}</b>
        <span>
          {g.rules} rule{g.rules === 1 ? "" : "s"}
          {g.unmatched.length > 0 && ` · ${g.unmatched.length} unused`}
        </span>
      </div>
    );
  return (
    <div className="game">
      <iframe title={`${g.title} (playable)`} sandbox="allow-scripts" srcDoc={g.html} />
      <p className="game-meta">
        {g.rules} rule{g.rules === 1 ? "" : "s"} compiled · click the game, then arrow keys
        {g.unmatched.length > 0 && <> · {g.unmatched.length} line{g.unmatched.length > 1 ? "s" : ""} unused</>}
      </p>
      {g.unmatched.length > 0 && (
        <ul className="loose-list">
          {g.unmatched.map((u, k) => (
            <li key={k}>
              "{u.text}" {u.note && <i>({u.note})</i>}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
