import { NextResponse } from "next/server";
import { pool } from "@/lib/db";

export async function GET() {
  const { rows } = await pool.query(
    `select
       name,
       current_alert_level,
       ST_AsGeoJSON(boundary) as boundary
     from districts
     where boundary is not null`
  );

  return NextResponse.json(
    rows.map((r) => ({
      name: r.name,
      current_alert_level: r.current_alert_level,
      boundary: JSON.parse(r.boundary),
    }))
  );
}
