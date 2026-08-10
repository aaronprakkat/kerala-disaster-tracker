# Kerala Disaster Tracker — Project Audit

**Audited:** 2026-08-04, against the live `main` branch (commit `78068e8`), the live Neon production database, the live GitHub Actions run history, and the live production deployment at `https://kerala-disaster-tracker.vercel.app`.

**Method:** Every claim below was checked directly — by reading the current source file, running a live query against the production database, calling the live GitHub API, or hitting the live production URL — not recalled from prior chat context, README text, or assumption. Where something could not be verified from this environment, that is stated explicitly rather than guessed. Several findings below **contradict** what documentation or prior assumptions said; those are called out, not smoothed over.

---

## 1. Feature inventory

| Feature | What it does | Trigger | Powered by |
|---|---|---|---|
| **Route check** | User types/picks an origin and destination; app geocodes both, fetches a driving route, and returns a plain-language verdict ("No warnings flagged" / "Warning signs on this route" / "Serious hazards flagged") plus distance/duration. An expandable "Why this verdict" section lists flagged incidents, any flood-hazard crossing, and river discharge trend at each river the route crosses. | "Check route" button, after typing/selecting both fields | `src/components/MapPanel.tsx`, `src/components/VerdictCard.tsx`, `src/components/PlaceAutocomplete.tsx` (client) → `POST /api/route-check` (`src/app/api/route-check/route.ts`) → `src/lib/route-verdict.ts`, `src/lib/river-discharge.ts` |
| **Place autocomplete** | Typeahead suggestions for origin/destination fields, biased toward Kerala. | Typing ≥3 characters (300ms debounce) | `src/components/PlaceAutocomplete.tsx` → live call to Photon (`photon.komoot.io`), no backend involved |
| **Incident type/severity filters** | Toggle which incident types show, and a minimum-severity slider (1–5). Map markers fade in/out rather than popping. | Filter chips + severity slider in the panel | `src/components/MapPanel.tsx`, filtering logic in `src/app/page.tsx` |
| **Incident markers + popup** | Pin per incident, colored by severity; a route-flagged incident additionally gets a pulsing ring. Click opens a popup with type, severity, relative report time, description, source attribution + link, and confirmed/unconfirmed status. | Click a pin | `src/components/IncidentPin.tsx`, `GET /api/incidents` (`src/app/api/incidents/route.ts`), `src/lib/incidents.ts` |
| **District alerts layer** | Colors the two mapped districts by their current alert level (green/yellow/orange/red), fill + outline. On by default. | "District alerts" layer toggle | `GET /api/districts`, `ALERT_LEVEL_COLOR_EXPRESSION` in `src/app/page.tsx` |
| **Rivers layer** | Plain river geometry, no trend coloring. Off by default. | "Rivers" layer toggle | `GET /api/rivers` |
| **River discharge trend layer (ambient)** | Colors every *named* river by its own discharge trend (rising/falling/steady) relative to its own 7-day baseline; rivers with "wide" model disagreement render dashed. Rivers currently "rising" or "critical" additionally get an animated opacity pulse (critical pulses ~2× faster). Off by default. | "River discharge trend" layer toggle | `GET /api/river-trends`, `src/lib/river-discharge.ts` (`computeRiverTrend`, `computeRiseState`), animation via `src/lib/map-animation.ts` |
| **Dams layer + popup** | Diamond markers for known dams; click shows name, status, and linked river (highlighted on the map). Off by default. | "Dams" layer toggle, click a marker | `src/components/DamMarker.tsx`, `GET /api/dams` |
| **Flood hazard layer (JRC, 100-yr)** | Colors 100-year flood-hazard polygons by modeled depth class. Off by default. Zones currently crossed by a **critical**-trend river additionally pulse (color + opacity) and become clickable, opening a popup that explains why the zone is "elevated." | "Flood hazard" layer toggle; click an elevated zone | `GET /api/flood-hazard-zones`, `src/lib/flood-hazard.ts`, animation via `src/lib/map-animation.ts` |
| **Point check ("click anywhere")** | Clicking empty map returns a one-sentence summary of that point: district + alert level, whether it's in a flood-hazard zone, nearest incident(s), nearest river. | Click any point on the map that isn't a marker or an active flood zone | `POST /api/point-check` (`src/app/api/point-check/route.ts`), `src/lib/point-check.ts` |
| **River-crossing discharge markers (route check)** | For each named river a checked route crosses, a small marker appears at the crossing point; click shows the discharge trend detail (direction, discharge vs. baseline, ensemble range). | Appears after a route check that crosses a named river; click the marker | `src/app/api/route-check/route.ts` → `getRiverCrossingTrends` in `src/lib/river-discharge.ts` |
| **Emergency contacts** | Collapsible directory of 4 static national/state emergency numbers, each a one-tap `tel:` link. | "Emergency numbers" button, bottom-right | `src/components/EmergencyContacts.tsx`, `src/lib/emergency-contacts.ts` (static data, no API) |
| **Severity / flood-hazard legend** | Static legend explaining marker colors and flood-depth colors. | Always visible in the panel | `src/components/MapPanel.tsx` |

