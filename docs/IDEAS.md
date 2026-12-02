Here are the highest-leverage innovations I’d recommend to take it to the next level—grouped by where they unlock the most magic from what you already built:
──────
1. Close the Loop: "From Spec to Real Artifact" (Exports)

Right now, every renderer builds rich in-memory artifacts (g.html in src/studio/render/GamePlay.tsx, a THREE.Scene in src/studio/render/AssetView.tsx, and a deterministic frameAt(t) Konva stage in src/studio/render/MotionPlayer.tsx), but
nothing leaves the desk except localStorage.

• 3D Asset → .glb / .gltf: Three.js already ships GLTFExporter. One button turns a Gherkin prop into a mesh ready for Blender, Godot, or Unity.
• Game Logic → Standalone .html: buildGame() already compiles a self-contained HTML/JS string—adding a Download playable HTML button is almost free.
• Motion → .webm / .mp4: Because MotionPlayer is driven by a pure frameAt(t) function, you can step t deterministically and record the Konva canvas via captureStream() + MediaRecorder (or render crisp frames) into a downloadable video. Good spot for Mediabunny, rather than raw WebCodecs.
• CRUD API / ML Arch → Starter Code: Export an OpenAPI 3.1 spec / fetch client from src/studio/render/ApiTable.tsx, or a PyTorch nn.Module / Burn skeleton from src/studio/render/ArchStack.tsx. Could even train models in-browser using Hyperfield, although we would need convenient data solutions for the user to make that usable.
• Launch Kit → Product Dossier: Bundle an entire KitSheet into a single Markdown/HTML/ZIP package.
──────
2. Grammar-Constrained Decoding on the Server

In src/studio/SpecPane.tsx, Yumon currently samples freely, repair() patches what it can, and off-grammar lines are left unused by the renderers.

• Because you run inference locally in server/yumon/runtime.ts, you control the logits before sampling.
• Masking invalid tokens / enforcing step prefixes at decode time (matching each station's training grammar) would push % on grammar close to 100%, stop wasting the 512-token budget on malformed lines, and dramatically raise the hit rate of
the 16 concepts grid without retraining a single weight.
──────
3. True Cross-Station Chaining (Beyond Heuristic guessKit)

Currently, src/studio/kit.ts uses guessKit(pitch) (plural/stopword heuristics) to fan one pitch out to all stations independently.

• Output-to-Input Piping: Let the Idea station’s output (target user, core loop, v1 scope) actually feed the briefs for UI Logic, CRUD API, Motion, and Article—and let categorizer / extractor enrich downstream prompts.
• "Send to Station" on every sheet:
    • Click a scenario in IdeaCard → "Turn into UI Storyboard" or "Spec the CRUD API for this".
    • Take a finished GamePlay → "Generate a 15s Promo Motion" for it.
    • Take a crawled page from FromSearch (src/studio/Sheets.tsx:130-177) → feed it into Idea ("Build a competitor/tool for this") or Article ("Write a breakdown of this"), not just the text-only stations.

──────
4. Bidirectional "Direct Manipulation ↔ Gherkin" Editing

Right now, editing is one-way (Edit text → live re-render). Making the renderers talk back to the Gherkin text turns Yumon into a true spatial/visual co-pilot:

• 3D Asset: Dragging/scaling a part in AssetView (with Three.js TransformControls) updates the move it to (x, y, z) line in the spec.
• Motion: Dragging a cue marker on the MotionPlayer timeline updates at <t> seconds in the spec.
• Follow-up: Because src/studio/SpecPane.tsx already supports per-scenario reroll, a user could tweak Part 1 visually in 3D, then hit reroll on Scenario 2 so Yumon adapts the rest of the object around their edit.
──────
5. Evolutionary "Breed & Mutate" in the 4×4 Concept Grid

In src/studio/Concepts.tsx, 16 concepts samples 16 independent seeds from the opening brief.

• "16 Variations of This Cell": Pick your favorite concept in the grid and branch 16 new takes keeping its first 1–2 scenarios fixed as the prefix.
• "Splice": Combine Scenario 1–2 from Cell A with Scenario 3+ from Cell B and let Yumon finish the rest.
• Auto-Curate: Use the existing understood grammar score (and rules count in GamePlay) to badge/sort the strongest takes—or automatically reroll cells that fall below a grammar threshold.
──────
6. Deeper Fusion with yumon-search

Since yumon-search already has a PGlite/Postgres index of crawled pages, links, tags, and headings:

• Search-Grounded Launch Kits: Before running a Launch Kit, optionally query yumon-search for related products/pages, run summarizer / extractor on the top hits, and use that real-world context to sharpen the Idea and Article briefs.
• Batch Enrichment: Use categorizer, summarizer, and extractor as an automatic post-crawl pipeline to tag and summarize pages in the search index itself.
• Named Projects in DB: Move Studio desk persistence from localStorage (yumon-studio-v1 in src/studio/StudioApp.tsx:13) into PGlite/Postgres tables so users can save, switch, and share named workspaces.