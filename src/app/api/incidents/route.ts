import { NextResponse } from "next/server";
import { connectTimed } from "@/lib/db";

export async function GET() {
  const { client, connectMs } = await connectTimed();

  try {
    const { rows: incidents } = await client.query(
      `select
         id,
         type,
         severity,
         description,
         reported_at,
         ST_Y(location) as lat,
         ST_X(location) as lng,
         source_type,
         status,
         confirmed_at,
         source_url
       from incidents
       order by reported_at desc`
    );

    // Read the incident_type enum straight from the schema so the filter
    // list can't drift out of sync with the database definition.
    const { rows: typeRows } = await client.query(
      `select unnest(enum_range(null::incident_type))::text as type`
    );

    console.log("[timing] incidents", JSON.stringify({ pg_connect_ms: connectMs }));

    return NextResponse.json({
      incidents,
      types: typeRows.map((r) => r.type),
    });
  } finally {
    client.release();
  }
}