---

## 2. Data sources — honest confidence audit

| Source | Where it actually comes from | Live / periodic / static | UI confidence label (verbatim) | Known gaps |
|---|---|---|---|---|
| **Districts** | Manually authored in `db/seed.ts` — 2 rows, hand-picked. | **Static.** `current_alert_level` is set once at seed time and never updated by anything live. | No disclaimer shown for alert level itself. | Only **Idukki and Kottayam** exist in the table — the rest of Kerala's 14 districts have **zero** data of any kind (no boundary, no incidents, no alert level). This is not a coverage hole in one feature; it bounds the entire app's real geographic scope despite the "Kerala" name. |
| **Incidents** | Manually authored in `db/seed.ts`, 5 rows dated 2026-08-01, framed as "real test incidents." | **Static** — no ingestion pipeline exists; inserted once at seed time. | Popup shows `Source: {News/Official/Volunteer} — view source`, and `"Confirmed"` / `"Unconfirmed — not independently verified"`. | **Every one of the 5 seeded incidents' `source_url` is a literal `https://example.com/news/...` placeholder** (confirmed by reading `db/seed.ts` directly — not a real news link for any of them). The "view source" link the provenance UI (commit `6337a58`) added currently points nowhere real for 100% of live incidents. |
| **Rivers (geometry)** | OpenStreetMap, via Overpass API, one-time pull (`db/fetch-rivers.ts`), bounded to the Idukki+Kottayam bbox. | **Static** — "This is NOT called live by the app" (script's own comment); re-running it is a manual, occasional refresh, not scheduled. | Layer caption: none (plain layer). | 335 rows: **117 named, 218 unnamed**. Unnamed segments never get a discharge trend or route-crossing check (`where name is not null` gates both). 153/335 rivers have no `district_id` (script only assigns one when the river intersects *exactly one* target district). |
| **River discharge trend** | Open-Meteo's GloFAS flood API (`flood-api.open-meteo.com`), a hydrological *model*, not a gauge reading. | **Periodic** — cached in `river_discharge_cache`, refreshed by a daily GitHub Actions cron; route-check also fetches/caches on demand per crossing (cache-or-fetch, never live-calls on every request). | Exact caption (`src/lib/river-discharge.ts`): `"GloFAS model via Open-Meteo — modeled discharge trend, not a measured gauge reading."` Layer toggle caption (`src/lib/layers.ts`): `"GloFAS model via Open-Meteo — modeled discharge trend relative to each river's own recent baseline, not a measured gauge reading."` | See §4 for the cron's actual (unconfirmed) run history — this is a real, current caveat, not a formality. |
| **Dams** | Two hardcoded names (`db/seed-dams.ts`: Idukki Dam, Mullaperiyar Dam), geocoded via Nominatim, status hardcoded `'normal'`. | **Static.** Schema comment: *"status/status_updated_at exist so a real KSEB feed could update them later without a schema change; until then every row stays 'normal'."* | Popup shows: `"Seeded demo data — not a live KSEB feed"` (verbatim, `src/app/page.tsx`). | Only 2 dams exist, period — no live reservoir-level feed of any kind exists or is wired up. |
| **Flood hazard zones** | JRC/Copernicus GloFAS Global Flood Hazard Map, 100-year return period, reclassified depth rasters — one-time GDAL pipeline (`db/import-flood-hazard.ts`): clip → polygonize → trim to real district shapes. | **Static** — "not fetched live" (script's own comment). | Layer caption: `"JRC/Copernicus Global Flood Hazard Map, 100-year return period. Classes represent modeled water depth, not an official risk rating."` Active-zone popup adds: `"Elevated now — a nearby river is currently classified rising or critical."` (see §3 — as of today's fix, only "critical" actually triggers this) plus a full disclaimer, quoted verbatim in §3. | 6,051 polygons, distribution verified live: depth_class 1 (`<1m`) = 2,319; 2 (`1-3m`) = 2,604; 3 (`3-10m`) = 872; 4 (`≥10m`) = 256. Class 4 is deliberately merged into class 3's color/label — "known to include modelling/DEM artifacts" per the source README, not confidently distinguishable. |
| **Route geometry** | OSRM public demo server (`router.project-osrm.org`), no API key. | **On-demand, cached.** Cached in `route_cache` keyed by rounded coordinates (~11m precision) so repeat queries don't re-hit OSRM. | No user-facing disclaimer. | Public demo instance, no SLA (see §6). |
| **Geocoding (route-check)** | Nominatim (OpenStreetMap), rate-limited client-side to 1 req/sec per that service's usage policy. | **On-demand, cached** in `geocode_cache`; client-supplied coordinates (from autocomplete picks) skip Nominatim entirely. | No disclaimer. | Public instance, no SLA. |
| **Place autocomplete suggestions** | Photon (`photon.komoot.io`), a Komoot-hosted OSM search service. | **Live**, every keystroke (debounced), not cached at all. | No disclaimer. | Public demo instance, no SLA, no fallback if it's down (suggestions silently just don't appear). |

