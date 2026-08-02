/**
 * Seed script for Kerala Disaster Tracker.
 *
 * Inserts a handful of real test incidents from August 1, 2026.
 * Locations without pre-known coordinates are geocoded at runtime via
 * OpenStreetMap's free Nominatim API (https://nominatim.org/) instead of
 * being guessed or hardcoded.
 *
 * Usage:
 *   DATABASE_URL="postgres://..." npx tsx db/seed.ts
 */

import "dotenv/config";
import { Client } from "pg";

const NOMINATIM_URL = "https://nominatim.openstreetmap.org/search";

// Nominatim's usage policy requires a descriptive User-Agent and a max of
// 1 request/second — https://operations.osmfoundation.org/policies/nominatim/
const USER_AGENT = "kerala-disaster-tracker-seed/1.0 (contact: aaronprakkat@gmail.com)";

interface LatLng {
  lat: number;
  lon: number;
}

const geocodeCache = new Map<string, LatLng>();

async function geocode(query: string): Promise<LatLng> {
  if (geocodeCache.has(query)) return geocodeCache.get(query)!;

  const url = `${NOMINATIM_URL}?format=json&limit=1&countrycodes=in&q=${encodeURIComponent(query)}`;
  const res = await fetch(url, { headers: { "User-Agent": USER_AGENT } });

  if (!res.ok) {
    throw new Error(`Nominatim request failed for "${query}": ${res.status} ${res.statusText}`);
  }

  const results = (await res.json()) as Array<{ lat: string; lon: string }>;
  if (results.length === 0) {
    throw new Error(`Nominatim returned no results for "${query}"`);
  }

  const coords: LatLng = { lat: parseFloat(results[0].lat), lon: parseFloat(results[0].lon) };
  geocodeCache.set(query, coords);

  // Respect Nominatim's 1 req/sec rate limit.
  await new Promise((resolve) => setTimeout(resolve, 1100));

  return coords;
}

interface DistrictSeed {
  name: string;
  currentAlertLevel: "green" | "yellow" | "orange" | "red";
  controlRoomPhone: string;
}

const districts: DistrictSeed[] = [
  { name: "Idukki", currentAlertLevel: "red", controlRoomPhone: "04862-232224" },
  { name: "Kottayam", currentAlertLevel: "orange", controlRoomPhone: "0481-2565100" },
];

interface IncidentSeed {
  type: "landslide" | "flood" | "road_block" | "building_collapse" | "other";
  districtName: string;
  severity: 1 | 2 | 3 | 4 | 5;
  sourceType: "official" | "news" | "social_media" | "volunteer" | "other";
  status: "unconfirmed" | "confirmed" | "resolved" | "false_report";
  reportedAt: string;
  description: string;
  sourceUrl: string;
  location:
    | { kind: "given"; lat: number; lon: number }
    | { kind: "geocode"; query: string };
}

const incidents: IncidentSeed[] = [
  {
    type: "landslide",
    districtName: "Idukki",
    severity: 4,
    sourceType: "news",
    status: "confirmed",
    reportedAt: "2026-08-01T06:30:00+05:30",
    description: "Landslide reported in the Vagamon hill station area, blocking a stretch of local road.",
    sourceUrl: "https://example.com/news/vagamon-landslide-2026-08-01",
    location: { kind: "given", lat: 9.686, lon: 76.905 },
  },
  {
    type: "landslide",
    districtName: "Kottayam",
    severity: 3,
    sourceType: "news",
    status: "confirmed",
    reportedAt: "2026-08-01T07:15:00+05:30",
    description: "Landslide near Poonjar affecting access roads in the Meenachil taluk.",
    sourceUrl: "https://example.com/news/poonjar-landslide-2026-08-01",
    location: { kind: "geocode", query: "Poonjar, Kottayam, Kerala, India" },
  },
  {
    type: "landslide",
    districtName: "Idukki",
    severity: 5,
    sourceType: "official",
    status: "confirmed",
    reportedAt: "2026-08-01T08:00:00+05:30",
    description: "Landslide on NH near Machiplavu, close to Adimali, disrupting traffic on the national highway.",
    sourceUrl: "https://example.com/news/machiplavu-adimali-nh-landslide-2026-08-01",
    location: { kind: "geocode", query: "Machiplavu, Adimali, Idukki, Kerala, India" },
  },
  {
    type: "flood",
    districtName: "Kottayam",
    severity: 3,
    sourceType: "volunteer",
    status: "unconfirmed",
    reportedAt: "2026-08-01T09:00:00+05:30",
    description: "Causeway at Mundakayam submerged due to rising water levels, cutting off local access.",
    sourceUrl: "https://example.com/news/mundakayam-causeway-2026-08-01",
    location: { kind: "geocode", query: "Mundakayam, Kottayam, Kerala, India" },
  },
  {
    type: "flood",
    districtName: "Kottayam",
    severity: 3,
    sourceType: "volunteer",
    status: "unconfirmed",
    reportedAt: "2026-08-01T09:30:00+05:30",
    description: "Causeway at Koottickal submerged, residents advised to avoid the route.",
    sourceUrl: "https://example.com/news/koottickal-causeway-2026-08-01",
    location: { kind: "geocode", query: "Koottickal, Kottayam, Kerala, India" },
  },
];

async function main() {
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) {
    throw new Error("DATABASE_URL environment variable is required");
  }

  const client = new Client({ connectionString });
  await client.connect();

  try {
    const districtIds = new Map<string, string>();

    for (const district of districts) {
      const { rows } = await client.query(
        `insert into districts (name, current_alert_level, control_room_phone)
         values ($1, $2, $3)
         on conflict (name) do update
           set current_alert_level = excluded.current_alert_level,
               control_room_phone = excluded.control_room_phone
         returning id`,
        [district.name, district.currentAlertLevel, district.controlRoomPhone]
      );
      districtIds.set(district.name, rows[0].id);
      console.log(`Upserted district "${district.name}" -> ${rows[0].id}`);
    }

    for (const incident of incidents) {
      const coords =
        incident.location.kind === "given"
          ? { lat: incident.location.lat, lon: incident.location.lon }
          : await geocode(incident.location.query);

      const districtId = districtIds.get(incident.districtName);
      if (!districtId) {
        throw new Error(`Unknown district "${incident.districtName}" for incident seed`);
      }

      await client.query(
        `insert into incidents
           (type, location, district_id, severity, source_type, status, reported_at, description, source_url)
         values
           ($1, ST_SetSRID(ST_MakePoint($2, $3), 4326), $4, $5, $6, $7, $8, $9, $10)`,
        [
          incident.type,
          coords.lon,
          coords.lat,
          districtId,
          incident.severity,
          incident.sourceType,
          incident.status,
          incident.reportedAt,
          incident.description,
          incident.sourceUrl,
        ]
      );
      console.log(
        `Inserted ${incident.type} incident (${incident.districtName}) at [${coords.lat}, ${coords.lon}]`
      );
    }

    console.log("Seed complete.");
  } finally {
    await client.end();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
