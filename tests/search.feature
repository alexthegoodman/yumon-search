Feature: Search page
  The search page (src/search/, served at / after `npm run build`) has a search bar on top, a
  Yumon chat in the left third and a spreadsheet of results in the right two thirds. A search only
  runs on Enter or the Search button, and every search also starts a new chat opened with the
  query. Results come from GET /api/search (Postgres full-text, ranked). The index is the three
  mock sites from crawler.feature, crawled through the API before the browser opens; Yumon is the
  real int8 model on Dawn (needs `npm run link:yumon` and a WebGPU adapter). Screenshots are
  saved to test-output/.

  Background:
    Given a crawler that has indexed the three mock sites, with Yumon loaded
    And the search page is open in Chrome

  Scenario: Typing does not search
    When I type "friends" into the search bar without pressing Enter
    Then no search request is sent and the results pane still asks for a query
    And the chat is empty

  Scenario: Enter runs a search and starts a chat
    When I press Enter
    Then the results summary counts the matches for "friends" and the first row is "Site A & Friends"
    And the address bar holds ?q=friends
    And the chat opens with my query and Yumon's streamed reply finishes
    And a screenshot of the page is saved

  Scenario: OG images sit small to the left of the title
    Then the first row's thumbnail is Site A's OG image, loaded, about 46 by 24 pixels
    And it is left of the title link in the same cell
    And rows without an OG image show a placeholder of the same size

  Scenario: Following up in the chat
    When I send "what is it about?" in the chat
    Then the request carries the first turn as a memory
    And a second Yumon reply finishes under it

  Scenario: The button starts a new search and a new chat
    When I replace the query with "page" and click "Search"
    Then the results are for "page" and have more than one row
    And the chat holds only the new query and its reply

  Scenario: Sorting the sheet
    When I click the "Words" column header
    Then the rows are ordered by word count, largest first
    And clicking it again orders them smallest first

  Scenario: A query that matches nothing
    When I search for "zzqx nothingmatches"
    Then the results pane says nothing in the index matches

  Scenario: Dark theme
    Given the browser prefers a dark color scheme
    When I search for "friends"
    Then a dark screenshot of the page is saved

  Scenario: The crawler monitor moved to /monitor
    When I open /monitor
    Then the crawl state pill is shown
