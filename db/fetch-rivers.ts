/**
 * One-time data pull for river geometry.
 *
 * Queries Overpass (OpenStreetMap) for waterway=river ways inside the
 * combined bounding box of the Idukki and Kottayam district boundaries
 * already stored in the districts table, merges segments that share a
 * name, and inserts the result into the rivers table.
 *
 * This is NOT called live by the app — run it once (or re-run to refresh):
 *   DATABASE_URL="postgres://..." npx tsx db/fetch-rivers.ts
 */

import "dotenv/config";
import { Client } from "pg";

const OVERPASS_URL = "https://overpass-api.de/api/interpreter";
const TARGET_DISTRICTS = ["Idukki", "Kottayam"];

// Overpass's Apache front end returns 406 without a real User-Agent.
const USER_AGENT = "kerala-disaster-tracker-fetch-rivers/1.0 (contact: aaronprakkat@gmail.com)";

interface OverpassPoint {
  lat: number;
  lon: number;
}

interface OverpassWay {
  type: "way";
  id: number;
  geometry: OverpassPoint[];
  tags?: Record<string, string>;
}

interface OverpassResponse {
  elements: OverpassWay[];
}

/** Strips a trailing generic "river"/"stream" word so e.g. "Periyar" and
 * "Periyar river" merge, without touching names that fuse a native word for
 * river (e.g. "Muvattupuzha") into one token. */
function normalizeName(name: string): string {
  return name
    .trim()
    .toLowerCase()
    .replace(/\s+(river|stream)$/i, "")
    .replace(/\s+/g, " ")
    .trim();
}

function wayToLineString(way: OverpassWay): [number, number][] {
  return way.geometry.map((p) => [p.lon, p.lat]);
}

// The public Overpass instance is frequently overloaded (504s under load);
// a few retries with backoff makes this script actually usable rather than
// requiring the operator to manually re-run it.
const OVERPASS_MAX_ATTEMPTS = 5;
const OVERPASS_RETRY_DELAY_MS = 20000;

async function fetchRiverWays(bbox: {
  minLat: number;
  minLng: number;
  maxLat: number;
  maxLng: number;
}): Promise<OverpassWay[]> {
  const query = `
    [out:json][timeout:60];
    way["waterway"="river"](${bbox.minLat},${bbox.minLng},${bbox.maxLat},${bbox.maxLng});
    out geom;
  `;

  for (let attempt = 1; attempt <= OVERPASS_MAX_ATTEMPTS; attempt++) {
    const res = await fetch(OVERPASS_URL, {
      method: "POST",
      headers: { "User-Agent": USER_AGENT, "Content-Type": "text/plain" },
      body: query,
    });

    if (res.ok) {
      const data = (await res.json()) as OverpassResponse;
      return data.elements.filter((el) => el.type === "way" && el.geometry?.length >= 2);
    }

    console.log(
      `  Overpass returned ${res.status} (attempt ${attempt}/${OVERPASS_MAX_ATTEMPTS})` +
        (attempt < OVERPASS_MAX_ATTEMPTS ? `, retrying in ${OVERPASS_RETRY_DELAY_MS / 1000}s...` : "")
    );
    if (attempt < OVERPASS_MAX_ATTEMPTS) {
      await new Promise((resolve) => setTimeout(resolve, OVERPASS_RETRY_DELAY_MS));
    } else {
      throw new Error(`Overpass request failed after ${attempt} attempts: ${res.status} ${res.statusText}`);
    }
  }

  throw new Error("unreachable");
}

async function main() {
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) {
    throw new Error("DATABASE_URL environment variable is required");
  }

  const client = new Client({ connectionString });
  await client.connect();

  try {
    const bboxResult = await client.query(
      `select
         ST_YMin(ST_Extent(boundary)) as min_lat,
         ST_XMin(ST_Extent(boundary)) as min_lng,
         ST_YMax(ST_Extent(boundary)) as max_lat,
         ST_XMax(ST_Extent(boundary)) as max_lng
       from districts
       where name = any($1)`,
      [TARGET_DISTRICTS]
    );
    const bbox = bboxResult.rows[0];
    if (!bbox.min_lat) {
      throw new Error(
        `No boundary geometry found for districts: ${TARGET_DISTRICTS.join(", ")}`
      );
    }
    console.log("Bounding box:", bbox);

    const ways = await fetchRiverWays({
      minLat: bbox.min_lat,
      minLng: bbox.min_lng,
      maxLat: bbox.max_lat,
      maxLng: bbox.max_lng,
    });
    console.log(`Fetched ${ways.length} river way(s) from Overpass.`);

    // Group ways sharing a normalized name; unnamed ways stay individual.
    const groups = new Map<string, { displayName: string; ways: OverpassWay[] }>();
    let unnamedCount = 0;

    for (const way of ways) {
      const rawName = way.tags?.name?.trim();
      if (!rawName) {
        unnamedCount++;
        groups.set(`__unnamed_${way.id}`, { displayName: "", ways: [way] });
        continue;
      }

      const key = normalizeName(rawName);
      const existing = groups.get(key);
      if (existing) {
        existing.ways.push(way);
      } else {
        groups.set(key, { displayName: rawName, ways: [way] });
      }
    }

    const namedGroupCount = groups.size - unnamedCount;
    console.log(
      `Grouped into ${namedGroupCount} named river(s) + ${unnamedCount} unnamed segment(s).`
    );

    const districtRows = await client.query(
      `select id, name from districts where name = any($1)`,
      [TARGET_DISTRICTS]
    );

    let inserted = 0;
    const total = groups.size;
    for (const { displayName, ways: groupWays } of groups.values()) {
      const lineStrings = groupWays.map(wayToLineString);
      const multiLineGeoJSON = JSON.stringify({
        type: "MultiLineString",
        coordinates: lineStrings,
      });

      // Best-effort district assignment: only set it if the river clearly
      // intersects exactly one of the target districts, else leave it null.
      const intersecting = await client.query(
        `select d.id
         from districts d
         where d.id = any($1)
           and ST_Intersects(d.boundary, ST_SetSRID(ST_GeomFromGeoJSON($2), 4326))`,
        [districtRows.rows.map((r) => r.id), multiLineGeoJSON]
      );
      const districtId = intersecting.rows.length === 1 ? intersecting.rows[0].id : null;

      await client.query(
        `insert into rivers (name, geometry, district_id)
         values ($1, ST_Multi(ST_SetSRID(ST_GeomFromGeoJSON($2), 4326)), $3)`,
        [displayName || null, multiLineGeoJSON, districtId]
      );
      inserted++;
      if (inserted % 20 === 0 || inserted === total) {
        console.log(`  inserted ${inserted}/${total}...`);
      }
    }

    console.log(`Inserted ${inserted} river row(s) into the rivers table.`);
  } finally {
    await client.end();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
