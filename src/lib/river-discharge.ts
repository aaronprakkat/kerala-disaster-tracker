import type { PoolClient } from "pg";

const OPEN_METEO_FLOOD_URL = "https://flood-api.open-meteo.com/v1/flood";
const OPEN_METEO_TIMEOUT_MS = 5000;

// Trailing window used for the baseline, and the ratio thresholds for
// calling a river "rising"/"falling" against that baseline. Chosen from the
// real Aug 2026 event data during scoping: a 1.2x threshold flagged Periyar
// as rising on Jul 31 — a day before its Aug 2 peak — while staying quiet
// through the Jul 25-29 dry trough (day-over-day ratios there stayed under
// 1.05). The falling threshold is the reciprocal for symmetry; slow
// recessions may never cross it since a trailing mean chases a monotonic
// decline, which is expected and fine — "steady" is a legitimate read on a
// gradual recession tail.
const BASELINE_WINDOW_DAYS = 7;
const RISING_RATIO = 1.2;
const FALLING_RATIO = 1 / RISING_RATIO;

// Ensemble-spread (max/min) gates, locked from the forecast-skill scoping
// pass: <1.3 tight agreement, 1.3-3 growing disagreement (a leading signal,
// not noise to hide), >3 wide disagreement seen at the real event's peak on
// all three test rivers (Periyar 3.31, Meenachil 7.17, Manimala 5.00).
const UNCERTAINTY_TIGHT_MAX = 1.3;
const UNCERTAINTY_MODERATE_MAX = 3;

// Second, higher threshold on top of RISING_RATIO for the ambient map's
// ("normal"|"rising"|"critical") 3-state model — grounded the same way as
// every other threshold here: pulled the live ratio distribution across all
// 117 rivers during the Aug 2026 event (107 rising, ratios up to 2.53,
// median 1.59) and set the cut where the distribution actually thins out —
// 2.0x baseline was the top ~5 of 107 rising rivers that day, all at
// moderate/tight confidence (none wide), not the median case.
const CRITICAL_RATIO = 2.0;

export const RIVER_TREND_SOURCE_ATTRIBUTION =
  "GloFAS model via Open-Meteo — modeled discharge trend, not a measured gauge reading.";

export type TrendDirection = "rising" | "falling" | "steady";
export type UncertaintyTier = "tight" | "moderate" | "wide";

export interface RiverTrend {
  direction: TrendDirection;
  ratio: number;
  uncertaintyTier: UncertaintyTier;
  spreadRatio: number | null;
  label: string;
}

export interface RiverCrossing {
  river_id: string;
  river_name: string;
  lat: number;
  lng: number;
}

export interface RiverCrossingTrend extends RiverCrossing {
  discharge: number | null;
  discharge_min: number | null;
  discharge_max: number | null;
  baseline: number | null;
  trend: RiverTrend | null;
}

const DIRECTION_LABEL: Record<TrendDirection, string> = {
  rising: "Rising",
  falling: "Falling",
  steady: "Steady",
};

function classifyDirection(ratio: number): TrendDirection {
  if (ratio >= RISING_RATIO) return "rising";
  if (ratio <= FALLING_RATIO) return "falling";
  return "steady";
}

function classifyUncertainty(min: number, max: number): UncertaintyTier {
  // A degenerate (non-positive) minimum makes the ratio undefined — treat
  // that as the least-trustworthy tier rather than divide by zero.
  if (min <= 0) return "wide";
  const spreadRatio = max / min;
  if (spreadRatio < UNCERTAINTY_TIGHT_MAX) return "tight";
  if (spreadRatio <= UNCERTAINTY_MODERATE_MAX) return "moderate";
  return "wide";
}

