/**
 * Seed script for dam locations.
 *
 * Geocodes both dams via Nominatim (same pattern as db/seed.ts) rather than
 * using hardcoded coordinates, then inserts them with status 'normal' —
 * this is seeded/demo data, not a live KSEB feed, since no live source
 * exists yet.
 *
 * Usage:
 *   DATABASE_URL="postgres://..." npx tsx db/seed-dams.ts
 */

import "dotenv/config";
import { Client } from "pg";

const NOMINATIM_URL = "https://nominatim.openstreetmap.org/search";

// Nominatim's usage policy requires a descriptive User-Agent and a max of
// 1 request/second — https://operations.osmfoundation.org/policies/nominatim/
const USER_AGENT = "kerala-disaster-tracker-seed-dams/1.0 (contact: aaronprakkat@gmail.com)";

interface LatLng {
  lat: number;
  lon: number;
}

async function geocode(query: string): Promise<LatLng> {
  const url = `${NOMINATIM_URL}?format=json&limit=1&countrycodes=in&q=${encodeURIComponent(query)}`;
  const res = await fetch(url, { headers: { "User-Agent": USER_AGENT } });

  if (!res.ok) {
    throw new Error(`Nominatim request failed for "${query}": ${res.status} ${res.statusText}`);
  }

  const results = (await res.json()) as Array<{ lat: string; lon: string }>;
  if (results.length === 0) {
    throw new Error(`Nominatim returned no results for "${query}"`);
  }

  return { lat: parseFloat(results[0].lat), lon: parseFloat(results[0].lon) };
}

interface DamSeed {
  name: string;
  geocodeQuery: string;
  linkedRiverName: string;
}

const DAMS: DamSeed[] = [
  { name: "Idukki Dam", geocodeQuery: "Idukki Dam, Kerala", linkedRiverName: "Periyar" },
  { name: "Mullaperiyar Dam", geocodeQuery: "Mullaperiyar Dam, Kerala", linkedRiverName: "Periyar" },
];

async function main() {
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) {
    throw new Error("DATABASE_URL environment variable is required");
  }

  const client = new Client({ connectionString });
  await client.connect();

  try {
    for (let i = 0; i < DAMS.length; i++) {
      const dam = DAMS[i];
      const coords = await geocode(dam.geocodeQuery);
      console.log(`Geocoded "${dam.geocodeQuery}" -> lat=${coords.lat}, lng=${coords.lon}`);

      const districtResult = await client.query(
        `select id, name from districts where ST_Contains(boundary, ST_SetSRID(ST_MakePoint($1, $2), 4326))`,
        [coords.lon, coords.lat]
      );
      const districtId = districtResult.rows[0]?.id ?? null;
      console.log(
        `  district: ${districtResult.rows[0]?.name ?? "(none contain this point)"}`
      );

      await client.query(
        `insert into dams (name, location, district_id, linked_river_name, status)
         values ($1, ST_SetSRID(ST_MakePoint($2, $3), 4326), $4, $5, 'normal')`,
        [dam.name, coords.lon, coords.lat, districtId, dam.linkedRiverName]
      );
      console.log(`  inserted "${dam.name}"`);

      // Respect Nominatim's 1 req/sec rate limit between calls.
      if (i < DAMS.length - 1) {
        await new Promise((resolve) => setTimeout(resolve, 1100));
      }
    }

    console.log("Dam seeding complete.");
  } finally {
    await client.end();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
