# Trader Samz’ Fish Finder

A zero-dependency Node.js dashboard for the eight San Diego County lakes I actually fish —
**Murray, Jennings, Cuyamaca, Dixon, Wohlford, Loveland, Santee and Sweetwater** — with:

- **Lake profiles** built only from published figures (surface acres, max depth, capacity, elevation,
  hours, fees, licence rules, boat rules) with a source link for every lake.
- **Depth charts** derived from the published maximum depth, plus a per-lake depth character blurb, a
  derived mean depth (capacity ÷ surface acres) and links to the official lake maps where the operator
  publishes one.
- **Catch research** that joins a species reference with the operator's stocking calendar and a small,
  fully sourced catch log — and says whether each species is **confirmed at that lake**, only
  **angler-reported**, or **not recorded there**.
- **A lake-aware bite forecast**: moon phase/illumination, moonrise/moonset, overhead/underfoot periods,
  hourly bite curve, 0–100 day ratings and the next 7 days. The solunar score is adjusted per lake for
  water temperature against that lake's own species mix, nearby stocking dates, and whether the gate is
  even open that weekday.

No build step, no framework, no runtime dependencies. `node:http` + vanilla JS + `node:test`.

## Quick start

```bash
node --version   # 20 or newer
npm start        # http://127.0.0.1:3000
npm run dev      # same, with --watch
npm test         # no network required
```

`PORT` and `HOST` are respected:

```bash
PORT=8080 HOST=0.0.0.0 npm start
```

Port 3000 is the default, so on a machine that already has something there you get
`Port 3000 is already in use` and a suggestion — pick a free one:

```bash
PORT=3001 npm start
```

### GitHub Pages

The dashboard is published at <https://0xsamantha.github.io/tradersamz-fish-finder/>.
Pages is static-only, so `.github/workflows/pages.yml` runs `node scripts/export-static.js`
on every push and once a day. The script starts the real server on a loopback port,
crawls the endpoints the UI uses (`/api/health`, `/api/lakes`, `/api/today`,
`/api/forecast`, `/api/forecast/v2` and `/api/research`), and writes the JSON beside a copy of `web/`
in `_site/`. The page asks
`/api/*` first and falls back to those pre-rendered files, so the same `web/app.js` works
against the Node server locally and on Pages.

Build the bundle yourself with `npm run build:site` and serve `_site/` with any static
file server. The forecast covers the next 14 days from the build date; set
`PAGES_FORECAST_DAYS` to change the window.

### Editing the UI with Live Server

`web/` is plain HTML/CSS/JS, so VS Code Live Server can serve it on 5501 with live
reload. It cannot answer `/api/*` by itself, so `.vscode/settings.json` proxies
`/api` to `http://127.0.0.1:3001/api` and sets the server root to `web/`. Start the
Node server on 3001 first:

```bash
PORT=3001 npm run dev
```

If the API is not reachable the dashboard no longer sits on a loading shimmer — it
says the data layer is not running and offers a Retry.

## Command line

```bash
npm run solunar -- --lake murray --days 7
npm run solunar -- --lake cuyamaca --date 2026-12-24
npm run solunar -- --lat 32.78 --lng -117.04 --days 3 --json

npm run research -- --lake jennings --species blue-catfish --month 1
npm run research -- --lake santee --species rainbow-trout --month 12 --json
```

`--help` on either script lists the lake and species ids.

## API

Everything the dashboard shows is available as JSON.

| Endpoint | What it returns |
| --- | --- |
| `GET /api/health` | App, Node version, uptime, default timezone |
| `GET /api/lakes` | All eight lakes, compact form |
| `GET /api/lakes/:id` | One lake: stats, depth bands, stocking, access, catches, sources |
| `GET /api/today?date=` | Today's rating for all eight, sorted best first |
| `GET /api/forecast?lake=<id>&days=7&date=` | Full forecast with the lake adjustment (also `?lat=&lng=`) |
| `GET /api/research?lake=<id>&species=<id>&month=1-12` | Catch research report |
| `GET /api/stocking?lake=&month=&from=&to=` | Published stocking dates |
| `GET /api/search?q=` | Lake, species and bait search |

Examples:

```bash
curl -s 'http://127.0.0.1:3000/api/forecast?lake=murray&days=3' | jq '.days[] | {date, score: .rating.score}'
curl -s 'http://127.0.0.1:3000/api/research?lake=jennings&species=blue-catfish&month=1' | jq '.catches'
```

Errors are JSON with a readable message: `400` for missing/invalid params, `404` for unknown lakes or
species, `405` for anything other than GET/HEAD, `403` for path traversal attempts.

## How the forecast works

