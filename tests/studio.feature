Feature: Yumon Studio
  /studio (src/studio/, served after `npm run build`) puts twelve Yumon fine-tunes on one desk:
  a command bar with three equal ways in (route a request, open a station, build a launch kit),
  and a sheet per run. Gherkin stations show the spec (repaired, editable, raw) beside a small
  renderer; text stations check Yumon's answer against the input. Every correction is listed.
  The specialists are the real int8 models on Dawn (needs `npm run link:studio` and a WebGPU
  adapter); they load on first use. The index is the mock sites from crawler.feature. Screenshots
  go to test-output/.

  Background:
    Given a crawler that has indexed the mock sites
    And /studio is open in Chrome

  Scenario: Every station is on the page
    Then there are twelve station tiles, numbered 01 to 12, each saying what it makes
    And a screenshot of the page is saved

  Scenario: The router picks a station and says when it overrules Yumon
    When I type "make a promo video for my bakery launch" and press Enter
    Then a Router sheet finishes with "Going with Motion" and the topic "bakery launch"
    When I open Motion from the router sheet
    Then a Motion sheet appears with the subject "bakery launch"

  Scenario: A motion spec plays
    When I draft the Motion sheet
    Then the spec has scenarios, the player has a canvas and cue markers on its timeline
    And no cue is later than the video's duration
    And a screenshot of the sheet is saved

  Scenario: A 3D asset is built from the spec
    When I open the 3D Asset station and draft its example
    Then a WebGL canvas renders and the parts list names at least one part
    And a screenshot of the sheet is saved

  Scenario: Corrections are listed and the raw output is kept
    When I open CRUD API with "recipes" and draft it
    Then every endpoint in the table is under /api/recipes
    And the Raw Yumon tab starts with the exact opening Yumon was given

  Scenario: Editing the spec renders without calling Yumon
    When I change "/api/recipes" to "/api/meals" in the Edit tab
    Then the table shows /api/meals endpoints
    And no new Studio run was requested

  Scenario: Rerolling one scenario
    When I reroll the first scenario of the CRUD API sheet
    Then the request is the spec cut at that scenario, ending in "Scenario:"
    And the sheet still has a first scenario

  Scenario: The extractor only keeps values that are in the text
    When I open the Extractor and draft its example
    Then every field value appears in the input text, and email is "rosa@pineconeworks.com"

  Scenario: A text station reads a search result
    When I open the Summarizer, search "friends" in its search box and pick the first page
    Then the text box holds that page's text
    And drafting gives summary lines with their source sentences marked

  Scenario: A small launch kit
    When I type a pitch and press "Launch kit"
    Then a kit sheet guesses a name, a main thing and a role
    When I keep only Idea and Game Logic and build it
    Then two sheets finish inside the kit and the game plays in a sandboxed frame
    And a screenshot of the kit is saved

  Scenario: Sixteen concepts of one station
    When I press "16 concepts"
    Then text stations cannot be picked
    When I pick 3D Asset and press "Draw 16"
    Then sixteen runs go out one at a time, same opening, sampled, each with its own seed
    And all sixteen cells show a still render and no live WebGL canvas is left on the grid
    And a screenshot of the grid is saved
    When I draw cell 5 again
    Then exactly one more run goes out, with a new seed
    When I open concept 3
    Then a 3D Asset sheet with that draft appears above the grid, without calling Yumon