export function computeRiverTrend(sample: {
  discharge: number;
  discharge_min: number;
  discharge_max: number;
  baseline: number;
}): RiverTrend {
  const ratio = sample.baseline > 0 ? sample.discharge / sample.baseline : 1;
  const direction = classifyDirection(ratio);
  const uncertaintyTier = classifyUncertainty(sample.discharge_min, sample.discharge_max);
  const spreadRatio = sample.discharge_min > 0 ? sample.discharge_max / sample.discharge_min : null;

  // At the "wide" tier the direction itself isn't trustworthy — the label
  // says so instead of asserting Rising/Falling either way. At "moderate"
  // the widening spread is a leading signal, surfaced by softening the
  // label rather than hiding it.
  let label: string;
  if (uncertaintyTier === "wide") {
    label = "Volatile — model disagreement high, treat as unconfirmed";
  } else if (uncertaintyTier === "moderate") {
    label = `${DIRECTION_LABEL[direction]} (model uncertainty increasing)`;
  } else {
    label = DIRECTION_LABEL[direction];
  }

  return { direction, ratio, uncertaintyTier, spreadRatio, label };
}

export type RiseState = "normal" | "rising" | "critical";

/**
 * The 3-state model the ambient map layer animates on. Deliberately does
 * NOT fold in uncertaintyTier as a fourth "extra critical" case — confidence
 * stays its own axis (rendered as solid-vs-dashed, unchanged). A "wide"
 * reading always comes back "normal" here regardless of ratio: motion is a
 * stronger claim than a static tint, and animating an unreliable number
 * would visually overstate exactly the reading we've already said not to
 * trust. Only a river we're both confident in AND see genuinely elevated
 * gets flagged for motion.
 */
export function computeRiseState(trend: RiverTrend): RiseState {
  if (trend.uncertaintyTier === "wide") return "normal";
  if (trend.direction !== "rising") return "normal";
  return trend.ratio >= CRITICAL_RATIO ? "critical" : "rising";
}

/**
 * 0-1 paint intensity for the ambient map layer, anchored to the same
 * RISING_RATIO threshold that already classifies direction — not a new
 * boundary. 0 exactly at baseline, ramps to 1 right at the threshold that
 * already flips a river's label at a crossing, flat beyond it (no invented
 * precision past what the locked classification actually validated).
 */
export function computeTrendIntensity(ratio: number): number {
  if (ratio <= 0) return 1;
  const distance = Math.abs(Math.log(ratio));
  const anchor = Math.abs(Math.log(RISING_RATIO));
  return Math.min(distance / anchor, 1);
}

interface OpenMeteoDailySample {
  discharge: number;
  min: number;
  max: number;
  baseline: number;
}

interface OpenMeteoDaily {
  river_discharge?: (number | null)[];
  river_discharge_min?: (number | null)[];
  river_discharge_max?: (number | null)[];
}

const OPEN_METEO_DAILY_PARAMS =
  `daily=river_discharge,river_discharge_min,river_discharge_max` +
  `&past_days=${BASELINE_WINDOW_DAYS}&forecast_days=1`;

/**
 * Shared by both the single-point (on-demand, crossing) and batched
 * (scheduled, ambient-layer) fetches — same `past_days`/`forecast_days`
 * request shape either way, so this parses identically regardless of which
 * one produced it.
 */
function parseDailySample(daily: OpenMeteoDaily | undefined): OpenMeteoDailySample | null {
  const series = daily?.river_discharge;
  if (!series || series.length !== BASELINE_WINDOW_DAYS + 1) return null;

  // past_days days come first, then today as the single forecast_days=1
  // entry — confirmed against the live API, not assumed.
  const todayIndex = series.length - 1;
  const discharge = series[todayIndex];
  const min = daily?.river_discharge_min?.[todayIndex] ?? discharge;
  const max = daily?.river_discharge_max?.[todayIndex] ?? discharge;
  if (discharge == null || min == null || max == null || Number.isNaN(discharge)) return null;

  const baselineWindow = series.slice(0, todayIndex).filter((v): v is number => v != null && !Number.isNaN(v));
  if (baselineWindow.length === 0) return null;
  const baseline = baselineWindow.reduce((sum, v) => sum + v, 0) / baselineWindow.length;

  return { discharge, min, max, baseline };
}