---

## 3. Data flow & synthesis logic

### Route-check verdict engine (`src/lib/route-verdict.ts`)

Pulled directly from the current `synthesizeRouteVerdict` function — this is the exact, current logic, not a description of intent:

```ts
export function synthesizeRouteVerdict(input: RouteVerdictInput): RouteVerdict {
  const confirmed = input.flaggedIncidents.filter((i) => i.status === "confirmed");
  const unconfirmed = input.flaggedIncidents.filter((i) => i.status !== "confirmed");
  const confirmedSerious = confirmed.filter((i) => i.severity >= SERIOUS_SEVERITY_THRESHOLD);
  const risingRivers = input.riverTrends.filter((r) => r.trend?.direction === "rising");
  const hasFloodCrossing = (input.floodedCrossing?.depth_classes.length ?? 0) > 0;

  if (confirmedSerious.length > 0) {
    return { tier: "serious", headline: SERIOUS_HEADLINE, detail: buildDetail(...) };
  }
  const hasWarningSignal =
    confirmed.length > 0 || unconfirmed.length > 0 || risingRivers.length > 0 || hasFloodCrossing;
  if (hasWarningSignal) {
    return { tier: "warning", headline: WARNING_HEADLINE, detail: buildDetail(...) };
  }
  return { tier: "none", headline: NONE_HEADLINE, detail: null };
}
```

- `SERIOUS_SEVERITY_THRESHOLD` = `SEVERITY_BANDS[0].min` = **4** (the existing "Severe/Critical" band — not a new number).
- **The confidence cap, verbatim from the code comment directly above the function** (marked "do not weaken"): *"river trends are always a model estimate (never 'confirmed' in the sense this function cares about) and a flood-hazard-zone crossing is a static historical hazard classification, not a live confirmed event — so neither one, no matter how extreme (a 'volatile' river, a deep flood-hazard class), can alone push the verdict past 'warning'. Only incidents with status 'confirmed' and severity at or above the existing Severe/Critical band can unlock 'serious'."*
- Tier headlines are locked strings: `"No warnings flagged"`, `"Warning signs on this route"`, `"Serious hazards flagged"`.

### River discharge trend / uncertainty tiers (`src/lib/river-discharge.ts`)

Current, live thresholds — confirmed by reading the file directly:

| Constant | Value | Meaning |
|---|---|---|
| `BASELINE_WINDOW_DAYS` | 7 | Trailing days averaged for the baseline |
| `RISING_RATIO` | **1.2** | discharge ≥ 1.2× baseline → "rising" |
| `FALLING_RATIO` | 1/1.2 ≈ 0.833 | discharge ≤ this → "falling"; otherwise "steady" |
| `UNCERTAINTY_TIGHT_MAX` | 1.3 | ensemble max/min spread < 1.3 → "tight" |
| `UNCERTAINTY_MODERATE_MAX` | 3 | spread ≤ 3 → "moderate"; above → "wide" |
| `CRITICAL_RATIO` | **2.0** | on top of `RISING_RATIO`, for the ambient 3-state `riseState` model only |

