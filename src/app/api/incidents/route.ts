import { NextResponse } from "next/server";
import { pool } from "@/lib/db";

export async function GET() {
  const { rows: incidents } = await pool.query(
    `select
       id,
       type,
       severity,
       description,
       reported_at,
       ST_Y(location) as lat,
       ST_X(location) as lng
     from incidents
     order by reported_at desc`
  );

  // Read the incident_type enum straight from the schema so the filter
  // list can't drift out of sync with the database definition.
  const { rows: typeRows } = await pool.query(
    `select unnest(enum_range(null::incident_type))::text as type`
  );

  return NextResponse.json({
    incidents,
    types: typeRows.map((r) => r.type),
  });
}
