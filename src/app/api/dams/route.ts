import { NextResponse } from "next/server";
import { pool } from "@/lib/db";

export async function GET() {
  const { rows } = await pool.query(
    `select
       id,
       name,
       ST_Y(location) as lat,
       ST_X(location) as lng,
       linked_river_name,
       status,
       status_updated_at
     from dams`
  );

  return NextResponse.json(rows);
}
