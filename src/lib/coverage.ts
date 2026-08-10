import type { PoolClient } from "pg";

export interface RouteCoverage {
  totalKm: number;
  coveredKm: number;
  coveredFraction: number;
  uncoveredSegments: GeoJSON.LineString[];
}

/**
 * What fraction of a route's length falls inside districts.boundary — our
 * only real, current "we have a shape for this area" source (right now
 * just Idukki + Kottayam; the districts table has no row at all for the
 * other 12).
 *
 * Deliberately per-data-type, not a single blanket flag: this says nothing
 * about river or flood-hazard-zone coverage, which are real but differently
 * -shaped subsets — the flood-hazard layer only covers a trimmed
 * Idukki+Kottayam area, not necessarily identical to districts.boundary for
 * those same two districts. A caller wanting "do we have flood-hazard data
 * here" needs its own coverage check against flood_hazard_zones, not this
 * function.
 *
 * Read-only diagnostic — not wired into route-verdict.ts or the
 * route-check API response yet.
 */
export async function getRouteCoverage(
  client: PoolClient,
  routeGeometry: GeoJSON.Geometry
): Promise<RouteCoverage> {
  const geojson = JSON.stringify(routeGeometry);

  const totals = await client.query(
    `with route as (
       select ST_SetSRID(ST_GeomFromGeoJSON($1), 4326) as geometry
     ),
     district_union as (
       select coalesce(ST_Union(boundary), ST_GeomFromText('MULTIPOLYGON EMPTY', 4326)) as geom
       from districts
       where boundary is not null
     )
     select
       ST_Length(route.geometry::geography) as total_m,
       ST_Length(ST_Intersection(route.geometry, district_union.geom)::geography) as covered_m
     from route, district_union`,
    [geojson]
  );

  const totalM = Number(totals.rows[0]?.total_m ?? 0);
  const coveredM = Number(totals.rows[0]?.covered_m ?? 0);

  const uncovered = await client.query(
    `with route as (
       select ST_SetSRID(ST_GeomFromGeoJSON($1), 4326) as geometry
     ),
     district_union as (
       select coalesce(ST_Union(boundary), ST_GeomFromText('MULTIPOLYGON EMPTY', 4326)) as geom
       from districts
       where boundary is not null
     )
     select ST_AsGeoJSON((ST_Dump(ST_Difference(route.geometry, district_union.geom))).geom) as geom_json
     from route, district_union`,
    [geojson]
  );

  // ST_Difference/ST_Dump can leave degenerate Point components where the
  // route just grazes a district boundary — real uncovered mileage is only
  // ever in the LineString parts, so those are filtered out here.
  const uncoveredSegments = uncovered.rows
    .map((r) => JSON.parse(r.geom_json) as GeoJSON.Geometry)
    .filter((g): g is GeoJSON.LineString => g.type === "LineString");

  return {
    totalKm: totalM / 1000,
    coveredKm: coveredM / 1000,
    coveredFraction: totalM > 0 ? Math.min(coveredM / totalM, 1) : 0,
    uncoveredSegments,
  };
}
