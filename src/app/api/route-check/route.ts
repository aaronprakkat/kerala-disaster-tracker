import { NextRequest, NextResponse } from "next/server";
import type { PoolClient } from "pg";
import { pool } from "@/lib/db";
import { getRiverCrossingTrends, type RiverCrossingTrend } from "@/lib/river-discharge";
import { getGaugeCrossings, type GaugeCrossing } from "@/lib/cwc-gauge";
import { getRouteCoverage, type RouteCoverage } from "@/lib/coverage";
import { synthesizeRouteVerdict } from "@/lib/route-verdict";

const NOMINATIM_URL = "https://nominatim.openstreetmap.org/search";

// Nominatim's usage policy requires a descriptive User-Agent and a max of
// 1 request/second — https://operations.osmfoundation.org/policies/nominatim/
const USER_AGENT = "kerala-disaster-tracker-route-check/1.0 (contact: aaronprakkat@gmail.com)";
const NOMINATIM_DELAY_MS = 1100;

const OSRM_BASE_URL = "https://router.project-osrm.org/route/v1/driving";
const OSRM_TIMEOUT_MS = 3000;

// How close an incident must be to a checked route to get flagged.
const ROUTE_BUFFER_METERS = 10000;

interface LatLng {
  lat: number;
  lon: number;
}

async function geocode(place: string): Promise<LatLng> {
  const query = `${place}, Kerala, India`;
  const url = `${NOMINATIM_URL}?format=json&limit=1&countrycodes=in&q=${encodeURIComponent(query)}`;
  const res = await fetch(url, { headers: { "User-Agent": USER_AGENT } });

  if (!res.ok) {
    throw new Error(`Nominatim request failed for "${place}": ${res.status} ${res.statusText}`);
  }

  const results = (await res.json()) as Array<{ lat: string; lon: string }>;
  if (results.length === 0) {
    throw new Error(`Nominatim returned no results for "${place}"`);
  }

  return { lat: parseFloat(results[0].lat), lon: parseFloat(results[0].lon) };
}

function round4(n: number): number {
  return Math.round(n * 10000) / 10000;
}

function normalizePlaceName(place: string): string {
  return place.trim().toLowerCase();
}

/**
 * A location from the client: either already resolved to coordinates
 * (the user picked an autocomplete suggestion) or just a typed name.
 */
export interface PlaceInput {
  name: string;
  lat?: number | null;
  lng?: number | null;
}

function isResolved(place: PlaceInput): boolean {
  return typeof place.lat === "number" && typeof place.lng === "number";
}

/**
 * Resolves both endpoints to coordinates, doing as little work as possible:
 * coordinates supplied by the client win outright, then geocode_cache, and
 * only then a real Nominatim call. The 1.1s inter-call delay is applied
 * solely between two actual back-to-back Nominatim requests.
 */
async function resolveBoth(
  client: PoolClient,
  origin: PlaceInput,
  destination: PlaceInput
): Promise<{ originCoords: LatLng; destCoords: LatLng }> {
  const originKey = normalizePlaceName(origin.name);
  const destKey = normalizePlaceName(destination.name);

  const needsLookup = [origin, destination].filter((p) => !isResolved(p));
  const cacheMap = new Map<string, LatLng>();

  if (needsLookup.length > 0) {
    const cached = await client.query(
      `select place_name, lat, lng from geocode_cache where place_name = any($1)`,
      [needsLookup.map((p) => normalizePlaceName(p.name))]
    );
    for (const r of cached.rows) {
      cacheMap.set(r.place_name, { lat: r.lat, lon: r.lng });
    }
  }

  const resolveOne = async (place: PlaceInput, key: string): Promise<LatLng> => {
    if (isResolved(place)) {
      console.log(`[geocode] "${place.name}": pre-resolved by client, skipping Nominatim`);
      return { lat: place.lat as number, lon: place.lng as number };
    }

    const hit = cacheMap.get(key);
    if (hit) {
      console.log(`[geocode] "${place.name}": cache hit`);
      return hit;
    }

    console.log(`[geocode] "${place.name}": cache miss, calling Nominatim`);
    const coords = await geocode(place.name);
    await client.query(
      `insert into geocode_cache (place_name, lat, lng) values ($1, $2, $3)
       on conflict (place_name) do update set lat = excluded.lat, lng = excluded.lng, cached_at = now()`,
      [key, coords.lat, coords.lon]
    );
    return coords;
  };

  // Whether each side will actually hit Nominatim, decided before any calls.
  const originHitsNominatim = !isResolved(origin) && !cacheMap.has(originKey);
  const destHitsNominatim = !isResolved(destination) && !cacheMap.has(destKey);

  const originCoords = await resolveOne(origin, originKey);
  if (originHitsNominatim && destHitsNominatim) {
    await new Promise((resolve) => setTimeout(resolve, NOMINATIM_DELAY_MS));
  }
  const destCoords = await resolveOne(destination, destKey);

  return { originCoords, destCoords };
}

