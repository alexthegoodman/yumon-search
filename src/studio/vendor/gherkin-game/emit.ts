// Compiled game (compile.ts) -> its source: one TypeScript file to read and download (the game's
// SPEC and setup, then the runtime), and a standalone HTML page that runs the JavaScript version
// for the preview iframe. The page's CSP allows inline script and style only, so it can make no
// network request.
import { compileGame, type CompiledGame } from "./compile.ts";
import { RUNTIME_JS, RUNTIME_TS } from "./runtime.gen.ts";

export type BuiltGame = CompiledGame & { ts: string; js: string; html: string };

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

export function buildGame(src: string): BuiltGame {
  const g = compileGame(src.toLowerCase());
  const spec = JSON.stringify(g.spec, null, 2);
  const head = [
    `// ${g.title}: compiled from Gherkin game logic by Indie Machine (/free-ai/game-logic).`,
    `// The Background became SPEC; each Scenario became one handler in setup(). The runtime follows.`,
    "",
  ];
  const ts = [
    ...head,
    `const SPEC: GameSpec = ${spec};`,
    "",
    g.setupTs,
    "",
    "// Started on load: the runtime's class is declared below this line.",
    `addEventListener("load", () => Game.run(document.getElementById("game") as HTMLCanvasElement, SPEC, setup));`,
    "",
    "// ---- runtime (lib/gherkin-game/runtime.ts) ----",
    "",
    RUNTIME_TS,
  ].join("\n");
  const js = [
    RUNTIME_JS,
    `const SPEC = ${spec};`,
    "",
    g.setupJs,
    "",
    `window.__game = Game.run(document.getElementById("game"), SPEC, setup);`,
    "",
  ].join("\n");
  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(g.title)}</title>
<style>
  html, body { margin: 0; background: #0b0f17; color: #e2e8f0; font: 12px ui-monospace, monospace; }
  main { display: flex; flex-direction: column; align-items: center; gap: 8px; padding: 12px; }
  canvas { max-width: 100%; height: auto; outline: 1px solid #334155; }
  canvas:focus { outline-color: #facc15; }
  p { margin: 0; color: #94a3b8; }
</style>
</head>
<body>
<main>
  <canvas id="game" tabindex="0"></canvas>
  <p>Click the game, then play. Arrow keys${g.spec.player.keys === "wasd" ? " are off; use W A S D" : g.spec.player.keys === "arrows" ? "" : " or W A S D"} to move. R restarts after a win or a loss.</p>
</main>
<script>
${js.replace(/<\/script/gi, "<\\/script")}
</script>
</body>
</html>
`;
  return { ...g, ts, js, html };
}
