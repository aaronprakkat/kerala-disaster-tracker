import { NextResponse } from "next/server";
import { pool } from "@/lib/db";

export async function GET() {
  const { rows } = await pool.query(
    `select
       id,
       depth_class,
       ST_AsGeoJSON(geometry) as geometry
     from flood_hazard_zones`
  );

  return NextResponse.json(
    rows.map((r) => ({
      id: r.id,
      depth_class: r.depth_class,
      geometry: JSON.parse(r.geometry),
    }))
  );
}