async function fetchOpenMeteoDischarge(lat: number, lng: number): Promise<OpenMeteoDailySample | null> {
  const url = `${OPEN_METEO_FLOOD_URL}?latitude=${lat}&longitude=${lng}&${OPEN_METEO_DAILY_PARAMS}`;

  let json: { daily?: OpenMeteoDaily };
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(OPEN_METEO_TIMEOUT_MS) });
    if (!res.ok) return null;
    json = await res.json();
  } catch {
    return null;
  }

  return parseDailySample(json.daily);
}

/**
 * One Open-Meteo call for every point at once — verified against all 117
 * named rivers during scoping: 1 request, ~1.5s, zero nulls. Intended for
 * the scheduled cron refresh, not per-request use; the crossing feature
 * keeps using the single-point fetch above since a route only ever crosses
 * a handful of rivers on demand.
 */
async function fetchOpenMeteoDischargeBatch(
  points: { lat: number; lng: number }[]
): Promise<(OpenMeteoDailySample | null)[]> {
  if (points.length === 0) return [];

  const lats = points.map((p) => p.lat).join(",");
  const lngs = points.map((p) => p.lng).join(",");
  const url = `${OPEN_METEO_FLOOD_URL}?latitude=${lats}&longitude=${lngs}&${OPEN_METEO_DAILY_PARAMS}`;

  let json: { daily?: OpenMeteoDaily }[];
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(OPEN_METEO_TIMEOUT_MS * 2) });
    if (!res.ok) return points.map(() => null);
    json = await res.json();
  } catch {
    return points.map(() => null);
  }

  if (!Array.isArray(json) || json.length !== points.length) return points.map(() => null);
  return json.map((entry) => parseDailySample(entry.daily));
}

/**
 * Cache-or-fetch per river per calendar day (UTC), so a route-check never
 * hits Open-Meteo directly — same one-fetch-per-key pattern as
 * route_cache/geocode_cache. Crossings whose fetch fails or returns no
 * model cell come back with trend: null; callers must render that
 * explicitly ("no model data"), never as an all-clear.
 */
export async function getRiverCrossingTrends(
  client: PoolClient,
  crossings: RiverCrossing[]
): Promise<RiverCrossingTrend[]> {
  const today = new Date().toISOString().slice(0, 10);

  return Promise.all(
    crossings.map(async (crossing): Promise<RiverCrossingTrend> => {
      const cached = await client.query(
        `select discharge, discharge_min, discharge_max, baseline_discharge
         from river_discharge_cache
         where river_id = $1 and query_date = $2`,
        [crossing.river_id, today]
      );

      let sample: OpenMeteoDailySample | null;
      if (cached.rows.length > 0) {
        const row = cached.rows[0];
        sample = {
          discharge: row.discharge,
          min: row.discharge_min,
          max: row.discharge_max,
          baseline: row.baseline_discharge,
        };
      } else {
        sample = await fetchOpenMeteoDischarge(crossing.lat, crossing.lng);
        if (sample) {
          await client.query(
            `insert into river_discharge_cache
               (river_id, query_date, query_lat, query_lng, discharge, discharge_min, discharge_max, baseline_discharge)
             values ($1, $2, $3, $4, $5, $6, $7, $8)
             on conflict (river_id, query_date) do nothing`,
            [
              crossing.river_id,
              today,
              crossing.lat,
              crossing.lng,
              sample.discharge,
              sample.min,
              sample.max,
              sample.baseline,
            ]
          );
        }
      }

      return {
        ...crossing,
        discharge: sample?.discharge ?? null,
        discharge_min: sample?.min ?? null,
        discharge_max: sample?.max ?? null,
        baseline: sample?.baseline ?? null,
        trend: sample
          ? computeRiverTrend({
              discharge: sample.discharge,
              discharge_min: sample.min,
              discharge_max: sample.max,
              baseline: sample.baseline,
            })
          : null,
      };
    })
  );
}