`server/lib/astro.js` is a low-precision solar/lunar implementation (Schlyter's theory for positions,
Meeus for sidereal time). It is forecast-grade, not survey-grade:

- sunrise/sunset good to about **1–2 minutes**
- moon phase/illumination good to about **0.1%**
- verified in tests against published San Diego solstice sun times and the April 2024 eclipse

`server/lib/solunar.js` turns that into a fishing forecast:

| Component | Rule |
| --- | --- |
| **Major periods** | Moon overhead (upper culmination) and moon underfoot (lower culmination), ±60 min |
| **Minor periods** | Moonrise and moonset, ±30 min |
| **Low light** | 90 minutes either side of sunrise and sunset |
| **Day rating (0–100)** | 40 pts lunar-day strength (`|cos elongation|`, 1 at new/full, 0 at quarters) + 35 pts major-period quality + 15 pts minor + 10 pts whether the transit is above the horizon in daylight |
| **Hourly curve** | Gaussian bumps at every period and at the low-light peaks, scaled by lunar-day strength |

Every number in that table is in `TUNING` in `server/lib/solunar.js`, so the model is auditable and
easy to retune. The day rating is **relative** — a 78 means "better than most days", not a promise.

### The lake layer

The solunar score is a property of the sky, and San Diego County is small enough that the sky is the
same over every lake on a given day — which is exactly why all seven lakes used to show the same
number. `server/lib/lakeForecast.js` adds the three things that actually differ between them:

| Component | Rule |
| --- | --- |
| **Water** | Modelled surface temperature for the month, minus ~1 °F per 400 ft above 500 ft |
| **Thermal adjustment** | Each of *that lake's* listed fish gets a 0–1 fit against its published temperature windows; the blend is 65% mean + 35% best, mapped to **−16…+16** points |
| **Stocking adjustment** | **+6** within 3 days of a published plant, **+3** within 7, **0** otherwise. Only lakes with a dated calendar can earn these |
| **Access** | Gate days where the operator publishes them (Sweetwater Fri–Mon, Jennings Fri–Sun). A closed day is flagged on the card and in the hero, not silently scored |

The result is bounded to 5–99 and returned as `rating.score`, with the untouched astronomy score kept
as `rating.base` so the UI can always show the split (`sky 78 · lake +10`). Lakes with no published
depth, stocking or gate data simply earn fewer adjustments — nothing is invented to make them differ.

The same logic explains why the species reference is labelled: `baits`, `notes` and `speciesDepth` come
from a county-wide reference, so `buildReport` adds `species.confirmation` (`verified`, `unverified`,
`unlisted`) and a `lakeSpecific` block. When a species is not recorded at that lake, the advice is
called general in the caveats instead of pretending to be local.

## Additive research and bite planner (feature-flagged)

The Bite planner (`forecast_v2`) is on by default. The admin, import and catch-log features are off
until enabled with `FISH_FINDER_FLAGS` (comma-separated, or `all`):

```bash
FISH_FINDER_FLAGS=forecast_v2,refresh_research,report_import,catch_log npm start
```

| Flag | What it enables |
| --- | --- |
| `forecast_v2` | New **Bite planner** tab and `GET /api/forecast/v2` |
| `refresh_research` | `GET /api/sources`, `POST /api/refresh`, CLI/scheduler, Refresh research button |
| `report_import` | `GET/POST /api/reports`, `POST /api/reports/preview`, Add report form |
| `catch_log` | `GET/POST /api/catch-log`, `GET /api/tuning` |

Admin actions (`POST /api/refresh`, report preview and save) require an `Authorization: Bearer`
token matching `FISH_FINDER_ADMIN_TOKEN`. If the variable is not set, those routes return `403` with
a setup message. Set `FISH_FINDER_SCHEDULE=1` to run the built-in scheduler (conditions hourly, reports
daily) while the server is running.

### Data layer and sources

- `server/data/store.json` is the additive local JSON store (`reports`, `conditions`, `forecasts`,
  `catchLog`, `reviewQueue`, `refreshRuns`, `sourceStatus`, `cache`) with atomic writes. No database
  dependency was added. Existing `lakes.json`, `species.json`, `catches.json` and `stocking.json` are
  unchanged and seed the unified report list.
- `server/data/sources.json` is the source registry (name, URL, method, terms status, refresh interval,
  enabled, last success/error). Reddit and Fishbrain stay disabled; California fish and wildlife and
  operator pages are marked `review_required` until their terms/robots are reviewed.
