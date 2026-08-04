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

interface OpenMeteoDailySample {
  discharge: number;
  min: number;
  max: number;
  baseline: number;
}

async function fetchOpenMeteoDischarge(lat: number, lng: number): Promise<OpenMeteoDailySample | null> {
  const url =
    `${OPEN_METEO_FLOOD_URL}?latitude=${lat}&longitude=${lng}` +
    `&daily=river_discharge,river_discharge_min,river_discharge_max` +
    `&past_days=${BASELINE_WINDOW_DAYS}&forecast_days=1`;

  let json: {
    daily?: {
      river_discharge?: (number | null)[];
      river_discharge_min?: (number | null)[];
      river_discharge_max?: (number | null)[];
    };
  };
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(OPEN_METEO_TIMEOUT_MS) });
    if (!res.ok) return null;
    json = await res.json();
  } catch {
    return null;
  }

  const series = json.daily?.river_discharge;
  if (!series || series.length !== BASELINE_WINDOW_DAYS + 1) return null;

  // past_days days come first, then today as the single forecast_days=1
  // entry — confirmed against the live API, not assumed.
  const todayIndex = series.length - 1;
  const discharge = series[todayIndex];
  const min = json.daily?.river_discharge_min?.[todayIndex] ?? discharge;
  const max = json.daily?.river_discharge_max?.[todayIndex] ?? discharge;
  if (discharge == null || min == null || max == null || Number.isNaN(discharge)) return null;

  const baselineWindow = series.slice(0, todayIndex).filter((v): v is number => v != null && !Number.isNaN(v));
  if (baselineWindow.length === 0) return null;
  const baseline = baselineWindow.reduce((sum, v) => sum + v, 0) / baselineWindow.length;

  return { discharge, min, max, baseline };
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