/** Accepts either a plain place-name string or a { name, lat, lng } object. */
function toPlaceInput(raw: string | PlaceInput | undefined): PlaceInput | null {
  if (!raw) return null;
  if (typeof raw === "string") {
    return raw.trim() ? { name: raw } : null;
  }
  return raw.name?.trim() ? raw : null;
}

export async function POST(request: NextRequest) {
  const body = (await request.json()) as {
    origin?: string | PlaceInput;
    destination?: string | PlaceInput;
  };

  const origin = toPlaceInput(body.origin);
  const destination = toPlaceInput(body.destination);

  if (!origin || !destination) {
    return NextResponse.json(
      { error: "bad_request", message: "origin and destination are required" },
      { status: 400 }
    );
  }

  // Dev-only instrumentation — per-step wall-clock time (debug_timings) and
  // every incident's distance to the route (debug_all_incident_distances,
  // computed further down) are both still worth having locally (which step
  // is slow, why an incident did/didn't get flagged), so this stays
  // computed unconditionally — it's cheap at this project's current data
  // scale — but is stripped from the response body entirely outside dev,
  // per isDev below. Real numbers readable straight off the response
  // instead of grepped out of server logs, without shipping that in
  // production.
  const isDev = process.env.NODE_ENV !== "production";
  const timings: Record<string, number> = {};

  const connectStart = Date.now();
  const client = await pool.connect();
  timings.pg_connect_ms = Date.now() - connectStart;

  try {
    const geocodeStart = Date.now();
    const { originCoords, destCoords } = await resolveBoth(client, origin, destination);
    timings.geocode_ms = Date.now() - geocodeStart;

    const originLat = round4(originCoords.lat);
    const originLng = round4(originCoords.lon);
    const destLat = round4(destCoords.lat);
    const destLng = round4(destCoords.lon);

    const cached = await client.query(
      `select id, distance_m, duration_s, ST_AsGeoJSON(geometry) as geometry_json
       from route_cache
       where round(origin_lat::numeric, 4) = $1
         and round(origin_lng::numeric, 4) = $2
         and round(dest_lat::numeric, 4) = $3
         and round(dest_lng::numeric, 4) = $4
       limit 1`,
      [originLat, originLng, destLat, destLng]
    );

    let routeCacheId: string;
    let distanceM: number;
    let durationS: number;
    let geometryJson: string;
    const cacheHit = cached.rows.length > 0;

    if (cacheHit) {
      routeCacheId = cached.rows[0].id;
      distanceM = cached.rows[0].distance_m;
      durationS = cached.rows[0].duration_s;
      geometryJson = cached.rows[0].geometry_json;
    } else {
      const osrmStart = Date.now();
      const osrmUrl = `${OSRM_BASE_URL}/${originCoords.lon},${originCoords.lat};${destCoords.lon},${destCoords.lat}?overview=full&geometries=geojson`;

      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), OSRM_TIMEOUT_MS);

      let osrmData: { code: string; routes?: Array<{ geometry: object; distance: number; duration: number }> };
      try {
        const osrmRes = await fetch(osrmUrl, { signal: controller.signal });
        if (!osrmRes.ok) {
          throw new Error(`OSRM request failed with status ${osrmRes.status}`);
        }
        osrmData = await osrmRes.json();
      } catch {
        return NextResponse.json(
          {
            error: "timeout",
            message: "Route check is taking longer than usual, retrying...",
          },
          { status: 503 }
        );
      } finally {
        clearTimeout(timeoutId);
        timings.osrm_ms = Date.now() - osrmStart;
      }

      const route = osrmData.routes?.[0];
      if (osrmData.code !== "Ok" || !route) {
        return NextResponse.json(
          { error: "no_route", message: "No route could be found between these locations." },
          { status: 502 }
        );
      }

      distanceM = route.distance;
      durationS = route.duration;
      geometryJson = JSON.stringify(route.geometry);

      const inserted = await client.query(
        `insert into route_cache (origin_lat, origin_lng, dest_lat, dest_lng, geometry, distance_m, duration_s)
         values ($1, $2, $3, $4, ST_SetSRID(ST_GeomFromGeoJSON($5), 4326), $6, $7)
         returning id`,
        [originLat, originLng, destLat, destLng, geometryJson, distanceM, durationS]
      );
      routeCacheId = inserted.rows[0].id;
    }

    const incidentProximityStart = Date.now();
    const flagged = await client.query(
      `select
         incidents.id,
         incidents.type,
         incidents.severity,
         incidents.description,
         incidents.reported_at,
         incidents.source_type,
         incidents.status,
         incidents.confirmed_at,
         incidents.source_url,
         ST_Y(incidents.location) as lat,
         ST_X(incidents.location) as lng
       from incidents
       join route_cache on route_cache.id = $1
       where ST_DWithin(incidents.location::geography, route_cache.geometry::geography, $2)`,
      [routeCacheId, ROUTE_BUFFER_METERS]
    );
    timings.incident_proximity_ms = Date.now() - incidentProximityStart;

    const allDistances = await client.query(
      `select
         incidents.id,
         incidents.type,
         incidents.severity,
         incidents.description,
         ST_Distance(incidents.location::geography, route_cache.geometry::geography) as distance_m
       from incidents
       join route_cache on route_cache.id = $1
       order by distance_m asc`,
      [routeCacheId]
    );

    // Per depth_class, the length of route line actually inside that
    // class's flood-hazard zones (unioned first so overlapping polygons
    // within a class don't double-count), then collected into one
    // multi-geometry so the frontend can highlight the flooded segment(s).
    // A single aggregate query: with zero crossings, array_agg/sum/ST_Collect
    // over the empty set all come back as one row of nulls, not zero rows.
    const floodIntersectionStart = Date.now();
    const crossingResult = await client.query(
      `with route as (
         select geometry from route_cache where id = $1
       ),
       per_class as (
         select fhz.depth_class as depth_class, ST_Union(fhz.geometry) as zone_geom
         from flood_hazard_zones fhz, route r
         where ST_Intersects(fhz.geometry, r.geometry)
         group by fhz.depth_class
       ),
       crossings as (
         select
           c.depth_class,
           ST_Intersection(r.geometry, c.zone_geom) as crossing_geom,
           ST_Length(ST_Intersection(r.geometry, c.zone_geom)::geography) as crossing_m
         from per_class c, route r
       )
       select
         array_agg(depth_class order by depth_class) as depth_classes,
         sum(crossing_m) as total_crossing_meters,
         ST_AsGeoJSON(ST_Collect(crossing_geom)) as geometry
       from crossings
       where crossing_m > 0`,
      [routeCacheId]
    );
    timings.flood_intersection_ms = Date.now() - floodIntersectionStart;

    const crossingRow = crossingResult.rows[0];
    const floodedCrossings =
      crossingRow?.depth_classes && crossingRow.depth_classes.length > 0
        ? {
            depth_classes: crossingRow.depth_classes as number[],
            total_crossing_meters: Number(crossingRow.total_crossing_meters),
            geometry: JSON.parse(crossingRow.geometry) as GeoJSON.Geometry,
          }
        : null;

    // Same intersection idea as the flood-hazard crossing above, but a
    // route crossing a river (line vs line) intersects at a point rather
    // than an area, so there's no length/geometry to highlight — just the
    // crossing point(s), collapsed to one representative point per river
    // via the centroid.
    const riverCrossingStart = Date.now();
    const riverCrossingResult = await client.query(
      `select
         rivers.id,
         rivers.name,
         ST_X(ST_Centroid(ST_Intersection(route_cache.geometry, rivers.geometry))) as lng,
         ST_Y(ST_Centroid(ST_Intersection(route_cache.geometry, rivers.geometry))) as lat
       from rivers
       join route_cache on route_cache.id = $1
       where rivers.name is not null
         and ST_Intersects(rivers.geometry, route_cache.geometry)`,
      [routeCacheId]
    );
    timings.river_crossing_ms = Date.now() - riverCrossingStart;

    const dischargeStart = Date.now();
    const riverTrends: RiverCrossingTrend[] = await getRiverCrossingTrends(
      client,
      riverCrossingResult.rows.map((r) => ({
        river_id: r.id,
        river_name: r.name,
        lat: r.lat,
        lng: r.lng,
      }))
    );
    timings.river_discharge_ms = Date.now() - dischargeStart;

    const gaugeStart = Date.now();
    const gaugeCrossings: GaugeCrossing[] = await getGaugeCrossings(
      client,
      riverCrossingResult.rows.map((r) => ({
        river_id: r.id,
        river_name: r.name,
        lat: r.lat,
        lng: r.lng,
      }))
    );
    timings.gauge_crossing_ms = Date.now() - gaugeStart;

    const coverageStart = Date.now();
    const coverage: RouteCoverage = await getRouteCoverage(client, JSON.parse(geometryJson));
    timings.coverage_ms = Date.now() - coverageStart;

    const verdict = synthesizeRouteVerdict({
      flaggedIncidents: flagged.rows,
      riverTrends,
      floodedCrossing: floodedCrossings,
      gaugeCrossings,
      coverage,
    });

    console.log("[timing]", JSON.stringify(timings));

    return NextResponse.json({
      route: JSON.parse(geometryJson),
      distance_m: distanceM,
      duration_s: durationS,
      verdict,
      flagged_incidents: flagged.rows,
      flooded_crossings: floodedCrossings,
      river_trends: riverTrends,
      gauge_crossings: gaugeCrossings,
      coverage,
      cache_hit: cacheHit,
      ...(isDev ? { debug_all_incident_distances: allDistances.rows, debug_timings: timings } : {}),
    });
  } finally {
    client.release();
  }
}
