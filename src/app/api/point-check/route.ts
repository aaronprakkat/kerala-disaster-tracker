import { NextRequest, NextResponse } from "next/server";
import { pool } from "@/lib/db";

// Same distance-query pattern as route-check's incident flagging, just
// centred on a point instead of buffered along a route line.
const NEAREST_INCIDENT_RADIUS_METERS = 5000;
const NEAREST_INCIDENT_LIMIT = 3;
const NEAREST_RIVER_RADIUS_METERS = 2000;

export async function POST(request: NextRequest) {
  const body = (await request.json()) as { lat?: number; lng?: number };
  const { lat, lng } = body;

  if (typeof lat !== "number" || typeof lng !== "number") {
    return NextResponse.json(
      { error: "bad_request", message: "lat and lng are required numbers" },
      { status: 400 }
    );
  }

  const point = "ST_SetSRID(ST_MakePoint($2, $1), 4326)"; // (lng, lat) — PostGIS is (x, y)

  const [districtResult, floodResult, incidentsResult, riverResult] = await Promise.all([
    pool.query(
      `select name, current_alert_level
       from districts
       where boundary is not null and ST_Contains(boundary, ${point})
       limit 1`,
      [lat, lng]
    ),
    pool.query(
      `select depth_class
       from flood_hazard_zones
       where ST_Contains(geometry, ${point})
       limit 1`,
      [lat, lng]
    ),
    pool.query(
      `select
         id,
         type,
         severity,
         description,
         ST_Y(location) as lat,
         ST_X(location) as lng,
         ST_Distance(location::geography, ${point}::geography) as distance_m
       from incidents
       where ST_DWithin(location::geography, ${point}::geography, $3)
       order by distance_m asc
       limit $4`,
      [lat, lng, NEAREST_INCIDENT_RADIUS_METERS, NEAREST_INCIDENT_LIMIT]
    ),
    pool.query(
      `select name, ST_Distance(geometry::geography, ${point}::geography) as distance_m
       from rivers
       where name is not null and ST_DWithin(geometry::geography, ${point}::geography, $3)
       order by distance_m asc
       limit 1`,
      [lat, lng, NEAREST_RIVER_RADIUS_METERS]
    ),
  ]);

  return NextResponse.json({
    district: districtResult.rows[0] ?? null,
    flood_hazard: floodResult.rows[0] ? { depth_class: floodResult.rows[0].depth_class } : null,
    nearest_incidents: incidentsResult.rows.map((r) => ({
      ...r,
      distance_m: Number(r.distance_m),
    })),
    nearest_river: riverResult.rows[0]
      ? { name: riverResult.rows[0].name, distance_m: Number(riverResult.rows[0].distance_m) }
      : null,
  });
}
