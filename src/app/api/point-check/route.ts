import { NextRequest, NextResponse } from "next/server";
import type { QueryResultRow } from "pg";
import { connectTimed } from "@/lib/db";

// Same distance-query pattern as route-check's incident flagging, just
// centred on a point instead of buffered along a route line.
const NEAREST_INCIDENT_RADIUS_METERS = 5000;
const NEAREST_INCIDENT_LIMIT = 3;
const NEAREST_RIVER_RADIUS_METERS = 2000;

// The 4 checks below run concurrently, each on its own checked-out client,
// so this times connect acquisition under real concurrent pool pressure
// rather than a single serialized connect.
async function timedQuery<T extends QueryResultRow>(
  label: string,
  text: string,
  params: unknown[]
): Promise<T[]> {
  const { client, connectMs } = await connectTimed();
  try {
    const result = await client.query<T>(text, params);
    console.log("[timing] point-check", JSON.stringify({ query: label, pg_connect_ms: connectMs }));
    return result.rows;
  } finally {
    client.release();
  }
}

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

  const [districtRows, floodRows, incidentRows, riverRows] = await Promise.all([
    timedQuery(
      "district",
      `select name, current_alert_level
       from districts
       where boundary is not null and ST_Contains(boundary, ${point})
       limit 1`,
      [lat, lng]
    ),
    timedQuery(
      "flood_hazard",
      `select depth_class
       from flood_hazard_zones
       where ST_Contains(geometry, ${point})
       limit 1`,
      [lat, lng]
    ),
    timedQuery(
      "nearest_incidents",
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
    timedQuery(
      "nearest_river",
      `select name, ST_Distance(geometry::geography, ${point}::geography) as distance_m
       from rivers
       where name is not null and ST_DWithin(geometry::geography, ${point}::geography, $3)
       order by distance_m asc
       limit 1`,
      [lat, lng, NEAREST_RIVER_RADIUS_METERS]
    ),
  ]);

  return NextResponse.json({
    district: districtRows[0] ?? null,
    flood_hazard: floodRows[0] ? { depth_class: floodRows[0].depth_class } : null,
    nearest_incidents: incidentRows.map((r) => ({
      ...r,
      distance_m: Number(r.distance_m),
    })),
    nearest_river: riverRows[0]
      ? { name: riverRows[0].name, distance_m: Number(riverRows[0].distance_m) }
      : null,
  });
}
