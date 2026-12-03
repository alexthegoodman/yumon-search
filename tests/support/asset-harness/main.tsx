// Renders Studio's AssetView with no server: tests/asset-view.test.mjs hands it a grammar.json's
// templates and Gherkin texts (window.setup / window.show / window.report).
import { createRoot } from "react-dom/client";
import { parse } from "../../../src/studio/gherkin.ts";
import { setGrammar } from "../../../src/studio/grammar.ts";
import { AssetView, assetReport } from "../../../src/studio/render/AssetView.tsx";
import type { Library } from "../../../src/studio/render/asset4.ts";

const root = createRoot(document.getElementById("root")!);
const w = window as any;
w.setup = (templates: Record<string, string>, library?: Library) => setGrammar({ asset_3d: { sha256: "harness", generator: "harness", templates, library } });
w.report = (text: string) => assetReport(parse(text));
w.show = (texts: string[], still = true) =>
  root.render(
    <div className={still ? "grid" : "grid live"}>
      {texts.map((t, i) => {
        const spec = parse(t);
        return (
          <figure key={`${i}-${t.length}`}>
            <AssetView spec={spec} still={still} />
            <figcaption>{spec.title}</figcaption>
          </figure>
        );
      })}
    </div>,
  );
w.ready = true;
