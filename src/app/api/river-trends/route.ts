import { NextResponse } from "next/server";
import { connectTimed } from "@/lib/db";
import { getMapRiverTrends } from "@/lib/river-discharge";

// Cache-only — never calls Open-Meteo. Populated by the scheduled cron
// (db/refresh-river-discharge.ts), not fetched live here.
export async function GET() {
  const { client, connectMs } = await connectTimed();

  try {
    const trends = await getMapRiverTrends(client);

    console.log("[timing] river-trends", JSON.stringify({ pg_connect_ms: connectMs }));

    return NextResponse.json(trends);
  } finally {
    client.release();
  }
}
