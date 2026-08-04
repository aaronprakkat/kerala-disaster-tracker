import { NextResponse } from "next/server";
import { connectTimed } from "@/lib/db";
import { getMapRiverTrends, computeRiseState } from "@/lib/river-discharge";

// flood_hazard_zones itself has no live/active dimension at all — it's a
// static, one-time-imported JRC/Copernicus 100-year hazard map with no
// timestamp field. "active" is derived, not stored: a zone counts as
// active if it's crossed by a river currently classified critical,
// reusing the exact same cache-only read (and confidence rules) the
// ambient river layer already uses — no new Open-Meteo calls, no new
// thresholds.
//
// Deliberately critical-only, not rising-or-critical: the visual treatment
// this drives (color shift, pulse animation, "Elevated now" popup copy) is a
// strong claim, and RISING_RATIO (1.2x baseline) is ordinary daily
// variation with no evidence behind it that it means anything for a static
// 100-year hazard model specifically — it's just the pre-existing river
// label threshold, reused, not re-validated for this higher-stakes use.
// CRITICAL_RATIO (2.0x), by contrast, is empirically grounded: it's where
// the live ratio distribution actually thinned out across all 117 rivers
// during the Aug 2026 event (top ~5 of 107 rising rivers that day). Only
// that threshold gets to mark a hazard zone "elevated" — "rising" alone
// still shows on the river layer itself (amber tint, no zone activation).
//
// Tried running the river-trends-then-spatial-join sequence on a second,
// separately-checked-out pool connection concurrently with the main zones
// query, expecting real parallelism (the pattern point-check already uses
// for its 4 independent lookups). Measured it directly, twice, warmed up:
// it didn't help — EXPLAIN ANALYZE shows all three queries execute in
// ~35ms combined server-side; the real cost here is network round-trip/
// transfer time to Neon, which two connections against the same pooled
// endpoint don't parallelize away. Kept the simpler sequential structure
// since the "optimization" wasn't measurably one.
export async function GET() {
  const { client, connectMs } = await connectTimed();

  try {
    const riverTrends = await getMapRiverTrends(client);
    const elevatedRiverIds = riverTrends
      .filter((t) => computeRiseState(t.trend) === "critical")
      .map((t) => t.river_id);

    const activeIdsResult =
      elevatedRiverIds.length > 0
        ? await client.query(
            `select distinct fhz.id
             from flood_hazard_zones fhz
             join rivers r on ST_Intersects(fhz.geometry, r.geometry)
             where r.id = any($1)`,
            [elevatedRiverIds]
          )
        : { rows: [] as { id: string }[] };
    const activeZoneIds = new Set(activeIdsResult.rows.map((r) => r.id));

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
        active: activeZoneIds.has(r.id),
      }))
    );
  } finally {
    client.release();
  }
}
