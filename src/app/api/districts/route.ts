import { NextResponse } from "next/server";
import { connectTimed } from "@/lib/db";

export async function GET() {
  const { client, connectMs } = await connectTimed();

  try {
    const { rows } = await client.query(
      `select
         name,
         current_alert_level,
         ST_AsGeoJSON(boundary) as boundary
       from districts
       where boundary is not null`
    );

    console.log("[timing] districts", JSON.stringify({ pg_connect_ms: connectMs }));

    return NextResponse.json(
      rows.map((r) => ({
        name: r.name,
        current_alert_level: r.current_alert_level,
        boundary: JSON.parse(r.boundary),
      }))
    );
  } finally {
    client.release();
  }
}