`computeRiseState` (the model driving ambient map animation):
```ts
export function computeRiseState(trend: RiverTrend): RiseState {
  if (trend.uncertaintyTier === "wide") return "normal";
  if (trend.direction !== "rising") return "normal";
  return trend.ratio >= CRITICAL_RATIO ? "critical" : "rising";
}
```
A "wide"-confidence reading is always forced to "normal" regardless of ratio — motion is treated as a stronger claim than a static tint.

**Changed since first built, today (2026-08-04):** the flood-hazard-zone `active` flag (`src/app/api/flood-hazard-zones/route.ts`) originally fired on `riseState !== "normal"` (rising *or* critical). It was narrowed today to fire **only** on `riseState === "critical"`, with this reasoning recorded at the change site: *"RISING_RATIO (1.2x baseline) is ordinary daily variation with no evidence behind it that it means anything for a static 100-year hazard model specifically... CRITICAL_RATIO (2.0x), by contrast, is empirically grounded."* Verified live: this dropped the count of active flood-hazard zones from 963 to **0** at the moment of this audit (the 4 rivers currently classified "critical" — Muvattupuzhayar, Suruliar, Manimalayar, Vairavanar — happen not to spatially intersect any mapped hazard polygon today; this will fluctuate day to day).

### Point-check synthesis (`src/lib/point-check.ts`)

`synthesizePointCheckSummary` builds one sentence per fact (district+alert, flood-hazard depth, nearest incident, nearest river), joined with periods, falling back to `"No hazards detected near this location."` when every check is negative. No tiering/verdict logic here — this is pure fact-listing, unlike route-check's verdict engine.

### Other synthesis points
- `computeTrendIntensity` (`river-discharge.ts`) — a 0–1 opacity-intensity scale anchored to the same `RISING_RATIO` threshold, used to fade the ambient river layer in proportionally rather than inventing new precision.
- `depthClassLabel` / `animatedFloodSeverity` (`src/lib/flood-hazard.ts`) — merge the 4 raw depth classes into 2–3 user-facing bands, deliberately dropping class 1 out of the animated-severity set (returns `null`, not merged).

---

## 4. Technical architecture

### Stack (verified via `package.json` and live build output)
- **Framework:** Next.js `16.2.12` (App Router, Turbopack build) — confirmed via `npm run build` output.
- **UI:** React `19.2.4`, Tailwind CSS v4 (via `@tailwindcss/postcss`), Geist Sans/Mono self-hosted via the `geist` npm package.
- **Map:** MapLibre GL JS `5.24.0`, via the `react-map-gl` `8.1.2` wrapper.
- **DB driver:** raw `pg` `8.22.0` — **no ORM**, all SQL hand-written.
- **Scripts:** `tsx` for one-off ingestion/seed scripts.
- **No test framework** of any kind is installed or present — confirmed by a repo-wide glob for `*.test.*`/`*.spec.*`: every match is inside `node_modules`, zero project test files exist.

### Hosting
- **Vercel**, org `newwoods`, project `kerala-disaster-tracker` (`.vercel/project.json`). All `/api/*` routes build as dynamic (`ƒ`) serverless functions; `/` is static-prerendered — confirmed from the live `next build` output.
- **⚠️ Contradicts `DEPLOY.md`, verified live this session:** `DEPLOY.md` states *"From this point on, Vercel auto-deploys: Every push to `main` → production deployment."* This was directly falsified today: commit `78068e8` was pushed to `main`, and `vercel ls` showed **no new deployment** appeared after several minutes (the latest was still 6h old). A production deploy only happened after manually running `vercel --prod`. Either the GitHub↔Vercel integration was never actually completed, or it is currently broken — this needs a person to check the Vercel project's Git integration settings; it cannot be fixed from this environment.

### Database — Neon Postgres, current live state

- **Postgres 18.4** + **PostGIS 3.6** (`select version(), PostGIS_Version()`, run live).
- Pooled connection host: `ep-bold-breeze-ayrbp96u-pooler.c-5.us-east-2.aws.neon.tech` (confirmed from the active `DATABASE_URL`; value not printed).
- A single shared `pg.Pool` (`src/lib/db.ts`) is reused across warm serverless invocations and across Next dev hot-reloads (`globalThis.__pgPool`) — built specifically because a fresh `Client().connect()` per request measured 1.8–6.8s of handshake overhead.