export interface RefreshableRiver {
  id: string;
  name: string | null;
  lat: number;
  lng: number;
}

/**
 * Scheduled refresh (see db/refresh-river-discharge.ts and the GitHub
 * Actions workflow that runs it) — one batched Open-Meteo call for every
 * named river, then upserted into the same river_discharge_cache table the
 * crossing feature reads. Unlike the crossing feature's cache-or-fetch
 * (`on conflict do nothing`, since a same-day cache hit is already
 * correct), this always overwrites on conflict and bumps fetched_at to
 * now() — the point of this run IS to refresh, and the ambient layer's
 * 2-day staleness ceiling (getMapRiverTrends) depends on fetched_at
 * actually reflecting the last confirmed reading, not the first one.
 */
export async function refreshAllRiverDischarge(
  client: { query: PoolClient["query"] },
  rivers: RefreshableRiver[]
): Promise<{ updated: number; noData: number }> {
  const today = new Date().toISOString().slice(0, 10);
  const samples = await fetchOpenMeteoDischargeBatch(rivers.map((r) => ({ lat: r.lat, lng: r.lng })));

  let updated = 0;
  let noData = 0;

  for (let i = 0; i < rivers.length; i++) {
    const river = rivers[i];
    const sample = samples[i];
    if (!sample) {
      noData++;
      continue;
    }

    await client.query(
      `insert into river_discharge_cache
         (river_id, query_date, query_lat, query_lng, discharge, discharge_min, discharge_max, baseline_discharge, fetched_at)
       values ($1, $2, $3, $4, $5, $6, $7, $8, now())
       on conflict (river_id, query_date) do update set
         query_lat = excluded.query_lat,
         query_lng = excluded.query_lng,
         discharge = excluded.discharge,
         discharge_min = excluded.discharge_min,
         discharge_max = excluded.discharge_max,
         baseline_discharge = excluded.baseline_discharge,
         fetched_at = now()`,
      [river.id, today, river.lat, river.lng, sample.discharge, sample.min, sample.max, sample.baseline]
    );
    updated++;
  }

  return { updated, noData };
}

// A single failed cron run shouldn't blank the whole ambient layer, but a
// cron that's been silently dead for a week shouldn't keep showing
// week-old readings as if they were current either — see the 60-day
// GitHub Actions auto-disable note in the workflow file for the failure
// mode this is actually guarding against.
const MAX_TREND_AGE_DAYS = 2;

export interface MapRiverTrend {
  river_id: string;
  trend: RiverTrend;
  intensity: number;
  fetched_at: string;
}

/**
 * Cache-only read for the ambient map layer — never calls Open-Meteo.
 * Returns the most recent reading per named river, but only if it's within
 * MAX_TREND_AGE_DAYS; older or missing rows are simply absent from the
 * result, and callers must treat absence as "no model data" (the same
 * plain --water treatment already used today), never as calm/safe.
 */
export async function getMapRiverTrends(client: PoolClient): Promise<MapRiverTrend[]> {
  const { rows } = await client.query(
    `select distinct on (dc.river_id)
       dc.river_id,
       dc.discharge,
       dc.discharge_min,
       dc.discharge_max,
       dc.baseline_discharge,
       dc.fetched_at
     from river_discharge_cache dc
     join rivers r on r.id = dc.river_id
     where r.name is not null
       and dc.fetched_at >= now() - ($1 * interval '1 day')
     order by dc.river_id, dc.query_date desc, dc.fetched_at desc`,
    [MAX_TREND_AGE_DAYS]
  );

  return rows.map((row): MapRiverTrend => {
    const sample = {
      discharge: row.discharge,
      discharge_min: row.discharge_min,
      discharge_max: row.discharge_max,
      baseline: row.baseline_discharge,
    };
    return {
      river_id: row.river_id,
      trend: computeRiverTrend(sample),
      intensity: computeTrendIntensity(sample.baseline > 0 ? sample.discharge / sample.baseline : 1),
      fetched_at: row.fetched_at,
    };
  });
}
