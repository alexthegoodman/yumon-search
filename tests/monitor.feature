Feature: Crawling monitor in the browser
  The React monitor (src/) is built with `npm run build` and served by the crawler server, which
  crawls the same three mock sites as crawler.feature. Chrome drives the page like a person
  would: buttons, forms and links only, no API calls from the test. Screenshots are saved to
  test-output/.

  Background:
    Given the built monitor served by a crawler with the three mock sites as seeds
    And the monitor is open in Chrome at /monitor

  Scenario: Starting a crawl from the browser
    Given the state pill reads "idle"
    When I click "Start crawl"
    Then the state pill reads "running"
    And the live log shows the run starting and pages being fetched

  Scenario: Tiles and charts fill in as the crawl runs
    When pages have been stored
    Then the "Pages stored" tile is above zero
    And the requests chart has bars, and hovering one shows a tooltip with every outcome
    And a screenshot of the overview is saved

  Scenario: Domains table shows each site's budget
    When I open the Domains tab
    Then all three mock sites are listed with their last-hour use against the cap
    And a screenshot of the domains table is saved

  Scenario: Editing the blacklist live
    When I open the Blacklist tab and add "127.0.0.3" with reason "test junk"
    Then the confirmation names the pattern and how many queued URLs were blocked
    And the entry is in the list
    And site B receives no requests after that

  Scenario: Inspecting a crawled page
    When I open the Pages tab and click site A's home page
    Then the detail shows its title, description, tags, body text and links out
    And a screenshot of the page detail is saved

  Scenario: Changing settings while running
    When I open Settings, set "Delay per domain" to 2000 and save
    Then the confirmation says the running crawl uses it
    And the Domains tab describes requests as 2.0 s apart

  Scenario: Pausing and stopping
    When I click "Pause"
    Then the state pill reads "paused"
    When I click "Stop"
    Then the state pill reads "idle"
