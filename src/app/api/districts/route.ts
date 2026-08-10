import { NextResponse } from "next/server";
import { connectTimed } from "@/lib/db";
import { KERALA_DISTRICTS } from "@/lib/kerala-districts";

/**
 * All 14 Kerala districts, each in one of three honest states the coverage
 * panel renders directly off of:
 *   - boundary present -> a real districts table row (Idukki, Kottayam only)
 *     with incident/river/dam counts from their district_id foreign keys.
 *   - boundary null but gauge_count > 0 -> no districts row, but at least
 *     one CWC gauge's own free-text district column names this district.
 *     4 of the app's 6 real gauges are here (Pathanamthitta, Ernakulam) —
 *     they're live and already driving real route-check verdicts, so they
 *     can't be left invisible just because there's no polygon for them yet.
 *   - boundary null and gauge_count 0 -> no data at all, named honestly
 *     rather than omitted.
 * incident_count/river_count/dam_count are null (not 0) when there's no
 * districts row: those are FK-joined counts that are structurally
 * impossible to have without a district_id, not "counted and found zero".
 */
export async function GET() {
  const { client, connectMs } = await connectTimed();

  try {
    const trackedResult = await client.query(
      `select
         d.name,
         ST_AsGeoJSON(d.boundary) as boundary,
         (select count(*)::int from incidents i where i.district_id = d.id) as incident_count,
         (select count(*)::int from rivers r where r.district_id = d.id) as river_count,
         (select count(*)::int from dams dm where dm.district_id = d.id) as dam_count
       from districts d
       where d.boundary is not null`
    );
    const trackedByName = new Map(trackedResult.rows.map((r) => [r.name, r]));

    // Matched by cwc_gauge_stations' own free-text district column against
    // every one of the 14 names, not just the 2 with a districts row — see
    // the module comment above for why this can't be limited to district_id.
    const gaugeResult = await client.query(
      `select kd.name, count(g.station_code)::int as gauge_count
       from unnest($1::text[]) as kd(name)
       left join cwc_gauge_stations g on upper(g.district) = upper(kd.name)
       group by kd.name`,
      [KERALA_DISTRICTS]
    );
    const gaugeCountByName = new Map(gaugeResult.rows.map((r) => [r.name, r.gauge_count as number]));

    console.log("[timing] districts", JSON.stringify({ pg_connect_ms: connectMs }));

    return NextResponse.json(
      KERALA_DISTRICTS.map((name) => {
        const tracked = trackedByName.get(name);
        return {
          name,
          boundary: tracked ? JSON.parse(tracked.boundary) : null,
          incident_count: tracked ? tracked.incident_count : null,
          river_count: tracked ? tracked.river_count : null,
          dam_count: tracked ? tracked.dam_count : null,
          gauge_count: gaugeCountByName.get(name) ?? 0,
        };
      })
    );
  } finally {
    client.release();
  }
}