- Adapters live in `server/lib/adapters/`: Open-Meteo weather (attribution required, free tier is
  non-commercial only), USGS Water Data OGC API (`api.waterdata.usgs.gov`, not the retiring
  `waterservices.usgs.gov`), NOAA CO-OPS tides for coastal stations, and iNaturalist sightings (presence
  only, record license preserved). Unsupported waters are skipped, not guessed. Our eight lakes have no
  configured USGS gauge or tide station yet, so those adapters skip them safely.
- `refresh_research` deduplicates conditions and reports on URL/content hash, caches responses, retries
  rate limits and server errors with backoff, prevents overlapping runs, and keeps old data with a stale
  marker when a source fails.

### Command line and API additions

```bash
npm run refresh-research -- --lake <id|all> --since 14d --dry-run
npm run refresh-research -- --lake santee --since 14d --json
```

| Endpoint | What it returns |
| --- | --- |
| `GET /api/forecast/v2?lake=<id>&species=<id>&date=&days=` | Hourly 0-100 bite scores, factor breakdown, confidence, lure/color/bait/depth/retrieve advice, best-times chart and 12-month season grid, regulations, sourced reports |
| `POST /api/refresh` | Runs `refresh_research` (`lake`, `since`, `dryRun`); admin token required |
| `GET /api/sources` | Source registry, water bodies, last run and per-source last success/error/stale |
| `GET /api/reports?lake=&species=&since=` | Unified catch, stocking and imported reports (source, link, date) |
| `POST /api/reports/preview` | Deterministic field extraction from pasted URL/text (unknown fields stay `null`) |
| `POST /api/reports` | Saves after `confirm: true`; duplicates are rejected; uncertain lake matches go to `reviewQueue` |
| `GET/POST /api/catch-log` | Private-spot catch log (spots redacted by default) and tuning summary |
| `GET /api/tuning` | Catch vs blank-trip comparison for tuning the weights |

### Scoring, lures and chart

- `server/data/scoring.json` holds the transparent starting weights: water temperature 25, time of day
  20, recent local reports 20, pressure/wind/cloud 15, season/spawn 15, moon/solunar 5. Missing factors
  are dropped and the remaining weights are renormalized; estimated water temperature is labelled and
  lowers confidence. Scores are deterministic and returned with an `inputHash` plus `modelVersion`
  (`bite-v1`).