**Full schema, with live row counts (queried directly against production, 2026-08-04):**

| Table | Rows | Notes |
|---|---|---|
| `districts` | **2** | Idukki, Kottayam only — see §2 |
| `incidents` | **5** | All seeded; 3 confirmed landslides, 2 unconfirmed floods |
| `rivers` | **335** | 117 named / 218 unnamed; 182 with `district_id` / 153 without |
| `dams` | **2** | Idukki Dam, Mullaperiyar Dam |
| `flood_hazard_zones` | **6,051** | depth_class 1/2/3/4 = 2,319 / 2,604 / 872 / 256 |
| `river_discharge_cache` | **117** | 1 distinct `query_date` represented; all 117 rows fresh (< 2 days) as of audit time |
| `route_cache` | **18** | Grows from real usage (rounded-coordinate cache) |
| `geocode_cache` | **13** | Grows from real usage |

Other schema notes verified by reading `db/schema.sql` directly:
- `incidents.district_id`, `rivers.district_id`, `dams.district_id` all nullable FKs to `districts`.
- Two Postgres enums drive validation: `alert_level` (green/yellow/orange/red), `incident_type`, `source_type`, `incident_status`.
- `route_cache` has a unique index on coordinates rounded to 4 decimal places (~11m) — the actual cache key.
- Two `updated_at` triggers exist (districts, incidents) via a shared `set_updated_at()` function.

**Migration mechanism:** `db/migrate.ts` does **not** do incremental/versioned migrations. It reads `db/schema.sql` as one plain-text blob and executes it — every statement is `create table if not exists` / `create index if not exists`, so it's idempotent but there is no migration history table and no way to express an actual schema change (a column rename or type change) without hand-editing `schema.sql` and manually reconciling production.

### Cron / scheduled jobs

One workflow exists: `.github/workflows/refresh-river-discharge.yml` — runs `db/refresh-river-discharge.ts` (one batched Open-Meteo call across all named rivers, upserts `river_discharge_cache`), scheduled `17 3 * * *` (03:17 UTC daily) plus manual `workflow_dispatch`.

**Run history — checked directly against the live GitHub Actions API** (`gh` CLI is not available in this environment; used `api.github.com` directly instead):

```json
"total_count": 1,
"workflow_runs": [{
  "event": "workflow_dispatch",
  "conclusion": "success",
  "created_at": "2026-08-04T07:35:48Z"
}]
```

**Exactly one run exists, ever, and it was a manual `workflow_dispatch`, not the schedule.** The workflow was added in the same-day commit `7eff7ea` (07:18:40Z) — today's 03:17 UTC scheduled slot had already passed before the workflow existed, so the very first scheduled firing would be tomorrow (2026-08-05, 03:17 UTC) at the earliest. **The schedule's ability to fire autonomously is unconfirmed as of this audit** — the current data freshness in `river_discharge_cache` is explained entirely by the one manual run, not by the cron proving itself. The workflow file's own comment already documents a related, separate future risk: GitHub auto-disables a schedule after 60 days with no commits to the repo.

### Caching layers
All caching is Postgres tables, no Redis/external cache layer:
- `route_cache` — OSRM route responses, keyed by rounded origin/destination.
- `geocode_cache` — Nominatim results, keyed by normalized place name.
- `river_discharge_cache` — Open-Meteo discharge samples, one row per river per calendar day; both the on-demand route-check path (`getRiverCrossingTrends`, cache-or-fetch) and the ambient map (`getMapRiverTrends`, cache-only, 2-day staleness ceiling) read this same table.
- Client-side: **no** caching at all — every page load re-fetches incidents/districts/rivers/river-trends/dams/flood-hazard-zones from scratch, no SWR/React Query/service worker.

---

## 5. Design system

### Color tokens (verbatim from `src/lib/color-values.ts`, the single source of truth — these also drive the injected `:root` CSS block and every MapLibre paint property)

