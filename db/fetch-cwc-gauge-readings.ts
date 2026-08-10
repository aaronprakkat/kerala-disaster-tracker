/**
 * Hourly refresh of live CWC gauge readings (water level + rainfall) for
 * the 6 known stations, from ffs.india-water.gov.in.
 *
 * Not called live by the app; meant to run on a schedule (see
 * .github/workflows/refresh-cwc-gauges.yml), or manually:
 *
 *   DATABASE_URL="postgres://..." npx tsx db/fetch-cwc-gauge-readings.ts
 *
 * Endpoint shape (reverse-engineered from the site's Angular bundle, not
 * documented anywhere): GET /iam/api/new-entry-data/specification/sorted-page
 * takes a `specification` query param that's a URL-encoded JSON predicate
 * tree (`{fieldName, operator, value}` nodes combined via `where`/`and`),
 * and a `sort-criteria` param of `{sortOrderDtos:[{field, sortDirection}]}`.
 * The reading entity's primary key is composite ({stationCode, datatypeCode,
 * dataTime}), so filters address it as "id.stationCode" / "id.datatypeCode",
 * not the bare field names.
 *
 * CRITICAL: the API's dataTime values are in IST (UTC+5:30), unmarked (e.g.
 * "2026-08-05T14:00:00", no offset suffix). Confirmed by comparing a live
 * response's HTTP Date header (UTC) against its own dataTime, which was
 * ahead of UTC by ~3h45m — impossible for a "latest reading" unless the
 * timestamp is already in a +5:30 zone. Appending "+05:30" before parsing
 * is required; treating it as UTC or floating/local would silently shift
 * every reading by 5.5 hours.
 */

import "dotenv/config";
import { Client } from "pg";

const API_BASE = "https://ffs.india-water.gov.in/iam/api";
const IST_OFFSET = "+05:30";
const FETCH_TIMEOUT_MS = 10000;
// Between stations, not within a station's own HHS/MPS pair (those two
// still run concurrently) — the CWC backend has been observed going flaky
// under sustained request volume, and this script now covers 40+ stations
// instead of the original 6.
const STATION_DELAY_MS = 300;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

type DatatypeCode = "HHS" | "MPS";

interface NewEntryDataDto {
  id: { dataTime: string; datatypeCode: string; stationCode: string };
  dataValue: number | null;
}

interface Reading {
  readingTimeIso: string;
  value: number;
}

function buildSortedPageUrl(stationCode: string, datatypeCode: DatatypeCode): string {
  const specification = {
    where: {
      expression: { fieldName: "id.stationCode", operator: "eq", value: stationCode, valueIsRelationField: false },
    },
    and: {
      expression: { fieldName: "id.datatypeCode", operator: "eq", value: datatypeCode, valueIsRelationField: false },
    },
  };
  const sortCriteria = { sortOrderDtos: [{ field: "id.dataTime", sortDirection: "DESC" }] };

  return (
    `${API_BASE}/new-entry-data/specification/sorted-page` +
    `?sort-criteria=${encodeURIComponent(JSON.stringify(sortCriteria))}` +
    `&page-number=0&page-size=1` +
    `&specification=${encodeURIComponent(JSON.stringify(specification))}`
  );
}

async function fetchLatestReading(stationCode: string, datatypeCode: DatatypeCode): Promise<Reading | null> {
  const url = buildSortedPageUrl(stationCode, datatypeCode);
  const res = await fetch(url, {
    headers: { Accept: "application/json" },
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`GET ${url} failed: ${res.status} ${res.statusText}`);

  const rows = (await res.json()) as NewEntryDataDto[];
  if (rows.length === 0 || rows[0].dataValue == null) return null;

  return { readingTimeIso: `${rows[0].id.dataTime}${IST_OFFSET}`, value: rows[0].dataValue };
}

async function upsertReading(
  client: Client,
  stationCode: string,
  readingTimeIso: string,
  column: "water_level" | "rainfall_mm",
  value: number
): Promise<void> {
  await client.query(
    `insert into cwc_gauge_readings (station_code, reading_time, ${column}, fetched_at)
     values ($1, $2, $3, now())
     on conflict (station_code, reading_time) do update set
       ${column} = excluded.${column},
       fetched_at = now()`,
    [stationCode, readingTimeIso, value]
  );
}

async function main() {
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) {
    throw new Error("DATABASE_URL environment variable is required");
  }

  const client = new Client({ connectionString });
  await client.connect();

  let succeeded = 0;
  let errored = 0;

  try {
    // Station list comes from the DB, not a hardcoded array here — this
    // script's job is "refresh whatever stations exist," and duplicating
    // db/seed-cwc-stations.ts's own station list here would just be a
    // second list to keep in sync as the network grows further.
    const { rows } = await client.query<{ station_code: string }>(
      `select station_code from cwc_gauge_stations order by station_code`
    );
    const stationCodes = rows.map((r) => r.station_code);
    console.log(`Refreshing readings for ${stationCodes.length} station(s).\n`);

    for (const stationCode of stationCodes) {
      try {
        const [waterLevel, rainfall] = await Promise.all([
          fetchLatestReading(stationCode, "HHS"),
          fetchLatestReading(stationCode, "MPS"),
        ]);

        if (waterLevel) {
          await upsertReading(client, stationCode, waterLevel.readingTimeIso, "water_level", waterLevel.value);
        }
        if (rainfall) {
          await upsertReading(client, stationCode, rainfall.readingTimeIso, "rainfall_mm", rainfall.value);
        }

        console.log(
          `${stationCode}: water_level=${waterLevel ? `${waterLevel.value} @ ${waterLevel.readingTimeIso}` : "(none)"} ` +
            `rainfall_mm=${rainfall ? `${rainfall.value} @ ${rainfall.readingTimeIso}` : "(none)"}`
        );
        succeeded++;
      } catch (err) {
        console.error(`${stationCode}: FAILED — ${(err as Error).message}`);
        errored++;
      }
      await sleep(STATION_DELAY_MS);
    }

    console.log(`\n${succeeded} station(s) updated, ${errored} errored.`);
  } finally {
    await client.end();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
