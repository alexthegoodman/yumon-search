Feature: Studio's 3D asset view draws what the spec says
  AssetView builds grammar v4 specs (yumon-pet scripts/gherkin/asset_3d_v4.ts: named Three.js objects,
  no numbers) and still reads v3 and v2 (asset_3d_ir.mjs) in Three.js.
  These scenarios feed it a dataset's own grammar.json (with its part library for v4) and samples with
  no server and no model, so a generator or importer change and the renderer are checked against each other.

  Background:
    Given the harness page is built from src/studio/render/AssetView.tsx
    And the grammar is the dataset's grammar.json (ASSET_DATA, default ../yumon-pet/training-cache/gherkin-3d-v4-threejs)

  Scenario: The renderer reads v4 with the importer's own rules
    Given the dataset's grammar.json has a part library
    Then src/studio/render/asset4.ts is identical to yumon-pet's scripts/gherkin/asset_3d_v4.ts (when that checkout is there)

  Scenario: Every sample is understood and every part is placed
    When the first 300 samples are built
    Then every step line matches the grammar
    And every mounted part finds its parent
    And no part reaches outside the Background's bounding box (v2, v3)
    And the parts span the box's width, depth and height (from the ground) to within 1% of its largest side (v2, v3)
    And the layout's world box equals the one the importer wrote for the sample, and every mesh is inside it (v4)

  Scenario: A contact sheet of different assets renders
    When one sample of each asset (up to 24) is shown as stills
    Then an image renders for each, none of them blank
    And a screenshot of the sheet is saved

  Scenario: The live view orbits a model
    When one sample is shown live
    Then a WebGL canvas renders with its parts listed and none flagged
