import { NextResponse } from "next/server";
import { connectTimed } from "@/lib/db";

export async function GET() {
  const { client, connectMs } = await connectTimed();

  try {
    const { rows } = await client.query(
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

    console.log("[timing] dams", JSON.stringify({ pg_connect_ms: connectMs }));

    return NextResponse.json(rows);
  } finally {
    client.release();
  }
}
