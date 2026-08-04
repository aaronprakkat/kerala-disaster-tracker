/**
 * Daily refresh of the ambient river discharge trend layer's cache.
 *
 * Batches ONE Open-Meteo call across every named river's representative
 * point, then upserts into river_discharge_cache — the same table the
 * route-check crossing feature reads/writes on demand. This is NOT called
 * live by the app; it's meant to run on a schedule (see
 * .github/workflows/refresh-river-discharge.yml), or manually:
 *
 *   DATABASE_URL="postgres://..." npx tsx db/refresh-river-discharge.ts
 *
 * NOTE: the GitHub Actions schedule that runs this auto-disables after 60
 * days with no commits to the repo — a GitHub platform behavior, not
 * something either file controls. If the discharge trend layer on the live
 * map ever looks stale or blank for every river, check whether the
 * workflow got disabled before assuming this script broke (see the
 * workflow file for the same note).
 */

import "dotenv/config";
import { Client } from "pg";
import { refreshAllRiverDischarge } from "@/lib/river-discharge";

async function main() {
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) {
    throw new Error("DATABASE_URL environment variable is required");
  }

  const client = new Client({ connectionString });
  await client.connect();

  try {
    const { rows } = await client.query(
      `select
         id,
         name,
         ST_Y(ST_PointOnSurface(geometry)) as lat,
         ST_X(ST_PointOnSurface(geometry)) as lng
       from rivers
       where name is not null`
    );
    console.log(`Refreshing discharge for ${rows.length} named river(s)...`);

    const { updated, noData } = await refreshAllRiverDischarge(client, rows);
    console.log(`Updated ${updated} river(s); ${noData} returned no model data for their point.`);
  } finally {
    await client.end();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
