Feature: Studio's 3D asset view draws what the spec says
  AssetView builds grammar v3 specs (and still reads v2) (yumon-pet scripts/gherkin/asset_3d_ir.mjs) in Three.js.
  These scenarios feed it a dataset's own grammar.json and samples with no server and no model,
  so a generator or importer change and the renderer are checked against each other.

  Background:
    Given the harness page is built from src/studio/render/AssetView.tsx
    And the grammar is the dataset's grammar.json (ASSET_DATA, default ../yumon-pet/training-cache/gherkin-3d-v3)

  Scenario: Every sample is understood and every part is placed
    When the first 300 samples are built
    Then every step line matches the grammar
    And every mounted part finds its parent
    And no part reaches outside the Background's bounding box
    And the parts span the box's width, depth and height (from the ground) to within 1% of its largest side (at least 0.06 units)

  Scenario: A contact sheet of different assets renders
    When one sample of each asset (up to 24) is shown as stills
    Then an image renders for each, none of them blank
    And a screenshot of the sheet is saved

  Scenario: The live view orbits a model
    When one sample is shown live
    Then a WebGL canvas renders with its parts listed and none flagged
