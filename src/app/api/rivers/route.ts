import { NextResponse } from "next/server";
import { connectTimed } from "@/lib/db";

export async function GET() {
  const { client, connectMs } = await connectTimed();

  try {
    const { rows } = await client.query(
      `select
         id,
         name,
         ST_AsGeoJSON(geometry) as geometry
       from rivers`
    );

    console.log("[timing] rivers", JSON.stringify({ pg_connect_ms: connectMs }));

    return NextResponse.json(
      rows.map((r) => ({
        id: r.id,
        name: r.name,
        geometry: JSON.parse(r.geometry),
      }))
    );
  } finally {
    client.release();
  }
}
