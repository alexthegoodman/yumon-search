Feature: Polite crawling of the seed sites
  The crawler runs as its own server (server/main.ts) and is driven only through its HTTP API,
  the same one the monitoring UI uses. Three mock sites stand in for the internet on loopback
  addresses, so each is its own domain: A = 127.0.0.2 (many pages), B = 127.0.0.3 (rate limits
  us once), C = 127.0.0.4 (robots.txt Crawl-delay: 3, links into a trap section). Every request
  the mock sites see is logged with start and end times. No real site is contacted.
  Settings for the run: concurrency 1, domain delay 1000 ms, 8 requests per domain per hour.

  Background:
    Given a fresh crawler database and the three mock sites as seeds
    And the crawl is started from the API

  Scenario: Page metadata is extracted
    When site A's home page has been crawled
    Then its page record has the title, description, absolute OG image, the largest favicon and the tags
    And its links include the internal pages and the links out to sites B and C
    And the long page stores the first 1024 of its 1500 body words, without nav or footer text

  Scenario: One domain is never hit twice at once or faster than its delay
    When the crawl has settled
    Then no two requests to the same site overlapped
    And requests to A and B are at least 1000 ms apart, robots.txt included
    And requests to C are at least 3000 ms apart, because of its Crawl-delay

  Scenario: Domains take turns
    When the crawl has settled
    Then within the first 9 requests every site was visited at least twice

  Scenario: The hourly cap parks a domain
    When the crawl has settled
    Then site A received exactly 8 requests even though it has more pages queued
    And the log says A hit its per-hour cap

  Scenario: robots.txt, nofollow and noindex are honoured
    When the crawl has settled
    Then the robots-disallowed page on A was never requested and is marked skipped
    And the page linked only from a nofollow page was never requested
    And the noindex page is stored without body text

  Scenario: Redirects and 429s are handled
    When the crawl has settled
    Then the redirecting page is done with HTTP 301 and its target is in the frontier
    And site B's rate-limited page was retried after its Retry-After and then stored

  Scenario: A blacklist entry added mid-crawl blocks queued URLs
    When site C's home page has been crawled
    And "127.0.0.4/trap" is added to the blacklist from the API
    Then the response says 5 queued URLs were blocked
    And no trap page is ever requested
