# Civic 311 Dashboard

An accessible dashboard of 311 service requests in New York City, Chicago, San Francisco, Austin and Minneapolis: what people report to their city's non-emergency line, where, and how fast it gets resolved. Each city has its own page.

It is a static site. It has no server, no database, no accounts and no API keys, and it costs nothing to run.

**Live demo:** <https://samueloluwadoromi.github.io/civic-311-dashboard/>

![A short tour of the New York City page: comparing with last year, clicking a bar to filter by Heat/Hot Water, expanding the map, and switching to dark mode](docs/demo.gif)

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshot-dark.png">
  <img src="docs/screenshot.png" alt="The New York City page for Brooklyn, compared with the same period last year: the summary sentence, four key figures, requests per day, the top complaint types, median hours to close by borough, the map and the table by borough">
</picture>

## What it shows

- The main figures in a plain sentence or two
- Total requests, the share that is closed, the share closed within 7 days, and the median time to close
- A comparison with the previous period or the same period last year, in words, in the tables and as a second line in the chart
- The ten most common complaint types, and requests per day or month
- A chart by area (such as boroughs or council districts) that switches between the number of requests, the median time to close and the share closed within 7 days
- A clustered map of sampled requests, next to a table that counts all of them. A button expands the map to the width of the page and most of the screen's height.
- Filters for date range, area and complaint type, which update everything on the page. The date ranges are the latest 7 or 30 days, the latest 12 full months, and each of the last 24 months.
- Filtering by clicking a bar in a chart, and a tag for every active filter that removes it
- An address that holds the filters, so a link or a bookmark opens the same view
- The filters stay on screen while you scroll. On phones they fold behind a button that says what is chosen.
- Short explanations of how each figure is measured, behind a question mark
- A download of every figure on the page, as a CSV file that spreadsheets open
- A light and a dark theme. The page follows the device until you choose the other one, and remembers that.
- A picture and a description when someone shares a link to a city's page
- A switch between the saved snapshot and live data, for New York and Austin, for the latest 7 or 30 days without a comparison
- A warning when a city has stopped publishing, or when the saved copy has not been refreshed
- Links between the cities. They are not ranked against each other, because each names and closes requests in its own way.

## Quickstart

You need Node.js 24 (22.18 or later also works).

```sh
npm install
npm run dev       # Start the site locally, and print its address
npm run snapshot  # Optional: download the newest data of every city (takes 10 to 15 minutes)
```

| Command             | What it does                                                           |
| ------------------- | ---------------------------------------------------------------------- |
| `npm run build`     | Checks the types and builds the site into `dist/`                      |
| `npm run preview`   | Serves the built site                                                  |
| `npm test`          | Runs the unit tests                                                    |
| `npm run test:a11y` | Runs the accessibility tests on the built site, so build first         |
| `npm run previews`  | Draws the link preview pictures again, after a new city or new colours |
| `npm run lint`      | Runs ESLint and checks the formatting. `npm run format` fixes it       |

To update one city only, name it: `npm run snapshot -- austin`.

The accessibility tests need a browser once: `npx playwright install chromium`.

## Data

