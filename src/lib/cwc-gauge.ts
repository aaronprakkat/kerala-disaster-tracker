import type { PoolClient } from "pg";

export const CWC_GAUGE_SOURCE_ATTRIBUTION =
  "Central Water Commission gauge reading — a measured value against a published government threshold, not a model output.";

// A reading older than this is treated as unavailable rather than used to
// confirm or clear a route — see getGaugeCrossings.
const FRESHNESS_CEILING_MS = 3 * 60 * 60 * 1000;

// cwc_gauge_stations.river_name (the CWC's own naming) doesn't always match
// rivers.name (OSM-sourced, via db/fetch-rivers.ts) byte-for-byte, even
// though both name the same physical river. Confirmed by direct DB lookup:
// Meenachil/Pamba/Periyar match exactly; these don't —
//   Achankovil   -> rivers has "Achenkovil" (OSM spelling variant)
//   Achencoil    -> also "Achenkovil" — a second CWC station (ACHENCOIL,
//                   Kollam) spells the same river differently again
//   Chalakudy    -> rivers has "Chalakkudy River" (double-k + suffix)
//   Kaliyar      -> rivers has "Kaliyar River" (suffix only)
//   Manimala     -> rivers has "Manimala River" (and a separate, NOT-aliased
//                   "Manimalayar" + "Pampa branch to Manimala" — the latter
//                   is a distinct distributary channel, deliberately not
//                   treated as the same crossing)
//   Muvattupuzha -> rivers has "Muvattupuzha River" (and a separate,
//                   NOT-aliased "muvattupuzhayar")
//   Thodupuzha   -> rivers has "Thodupuzha River" (suffix only)
// This is a small, explicit, human-verified correction for these known
// mismatches — not fuzzy matching. Every other river_name (including all
// GloFAS-only rivers with no CWC station) still requires an exact match.
//
// Checked while extending cwc_gauge_stations from 6 to 40 real stations:
// of the 40 stations' 33 distinct river names, only these 7 are spelling/
// suffix variants of a river that DOES exist in rivers.name. The other 25
// (Bharathapuzha, Bhavani, Chandragiri, Gayatri, Iruvazhinjipuzha,
// Ithikkara, Kabini, Kadalundi, Kallada, Kannadipuzha, Karamana, Karuvannur,
// Keecheri, Kothamangalam, Kudhirapuzha, Kuttyadi, Neyyar, Payaswani,
// Pulanthodu, Shiriya, Valapatnam, Vamanapuram, and 3 more) have NO row in
// rivers.name at all — not a naming mismatch aliasing can fix, a genuine
// geometry gap. Stations on those rivers are seeded with real data (for
// direct display) but will never surface via getGaugeCrossings below, since
// there's no rivers-table crossing for a route to match them against.
const RIVER_NAME_ALIASES: Record<string, string> = {
  Achankovil: "Achenkovil",
  Achencoil: "Achenkovil",
  Chalakudy: "Chalakkudy River",
  Kaliyar: "Kaliyar River",
  Manimala: "Manimala River",
  Muvattupuzha: "Muvattupuzha River",
  Thodupuzha: "Thodupuzha River",
};

export interface RiverCrossing {
  river_id: string;
  river_name: string;
  lat: number;
  lng: number;
}

export interface GaugeCrossing extends RiverCrossing {
  station_code: string;
  station_name: string;
  warning_level: number;
  danger_level: number;
  highest_flood_level: number | null;
  /** Most recent known reading, even if stale — null only if none was ever recorded. */
  water_level: number | null;
  /** ISO timestamp of that reading; null only if none was ever recorded. */
  reading_time: string | null;
  /** True only if a reading exists AND is within the 3-hour freshness ceiling. */
  available: boolean;
  /** Always false when !available — a stale or missing reading confirms nothing. */
  dangerCrossed: boolean;
  /** Always false when !available. */
  warningCrossed: boolean;
  /** Straight-line distance (meters) from the route's actual crossing point
   * to this station's own lat/lon. Always present, even for a river with
   * only one candidate station — so a multi-station river's pick is always
   * inspectable in the API response, not silently different in shape from
   * the single-station case. */
  distance_from_crossing_m: number;
}

const EARTH_RADIUS_M = 6371000;

function toRadians(degrees: number): number {
  return (degrees * Math.PI) / 180;
}

/** Haversine straight-line distance in meters — fine for picking the
 * nearest of a handful of gauge stations along a river, not meant for
 * anything requiring true routed/along-river distance. */
export function distanceMeters(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const dLat = toRadians(lat2 - lat1);
  const dLng = toRadians(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRadians(lat1)) * Math.cos(toRadians(lat2)) * Math.sin(dLng / 2) ** 2;
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return EARTH_RADIUS_M * c;
}