| Token | Hex | Semantic meaning (from the file's own comments) |
|---|---|---|
| `--surface-page` / `-panel` / `-raised` | `#0f1214` / `#171b1e` / `#1f2529` | Near-monochrome interface surfaces |
| `--border` / `--border-strong` | `#2a2f33` / `#3a4147` | Neutral chrome |
| `--text-primary` / `-secondary` / `-muted` | `#e8ebed` / `#b3b9bd` / `#6b7378` | Text hierarchy |
| `--emphasis-fill` / `--emphasis-text` | `#e8ebed` / `#14181a` | Primary interactive elements — **explicitly not a hazard color**, must never signal danger |
| `--hazard-critical` | `#E24B4A` | Severity 4–5 |
| `--hazard-severe` | `#EF9F27` | Severity 3 |
| `--hazard-watch` | `#EACb37` | Severity 1–2 |
| `--hazard-calm` | `#1D9E75` | Resolved / safe / below-warning |
| `--route-line` | `#2DD4BF` | Checked route + flagged incidents |
| `--water` | `#4A7FBF` | Rivers, dams — "informational map features with no hazard meaning of their own" |
| `--trend-info` | `#9B8CF0` | Model-derived metadata (GloFAS discharge trend) — deliberately not a hazard hue |
| `--trend-info-critical` | `#7B4FE0` | Same violet family, more saturated — ambient map's "critical" river-rise state |
| `--verdict` | `#E0619C` | The app's own synthesized route-check judgment — deliberately its own hue, distinct from both the hazard ramp and trend-info |

### Layer registry (verbatim from `src/lib/layers.ts`)

| Layer | Default visible | Caption shown to user |
|---|---|---|
| `districtAlerts` | **on** | — |
| `rivers` | off | — ("new and unverified — the user opts in rather than having it appear unannounced") |
| `riverDischargeTrend` | off | `"GloFAS model via Open-Meteo — modeled discharge trend relative to each river's own recent baseline, not a measured gauge reading."` |
| `dams` | off | — |
| `floodHazard` | off | `"JRC/Copernicus Global Flood Hazard Map, 100-year return period. Classes represent modeled water depth, not an official risk rating."` |

`LAYER_REGISTRY` is a single `as const satisfies` object — adding a layer requires one entry here plus wiring its visibility into the actual MapLibre paint/layout properties; nothing else needs to change shape.

### Other conventions
- Verdict tiers use **opacity, not hue**, to carry severity (`TIER_ACCENT_OPACITY`: none=0, warning=0.65, serious=1) — same pattern reused for the discharge-trend map layer.
- Two font weights only (400/500) — nothing in the system uses 600/700 (`globals.css` comment).
- `prefers-reduced-motion: reduce` disables the severity-pulse marker animation.

---

## 6. Known risks & limitations

**Everything in this section was directly re-verified today, not carried over from prior notes.**

1. **Vercel auto-deploy does not currently work as `DEPLOY.md` documents.** Directly falsified live this session (see §4) — pushing to `main` did not trigger a deployment; a manual `vercel --prod` was required. Needs human investigation in the Vercel dashboard's Git integration settings.

2. **`/api/flood-hazard-zones` has severe, inconsistent latency in production.** Measured live, 3 clean isolated requests for the identical 2.2MB payload: **4.5s, 42.3s, 41.1s**. A user toggling the "Flood hazard" layer can wait 40+ seconds. This was investigated earlier in the project's history and attributed to Neon network/transfer time rather than query cost (`EXPLAIN ANALYZE` showed ~35ms server-side); today's live measurement confirms the symptom is still present and is not a one-off.

3. **Every seeded incident's `source_url` is a fake `example.com` placeholder.** The provenance UI's "view source" link (added specifically to surface incident credibility) currently resolves to nothing real for 100% of live incident data. This directly undercuts the honesty goal that feature was built for.

4. **The river-discharge cron's schedule has never fired on its own.** Only one run exists (see §4), and it was a manual `workflow_dispatch`. Whether the `17 3 * * *` schedule actually fires autonomously in this repo is **unconfirmed** as of this audit — worth checking again after 2026-08-05 03:17 UTC.

5. **Credential rotation status cannot be verified from this environment.** The current `DATABASE_URL` is valid (all live queries in this audit succeeded), correctly excluded from git (`.gitignore` has `.env*` with `.env.example` exempted; confirmed via `git log --all -- .env .env.local` returning nothing — no `.env` file has ever been committed to this repository's history). Whether the password was rotated at some point, and when, cannot be confirmed here — there's no "before" value to compare and no access to Neon's or GitHub's own audit logs from this environment.

6. **Debug fields ship in every production `/api/route-check` response.** Verified live: the response includes `debug_all_incident_distances` (every incident's distance from the route, regardless of relevance) and `debug_timings` (server-side timing breakdown per query). The code's own comment calls this *"Temporary instrumentation"* — not sensitive (incidents are public via `/api/incidents` anyway), but it's shipped, unremoved debug payload on every request.

7. **`resolveBoth`'s Nominatim call in route-check has no explicit error handling.** Reading `src/app/api/route-check/route.ts` directly: the `try { ... } finally { client.release(); }` block around geocoding has no `catch`. If Nominatim throws (rate-limited, down, or a genuinely unresolvable place name), the error propagates unhandled into a generic Next.js 500, not the same clean `{ error, message }` shape used for OSRM's own explicit timeout/no-route handling a few lines below. The frontend's outer catch still produces a generic "failed after retrying" message, but the user gets no indication *why*.

8. **No automated test suite exists.** Confirmed via a project-wide glob — zero `*.test.*`/`*.spec.*` files outside `node_modules`. All verification (including the fixes shipped today) was done via ad hoc scripts written and run once per session, not a persisted, repeatable suite.

9. **Third-party dependencies with no SLA** (all confirmed live in the code, none behind an API key):
   - **OSRM** (`router.project-osrm.org`) — public demo server, 3s client-side timeout (`OSRM_TIMEOUT_MS`), no published rate limit or uptime guarantee.
   - **Nominatim** (`nominatim.openstreetmap.org`) — self-enforced 1 req/sec per their usage policy; a shared public instance, can block abusive User-Agents.
   - **Photon** (`photon.komoot.io`) — no client-enforced rate limit at all; every keystroke past 3 characters fires a request (debounced 300ms).
   - **Open-Meteo flood API** (`flood-api.open-meteo.com`) — free tier, no key; 5s single-point / 10s batched timeout.
   - **Overpass API** (`overpass-api.de`) — used only by the one-time `db/fetch-rivers.ts` script, not at runtime; the script itself notes the public instance is "frequently overloaded."

10. **Geographic scope is 2 of Kerala's 14 districts.** Not a bug, but a limitation worth stating plainly given the app's name: only Idukki and Kottayam have *any* data (districts, incidents, dams, rivers, flood-hazard zones). Nothing else exists in the database, seeded or otherwise.

---

## 7. Roadmap / open items

- **No GitHub issues exist** — checked live via the GitHub API (`issues?state=all` returns an empty array).
- **No `TODO`/`FIXME`/`HACK` comments exist in the source** — checked via a repo-wide grep of `src/` and `db/`.
- **Two dead/unused data paths, confirmed by tracing them end to end:**
  - `districts.control_room_phone` is defined in the schema and populated by `db/seed.ts`, but `GET /api/districts` doesn't select it — it never reaches the frontend at all.
  - `dams.status_updated_at` is selected by `GET /api/dams` and typed in the frontend's `Dam` interface, but is never rendered anywhere in the dam popup.
- **`README.md` is entirely unmodified `create-next-app` boilerplate** — zero project-specific content (confirmed by reading the full file). It doesn't just risk being stale; it was never written for this project at all.
- **`layout.tsx`'s page `<title>`/description are still the literal defaults** (`"Create Next App"` / `"Generated by create next app"`) — the browser tab never reflects the actual app.
- **Unnamed river segments (218 of 335, ~65%) are permanently out of scope by design** (`where name is not null` in both the discharge-cron query and the route-check crossing query) — not a bug, but real, structural non-coverage if any of those unnamed segments matter for a given route.
- **District/river/hazard-data pipeline is parameterized but only ever run for 2 districts.** `db/fetch-rivers.ts` and `db/import-flood-hazard.ts` both take a `TARGET_DISTRICTS` list — extending coverage to more of Kerala is "re-run the same scripts with a longer list, then re-seed districts first," not a rebuild, but it hasn't been done.
- **Dam status is schema-ready for a live feed that doesn't exist.** The `status`/`status_updated_at` columns exist specifically so "a real KSEB feed could update them later without a schema change" (schema comment) — no such feed is wired up; both dams are permanently `'normal'`.
- **The critical-only flood-zone-activation threshold shipped today should be watched, not assumed final.** It currently yields 0 active zones (see §3) — worth checking again on a day with more spatial overlap between critical rivers and mapped hazard polygons, to confirm the feature visibly activates under real conditions rather than only in the synthetic test used to verify it today.
