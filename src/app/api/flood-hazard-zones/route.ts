import { NextResponse } from "next/server";
import { connectTimed } from "@/lib/db";

export async function GET() {
  const { client, connectMs } = await connectTimed();

  try {
    const { rows } = await client.query(
      `select
         id,
         depth_class,
         ST_AsGeoJSON(geometry) as geometry
       from flood_hazard_zones`
    );

    console.log("[timing] flood-hazard-zones", JSON.stringify({ pg_connect_ms: connectMs }));

    return NextResponse.json(
      rows.map((r) => ({
        id: r.id,
        depth_class: r.depth_class,
        geometry: JSON.parse(r.geometry),
      }))
    );
  } finally {
    client.release();
  }
}