| City          | Dataset                                                                                   | Published by                | Terms                                                                                  |
| ------------- | ----------------------------------------------------------------------------------------- | --------------------------- | -------------------------------------------------------------------------------------- |
| New York City | [311 Service Requests from 2020 to Present](https://data.cityofnewyork.us/d/erm2-nwe9)    | NYC Open Data               | [NYC.gov Terms of Use](https://www.nyc.gov/home/terms-of-use.page)                     |
| Chicago       | [311 Service Requests](https://data.cityofchicago.org/d/v6vf-nfxy)                        | City of Chicago Data Portal | [Data Terms of Use](https://www.chicago.gov/city/en/narr/foia/data_disclaimer.html)    |
| San Francisco | [311 Cases](https://data.sf.gov/d/vw6y-z8j6)                                              | DataSF                      | [Public Domain Dedication and License](https://opendatacommons.org/licenses/pddl/1-0/) |
| Austin        | [Austin 311 Public Data](https://data.austintexas.gov/d/xwdj-i9he)                        | City of Austin Open Data    | Public domain, according to the dataset page                                           |
| Minneapolis   | [Public 311](https://opendata.minneapolismn.gov/search?q=public%20311), one file per year | Open Data Minneapolis       | Copyright waived, according to the dataset page                                        |

All datasets are public. Most are updated daily. Minneapolis updates less regularly: in early December 2026 its data ended on October 9. Chicago's terms require the disclaimer in the footer of its page:

> This site provides applications using data that has been modified for use from its original source, www.cityofchicago.org, the official website of the City of Chicago. The City of Chicago makes no claims as to the content, accuracy, timeliness, or completeness of any of the data provided at this site. The data provided at this site is subject to change at any time. It is understood that the data provided at this site is being used at one's own risk.

New York states that its data does not reveal who made a request; see the [NYC Open Data FAQ](https://www.nyc.gov/opendata/get-started/FAQs). This site shows totals, and on the map the type, day and rounded location of sampled requests. New York, Chicago and Minneapolis do not guarantee that their data is complete or accurate, and the same caution is wise for the others.

This project is independent. It is not affiliated with or endorsed by the cities.

### How the figures are made

- **Period:** the latest 7 or 30 full days in the dataset, or full calendar months. The newest day is still filling up, so it is left out. For Minneapolis, days at the end with less than a quarter of the usual requests for that weekday are left out too.
- **Closed:** requests whose status is "Closed". In Austin also "Duplicate (closed)" and "Closed -Incomplete", and in Chicago "Completed" and "Canceled". Minneapolis uses the code 0.
- **Left out in Chicago:** information-only calls and aircraft noise complaints. Between November 3 and December 2, 2026 they were 57% of all records. Most are closed the second they are recorded, which made the median time to close 0 hours, and the calls carry the address of the call centre.
- **Areas:** as stored in the dataset. Minneapolis stores none, so the script finds the community of each request from its location and the outlines that the city publishes. Chicago has 50 wards and 77 community areas, too many to compare, so the community areas are grouped into [nine parts of the city](https://en.wikipedia.org/wiki/Community_areas_of_Chicago). That grouping is common, but not official.
- **Time to close:** the time between the created and closed dates of closed requests. Requests that were closed before they were created are counted, but not timed.
- **Closed within 7 days:** counts only requests that are at least 7 days old, so recent periods are judged by the same rule as older ones. For the latest 7 days it is therefore always unknown.
- **Comparisons:** the previous period is the same number of days, the month or the 12 months right before. For the latest 7 or 30 days, last year means exactly 52 weeks earlier, so that the same weekdays are compared. Only the number of requests and the share closed within 7 days are compared. The share closed and the median would make every older period look better, because its requests have had more time to be closed. A complaint type that a city has renamed shows up as new.
- **Times over 12 months:** estimates. A median cannot be calculated from other medians, so each month's file also stores how many requests took how long, in steps of 10 percent, and the year combines those. Compared with the exact figures for New York, Chicago, San Francisco and Austin, the citywide times were within 2 percent. For groups of at least 30 closed requests, the typical difference was 1 percent and the largest 7 percent. All counts are exact, and so are the times for days and single months.
- **Complaint types:** as each city names them. New York stores some types in two spellings, such as "HEAT/HOT WATER" and "Heat/Hot Water". They are merged. The filter offers the 20 most common types of the last 12 months.
- **Map:** the snapshot holds an evenly spaced sample of up to 2,000 requests. Locations are rounded to four decimals, about 10 metres. Locations outside the city are left off the map, but the requests still count: Austin places some thousands of kilometres away.

### What to keep in mind

- Recent periods look faster than they are. Slow requests from the last days are still open, so they are not in the median yet.
- Some types in New York have a median of 0 hours, because the city records the same or nearly the same time for opening and closing many of them.
- Some requests have no area. In Minneapolis that is a quarter of them, because the city publishes them without a location. They include all complaints about homes. They count in the citywide figures only.
- Dates have no time zone (Minneapolis labels its local times as UTC), so a request that was open when the clocks changed is off by one hour.

## Accessibility

The target is WCAG 2.1 level AA.

**What was done**

- Landmarks, one main heading, a logical heading order and skip links
- A table with the same figures under every chart, because screen readers cannot read a canvas
- Everything works with a keyboard, with a visible focus. The map can be skipped, and does not trap the focus.
- A table of requests by area as the text alternative to the map
- A status line that announces new results, loading and errors
- Clicking a bar is a shortcut only. The menus do the same with a keyboard or a screen reader.
- Removing a filter tag moves the focus to the next one, so it never gets lost
- Selected items are marked with bold text and a symbol, not only with colour
- The filter bar never hides the control that has the focus, and it does not stick on low or zoomed-in screens
- Explanations open with a click, a tap or the keyboard, never only by pointing at something
- No animation for people who prefer reduced motion
- A dark theme with the same contrast as the light one, which follows the device's setting
- Reflow down to 320 pixels wide

**How it is tested**

[Playwright](https://playwright.dev) and [axe](https://github.com/dequelabs/axe-core) test every city's page at desktop and phone width, on every pull request and before every deployment. Any axe violation fails the build, whatever its severity, in the light and in the dark theme. Unit tests check the contrast of the colours in the charts, which axe cannot see. The tests also cover keyboard use, the filter bar, explanations, how much the page moves while loading, reflow with every area and complaint type in several date ranges, comparisons, failures, text spacing and reduced motion.

Axe skips a rule when the rule itself crashes, and then still reports no violations. Leaflet's map tiles caused exactly that for colour contrast, so the tests also fail when a rule crashes or when hardly any contrast was measured.

**Known limitations**

- Automated tests find only part of all accessibility problems. The site has not been tested with a screen reader, or by people with disabilities.
- The automated tests run in Chromium only, not in Safari or Firefox.
- The details of single requests on the map have no equivalent outside the map. The table gives the counts.

## Design decisions and tradeoffs

**Static only.** There is nothing to host, secure or pay for. In exchange, the snapshot is only as fresh as its last refresh.

**Snapshot first, live on request.** Each page opens from its city's file in `public/data`, so the demo works when the city's service is slow or down. Only the map's background needs another server. There is one file per date range, which the page loads when that range is chosen. It stores the figures for every combination of the other filters, so those work without asking a server. Live mode asks the city's API directly. If that fails, the page says so and returns to the snapshot.

**Live mode is slow.** In testing it took between 8 and 44 seconds for New York, and 1 to 2 seconds for Austin. New York's service sometimes does not answer in time, and then the page returns to the snapshot. The other cities have no live mode: Chicago's service often needs more than half a minute per question or gives up, and San Francisco's refuses the calculation of closing times, and the Minneapolis data has no areas to ask for. The API answers from several copies of the dataset, and some are a day behind. The page compares their dates and asks again, so that one view never mixes two versions. The script does the same for each period it downloads.

**A history that updates itself in parts.** Two years of requests are about 12 million records. The script downloads a month once and saves only its figures. Each later run downloads the newest two months or so, the same 30 days of last year, and one older month, the one that has waited longest, because old requests still get closed. So the share of closed requests in an older month can be up to about five months behind. An interrupted first download continues with the months that are missing. A city's existing files change all together or not at all.

**Aggregation on the server in live mode, in the script for the snapshot.** In the browser, the API does the counting and only sends totals. It cannot calculate a 90th percentile, so live mode leaves out "9 in 10 closed within". It also leaves out "closed within 7 days" and comparisons, which would double the slow questions. The snapshot script downloads every request of the period instead, so its medians and 90th percentiles use all requests and not a sample.

**Sampling for the map.** Hundreds of thousands of points would be slow and unreadable. With narrow filters the snapshot's sample can be small. Live mode samples again for each choice of filters, so it shows more points.

**One page per city.** The build makes a separate page for each city out of `index.html`. Every page has its own title and address, can be shared, and the links between them work like any other link. The first city is the home page.

**Links are checked.** The page only accepts values from a link that exist in its data, and says so when one does not, for example because a month is older than the history. It never repeats unknown text from a link. Choosing a filter replaces the address instead of adding to the history, so the back button leaves the page. Live data is not part of a link, because it is slow.

**One colour family.** All colours are shades of one brown, set at the top of `src/styles.css`, each with a value for the light and one for the dark theme. Text has a contrast of at least 4.5 to 1, and lines and bars at least 3 to 1. In charts, the earlier period is also dashed and the selected bar also has a bold name.

**A dark map without a second map service.** OpenStreetMap's pictures exist in light only. In the dark theme, a filter in the browser inverts and mutes them, so no other provider or key is needed.

**One file with all figures.** The download has one row per figure, with the dates and filters it belongs to, so it can be sorted and filtered. It has exact values where the page rounds. Names that start like a formula get an apostrophe in front, because spreadsheets would run them.

**Link pictures have no figures.** They would be outdated after a week. Links with filters show the same picture as the city's page, because a static site cannot draw one for each link.

**Explanations use the browser's own popovers.** They open, close with Escape and return the focus without any code here. Browsers that cannot place them next to their button show them in the middle of the screen.

**No framework.** Each page is one screen with four selects and a switch. TypeScript modules, Chart.js and Leaflet are enough.

**No API key.** None was needed when this was built in December 2026. If a city starts to require one, its snapshot still works, but live mode and the weekly refresh stop.

### Adding a city

Any city that publishes 311 data on a Socrata portal should work. So should one with yearly files on ArcGIS, as Minneapolis has:

1. Describe it in `src/config.ts`: the data service, the dataset, its column names, the statuses that mean "closed", the areas and the edges of the map. Add `live` only if its API answers quickly. Then add it to `cities`.
2. Run `npm run snapshot -- <city>`. It downloads two years of data, and stops with a message when something does not match.
3. Run `npm run previews` for its link picture.
4. Run `npm test`, `npm run build` and `npm run test:a11y`. The tests cover every city in the list.

## Project structure

| Path                         | Contents                                                   |
| ---------------------------- | ---------------------------------------------------------- |
| `src/config.ts`              | Everything specific to each city                           |
| `src/aggregate.ts`           | Calculations, shared by the site and the script            |
| `src/period.ts`              | The figures of a period, and how the data files store them |
| `src/api.ts`                 | Queries to the cities' APIs, and live mode                 |
| `src/state.ts`               | Filters, and the figures that belong to them               |
| `src/charts.ts`, `map.ts`    | Charts and map                                             |
| `src/tables.ts`, `format.ts` | Accessible tables, and the wording of numbers and dates    |
| `src/csv.ts`, `theme.ts`     | The download, and the light and dark theme                 |
| `src/main.ts`                | Connects the parts to the page                             |
| `scripts/build-snapshot.mjs` | Builds the cities' files in `public/data`                  |
| `scripts/build-previews.mjs` | Draws the link preview pictures in `public/previews`       |
| `scripts/socrata.ts`         | Downloads from cities on Socrata                           |
| `scripts/arcgis.ts`          | Downloads from cities on ArcGIS                            |
| `tests/`                     | Unit tests (`.test.ts`) and browser tests (`.spec.ts`)     |

## Publishing it on GitHub Pages

1. Create a public repository named `civic-311-dashboard`, with `main` as its default branch.
2. Under **Settings → Pages**, set **Source** to **GitHub Actions**. Do this before uploading, or the first deployment fails.
3. Upload the contents of this folder, including the hidden `.github` folder. Leave out `node_modules` and `dist`. GitHub's website accepts up to 100 files at a time, and `public/data` alone has 165, so use Git or GitHub Desktop, or upload the data of a few cities at a time.

Three workflows then take over:

- **`ci.yml`** checks pull requests and branches: formatting, lint, unit tests, build and accessibility tests.
- **`deploy.yml`** runs the same checks on `main`, and then publishes the site.
- **`refresh-snapshot.yml`** is optional. Every Monday it downloads fresh data, tests it, commits it to `main` and starts a deployment. When a city's service fails, that city keeps its old figures and the others are still published. The run is then marked as failed, so that you notice. Delete the file if you do not want automatic commits. It cannot push if you protect `main` against direct pushes. GitHub pauses scheduled workflows in public repositories after 60 days without activity.

## Licence

The code is available under the [MIT License](LICENSE). The data belongs to its publisher. Map data © [OpenStreetMap contributors](https://www.openstreetmap.org/copyright).