- `server/data/lureRules.json` is the editable rules file keyed by species, season, water temperature,
  clarity and light. Recent local reports boost options with a reason, and local lake rules (for example
  Loveland's live-bait ban) filter prohibited baits.
- The Bite planner renders the species × 24-hour heatmap, a 12-month seasonal toggle, sunrise/sunset
  markers and current hour, tap-for-factor-breakdown, a colorblind-safe sequential scale with numeric
  labels, and the same data as an accessible table. Missing cells stay blank.

## Data provenance rules

These are enforced by tests, not just by good intentions:

1. **No invented numbers.** A `null` in `server/data/lakes.json` means the operator does not publish
   it. Nothing is estimated to fill a gap.
2. **Elevation is the only approximation**, and it is labelled: `elevationFtApprox` is sampled from the
   USGS 3D Elevation Program at the lake centre (accurate to roughly ±30 ft — it reproduces Dixon's
   published 1,070 ft as 1,041 ft and Cuyamaca's 4,613 ft as 4,623 ft). Where the operator publishes
   an elevation, that value is used instead.
3. **Species are only listed as confirmed when the operator says so.** Angler-reported fish appear in
   a separate `speciesUnverified` list and render with a dashed chip.
4. **Catch records need a source URL**, a plausible weight and a date precision (`day`, `year`,
   `unknown`). The Dixon "Dottie" fish is marked `recordEligible: false` because the source says it was
   foul-hooked.
5. **Depth bands are derived from the published max depth**, not from a bathymetric survey, and the UI
   says so. Where max depth is unpublished the bands are generic and labelled as such.
6. **Surface temperature is modelled** from regional climate and elevation (`surfaceTempEstimate`), and
   every research report carries that as a caveat.

## Project layout

```
package.json            ESM, node >= 20, no dependencies
server/index.js         HTTP server: JSON API + static web/ with SPA fallback
server/lib/tz.js        Intl-based timezone helpers (America/Los_Angeles default)
server/lib/astro.js     Sun/moon positions, rise/set, phases, signs, next phase
server/lib/solunar.js   Periods, day rating, hourly curve, multi-day forecast
server/lib/lakeForecast.js  Per-lake adjustment: water temp, stocking, gate days
server/lib/research.js  Lake/species/catch/stocking joins + depth bands + reports
server/lib/flags.js     Feature flags (off by default)
server/lib/store.js     Atomic JSON store + schema
server/lib/registry.js  Source registry, water bodies, scoring/lure config loaders
server/lib/adapters/    Open-Meteo, USGS, NOAA CO-OPS, iNaturalist fixtures-tested adapters
server/lib/reports.js   Unified report store, normalization, dedupe, manual extraction
server/lib/refresh.js   refresh_research job, cache, retries, overlap guard, scheduler
server/lib/scoring.js   Transparent bite score model (bite-v1)
server/lib/lureEngine.js  Rules-driven lure/color/bait/depth/retrieve engine
server/lib/forecastV2.js  Bite planner response: scores, chart, regulations, reports
server/lib/catchLog.js  Catch log with private spots + tuning comparison
server/lib/regulations.js  Season/size/bait rules + official agency link
server/data/lakes.json      the eight lakes, sourced
server/data/species.json    general species reference (temp windows, baits, depth)
server/data/catches.json    sourced catch records only
server/data/stocking.json   published stocking dates (Santee 2026-27 calendar)
server/data/store.json      additive runtime store (empty by default)
server/data/sources.json    source registry with terms status and refresh intervals
server/data/scoring.json    bite score weights and model version
server/data/lureRules.json  editable species/season/condition lure rules
web/index.html          dashboard shell
web/styles.css          dark "night water" theme, responsive
web/app.js              vanilla SPA: rail, hero, forecast, lake, research tabs
scripts/solunar.js      CLI forecast
scripts/research.js     CLI research report
scripts/refresh-research.js  CLI refresh_research (--lake, --since, --dry-run, --json)
scripts/export-static.js  builds the static Pages bundle in _site/
.github/workflows/pages.yml  builds and deploys _site/ to GitHub Pages
test/                   astro, solunar, lake forecast, research, server, dashboard, scoring, adapters, refresh, API/UI v2 (123 tests)
```

## Tests

```bash
npm test
```

- `test/astro.test.js` — sun times against published values, eclipse new moon, full moon, quarters,
  transit/underfoot spacing, zodiac cycling, next-phase search.
- `test/solunar.test.js` — window structure, period ordering, fish-window bounds, 23-hour DST day,
  lunar-cycle response, tuning totals.
- `test/lakeForecast.test.js` — weekday/gate logic, thermal fit against a lake's own species, stocking
  proximity, base-vs-adjusted score, and the regression guard that eight lakes never render one score.
- `test/research.test.js` — dataset integrity (unique ids, no NaN, sources), published figures,
  contiguous depth bands, species/temperature bucketing, stocking filters, catch provenance,
  per-lake depth character, derived mean depth and the local-vs-generic species confirmation.
- `test/server.test.js` — every endpoint, status codes, SPA fallback, path traversal, method handling.
- `test/dashboard.test.js` — drives the real `web/app.js` against the real server through a small DOM
  shim: 8 rail buttons with non-identical scores, hero rendering, day selection, all three tabs, lake
  switching.
- `test/scoring.test.js`, `test/lureEngine.test.js`, `test/adapters.test.js`, `test/refresh.test.js`,
  `test/catchLog.test.js`, `test/apiV2.test.js`, `test/dashboardV2.test.js` — weights, missing-data
  reweighting, reproducible hashes, fixture-based adapters, dedupe, refresh retries/cache/locking/stale
  behavior, private catch spots, gated routes, and the flagged Bite planner UI.

## Known gaps

- **Wohlford** publishes no surface acreage or depth; **Santee** publishes no per-lake sizes; the
  **Sweetwater** elevation is a USGS lookup (`elevationFtApprox`) rather than an operator figure. These
  are `null` and shown as "not published".
- **Sweetwater** is shoreline-only on a 2.5-mile south-shore stretch, Friday–Monday, and publishes no
  stocking calendar — so it earns no stocking adjustment and the app says so instead of guessing.
- No lake publishes a bathymetric survey. Depth bands come from published max depth and the per-lake
  `depthCharacter` blurb; mean depth is arithmetic (capacity ÷ acres), not a survey.
- The catch log is deliberately small — it only contains weights I could attribute to a source. If you
  want it to grow, add entries to `server/data/catches.json` with a real URL.
- Solunar theory is a fishing tradition. The forecast is a scheduling aid, not a measurement.

## Sources

City of San Diego (Murray) · Helix Water District (Jennings, Cuyamaca) · Lake Cuyamaca Recreation and
Park District · City of Escondido (Dixon, Wohlford) · Sweetwater Authority (Loveland, Sweetwater
Reservoir) · Padre Dam Municipal Water District (Santee Lakes) · California Department of Fish and
Wildlife (stocking) · USGS 3DEP/EPQS (approximate elevations) · Wikipedia (reservoir history and the
Dixon bass records).

Each lake page in the app lists its own links.

