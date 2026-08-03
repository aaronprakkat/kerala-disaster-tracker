import { NextResponse } from "next/server";
import { pool } from "@/lib/db";

export async function GET() {
  const { rows } = await pool.query(
    `select
       id,
       name,
       ST_AsGeoJSON(geometry) as geometry
     from rivers`
  );

  return NextResponse.json(
    rows.map((r) => ({
      id: r.id,
      name: r.name,
      geometry: JSON.parse(r.geometry),
    }))
  );
}