export interface StationRow {
  station_code: string;
  river_name: string;
  station_name: string;
  latitude: number;
  longitude: number;
  warning_level: number;
  danger_level: number;
  highest_flood_level: number | null;
  water_level: number | null;
  reading_time: string | null;
}

/** Nearest of `candidates` to (lat, lng), by straight-line distance — real
 * Kerala data confirmed this matters: Manimala, Meenachil, and Pamba each
 * have 2-3 stations tens of km apart, and picking arbitrarily (e.g. "last
 * one wins" from a plain Map) would silently attribute a reading to a gauge
 * that might be nowhere near where the route actually crosses. */
export function nearestStation(
  lat: number,
  lng: number,
  candidates: StationRow[]
): { station: StationRow; distanceM: number } {
  let station = candidates[0];
  let distanceM = distanceMeters(lat, lng, station.latitude, station.longitude);
  for (const candidate of candidates.slice(1)) {
    const d = distanceMeters(lat, lng, candidate.latitude, candidate.longitude);
    if (d < distanceM) {
      station = candidate;
      distanceM = d;
    }
  }
  return { station, distanceM };
}

/**
 * Matches a route's crossed rivers (same crossings already computed for the
 * GloFAS river-trend feature) against known CWC gauge stations by
 * river_name — no distance buffer for the river-name match itself, per
 * RIVER_NAME_ALIASES above for the known naming mismatches. Rivers with no
 * known CWC station simply don't appear in the result. A matched station
 * whose latest reading is missing or older than the freshness ceiling DOES
 * still appear, with available: false, so callers can surface "gauge data
 * unavailable" instead of silently omitting it.
 *
 * When more than one station shares a river (Manimala, Meenachil, and Pamba
 * all do, in real Kerala data), the one nearest the crossing's own lat/lng
 * wins — see nearestStation. Every crossing's distance_from_crossing_m is
 * always populated so that pick is inspectable in the API response even
 * when there was only one candidate to begin with.
 *
 * Pure DB read — unlike getRiverCrossingTrends, there's no external fetch
 * or cache-miss path here; db/fetch-cwc-gauge-readings.ts (hourly cron) is
 * solely responsible for keeping cwc_gauge_readings current.
 */
export async function getGaugeCrossings(
  client: PoolClient,
  crossings: RiverCrossing[]
): Promise<GaugeCrossing[]> {
  if (crossings.length === 0) return [];

  const { rows: stations } = await client.query<StationRow>(
    `select
       s.station_code,
       s.river_name,
       s.station_name,
       s.latitude,
       s.longitude,
       s.warning_level,
       s.danger_level,
       s.highest_flood_level,
       latest.water_level,
       latest.reading_time
     from cwc_gauge_stations s
     left join lateral (
       select water_level, reading_time
       from cwc_gauge_readings r
       where r.station_code = s.station_code
         and r.water_level is not null
       order by r.reading_time desc
       limit 1
     ) latest on true
     where s.warning_level is not null
       and s.danger_level is not null`
  );

  // Index stations by their rivers-table-side name (applying the alias
  // where one exists) — crossing.river_name already comes from the rivers
  // table as-is, so only the CWC side ever needs translating. A river can
  // have more than one station, so this groups into arrays rather than
  // keeping only the last one seen.
  const stationsByRiversTableName = new Map<string, StationRow[]>();
  for (const s of stations) {
    const key = RIVER_NAME_ALIASES[s.river_name] ?? s.river_name;
    const existing = stationsByRiversTableName.get(key);
    if (existing) existing.push(s);
    else stationsByRiversTableName.set(key, [s]);
  }

  const result: GaugeCrossing[] = [];
  for (const crossing of crossings) {
    const candidates = stationsByRiversTableName.get(crossing.river_name);
    if (!candidates || candidates.length === 0) continue;

    const { station, distanceM } = nearestStation(crossing.lat, crossing.lng, candidates);

    const waterLevel = station.water_level;
    const readingAgeMs = station.reading_time ? Date.now() - new Date(station.reading_time).getTime() : Infinity;
    const available = waterLevel != null && readingAgeMs <= FRESHNESS_CEILING_MS;

    result.push({
      ...crossing,
      station_code: station.station_code,
      station_name: station.station_name,
      warning_level: station.warning_level,
      danger_level: station.danger_level,
      highest_flood_level: station.highest_flood_level,
      water_level: waterLevel,
      reading_time: station.reading_time,
      available,
      dangerCrossed: waterLevel != null && available && waterLevel >= station.danger_level,
      warningCrossed: waterLevel != null && available && waterLevel >= station.warning_level,
      distance_from_crossing_m: distanceM,
    });
  }

  return result;
}
