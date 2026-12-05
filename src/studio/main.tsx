import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { StudioProviderApp } from "./StudioApp.tsx";
import { loadGrammar } from "./grammar.ts";

// The renderers and the repair layer need each checkpoint's grammar before the first render.
const root = createRoot(document.getElementById("root")!);
loadGrammar().then(
  () => root.render(<StrictMode><StudioProviderApp /></StrictMode>),
  (e) => root.render(<p className="err">Could not load the station grammars: {String(e?.message ?? e)}</p>),
);
