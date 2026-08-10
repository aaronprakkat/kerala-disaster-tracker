/**
 * Seed script for CWC (Central Water Commission) gauge stations across
 * Kerala.
 *
 * Started as 6 hand-picked stations; extended here to the full real
 * "Base"-type station set found via the bulk layer-station-geo endpoint
 * (GET /iam/api/layer-station-geo/specification/?specification=... with a
 * {where:{expression:{fieldName:"layerStationStationCode.floodForecastStaticStationCode.type",
 * operator:"eq",value:"Base"}}} filter — 1,385 stations nationwide). Those
 * were bbox-filtered to a rough Kerala rectangle (lat 8.2-12.8, lon
 * 74.8-77.5, 78 candidates) as a cheap first pass only — the real filter is
 * the district-resolution chain below, run for every candidate: 43 resolved
 * to one of Kerala's 14 real districts, 35 were discarded as genuine Tamil
 * Nadu/Karnataka border stations the bbox rectangle also caught (Coimbatore,
 * Nilgiris, Kodagu, Mysore, Mandya, Kanyakumari, Theni, Tirunelveli,
 * Dakshina Kannada, Chamarajanagara, Ramanagar).
 *
 * Of the 43 real Kerala stations, 3 have no resolvable river
 * (streamLocalriverId resolves to a station with no river name at all) and
 * can't be matched to any route crossing — explicitly skipped, not seeded,
 * see SKIPPED_NO_RIVER below. The remaining 40 are STATIONS. 2 of those 40
 * were recovered from CWC's own legacy district names — their master data
 * still has some tahsils pointing at pre-1956 Madras Presidency district
 * names rather than modern Kerala ones ("PALGHAT" instead of Palakkad,
 * "Trichur" instead of Thrissur) — see LEGACY_DISTRICT_ALIASES; stored under
 * the real modern name, never the legacy one.
 *
 * 5 of the 40 are the same real stations as 5 of the original 6
 * (016/015/017/014/020-SWRDKOCHI — all "Base" type; 018-SWRDKOCHI is "Level"
 * type, outside this pull, already seeded separately). Re-seeding them here
 * is a harmless refresh via the same on-conflict upsert already in place,
 * not a duplicate row.
 *
 * Every value stored is fetched live from ffs.india-water.gov.in, not
 * hardcoded — the only things hardcoded below are the station codes
 * themselves (verified against the bulk endpoint, then individually
 * confirmed through the resolution chain).
 *
 * The metadata isn't available from a single call. Resolving it took
 * reverse-engineering the site's Angular bundle for the real endpoint names
 * (none of this is documented):
 *   - GET /iam/api/layer-station/{code}             -> name, lat/lon,
 *       streamLocalriverId, tahsilId (NOT warning/danger/HFL levels,
 *       despite that being the obvious guess)
 *   - GET /iam/api/flood-forecast-static/{code}      -> warningLevel,
 *       dangerLevel, highestFlowLevel, highestFlowLevelDate
 *   - GET /iam/api/master-basin-localriver/{id}      -> river name, from
 *       layer-station's streamLocalriverId
 *   - GET /iam/api/master-tahsil/{id}                -> districtId, from
 *       layer-station's tahsilId
 *   - GET /iam/api/layer-district/{id}               -> district name
 *
 * "basin" (the larger river system above the named river, e.g. a
 * subtributary/tributary hierarchy) is deliberately left null: the API
 * exposes master-basin-subsubtributary/subtributary/tributary endpoints for
 * this, but the whole chain resolves to the placeholder name "-" (CWC
 * hasn't populated it), so there's no real value to store.
 *
 * Usage:
 *   DATABASE_URL="postgres://..." npx tsx db/seed-cwc-stations.ts
 */

import "dotenv/config";
import { Client } from "pg";

const API_BASE = "https://ffs.india-water.gov.in/iam/api";
const REQUEST_DELAY_MS = 400;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// Manually verified against the site's network requests, then confirmed via
// the district-resolution chain below — see the module comment for how this
// list was derived. expectedRiver is only used to eyeball the API's own
// answer against, in the log output below; it's never written to the
// database.
const STATIONS: { code: string; expectedRiver: string }[] = [
  { code: "001-SWRDKOCHI", expectedRiver: "Payaswani" }, // ERINJIPUZHA, Kasaragod
  { code: "002-SWRDKOCHI", expectedRiver: "Valapatnam" }, // PERUMANNU, Kannur
  { code: "004-SWRDKOCHI", expectedRiver: "Kuttyadi" }, // KUTTYADI, Kozhikode
  { code: "005-SWRDKOCHI", expectedRiver: "Chaliyar" }, // KUNIYIL, Malappuram
  { code: "006-SWRDKOCHI", expectedRiver: "Kadalundi" }, // KARATHODU, Malappuram
  { code: "007-SWRDKOCHI", expectedRiver: "Pulanthodu" }, // PULAMANTHOLE, Palakkad
  { code: "009-SWRDKOCHI", expectedRiver: "Kannadipuzha" }, // PUDUR, Palakkad
  { code: "010-SWRDKOCHI", expectedRiver: "Bharathapuzha" }, // MANKARA, Palakkad
  { code: "011-SWRDKOCHI", expectedRiver: "Chalakudy" }, // ARANGALI, Thrissur
  { code: "013-SWRDKOCHI", expectedRiver: "Kaliyar" }, // KALAMPUR, Ernakulam
  { code: "014-SWRDKOCHI", expectedRiver: "Muvattupuzha" }, // RAMAMANGALAM, Ernakulam
  { code: "015-SWRDKOCHI", expectedRiver: "Meenachil" }, // KIDANGOOR, Kottayam
  { code: "016-SWRDKOCHI", expectedRiver: "Periyar" }, // VANDIPERIYAR, Idukki
  { code: "017-SWRDKOCHI", expectedRiver: "Manimala" }, // KALLOOPPARA, Pathanamthitta
  { code: "019-SWRDKOCHI", expectedRiver: "Kallada" }, // PATTAZHY, Kollam
  { code: "020-SWRDKOCHI", expectedRiver: "Achankovil" }, // THUMPAMON, Pathanamthitta
  { code: "021-SWRDKOCHI", expectedRiver: "Vamanapuram" }, // AYILAM, Thiruvananthapuram
  { code: "024-SWRDKOCHI", expectedRiver: "Kudhirapuzha" }, // CHAKKALAKUTH, Malappuram
  { code: "025-SWRDKOCHI", expectedRiver: "Chaliyar" }, // PERUVAMPADAM, Malappuram
  { code: "026-SWRDKOCHI", expectedRiver: "Chandragiri" }, // POOKKAYAM, Kasaragod
  { code: "027-SWRDKOCHI", expectedRiver: "Iruvazhinjipuzha" }, // THOTTATHINKADAVU, Kozhikode
  { code: "028-SWRDKOCHI", expectedRiver: "Meenachil" }, // KALATHUKADAVU, Kottayam
  { code: "029-SWRDKOCHI", expectedRiver: "Gayatri" }, // KONDAZHY, Thrissur (legacy "Trichur")
  { code: "030-SWRDKOCHI", expectedRiver: "Keecheri" }, // KOTTAPURAM, Thrissur
  { code: "032-SWRDKOCHI", expectedRiver: "Manimala" }, // MANIKAL, Kottayam
  { code: "033-SWRDKOCHI", expectedRiver: "Karuvannur" }, // PALAKADAVU, Thrissur
  { code: "034-SWRDKOCHI", expectedRiver: "Kothamangalam" }, // PALLIPPADY, Ernakulam
  { code: "035-SWRDKOCHI", expectedRiver: "Manimala" }, // PULLAKKAYAR, Kottayam
  { code: "036-SWRDKOCHI", expectedRiver: "Ithikkara" }, // ARKKANNUR, Kollam
  { code: "037-SWRDKOCHI", expectedRiver: "Neyyar" }, // ARUVIPURAM, Thiruvananthapuram
  { code: "038-SWRDKOCHI", expectedRiver: "Pamba" }, // MADAMON, Pathanamthitta
  { code: "039-SWRDKOCHI", expectedRiver: "Kallada" }, // NELLIPPALLI, Kollam
  { code: "041cdbng", expectedRiver: "Shiriya" }, // ADKASTHALA, Kasaragod
  { code: "042-SWRDKOCHI", expectedRiver: "Karamana" }, // VELLAIKADAVU, Thiruvananthapuram
  { code: "050-CDBNG-T", expectedRiver: "Kabini" }, // MANANTHAVADY, Wayanad
  { code: "051-CDBNG-T", expectedRiver: "Kabini" }, // VYTHIRI, Wayanad
  { code: "40- SRDCBE", expectedRiver: "Bhavani" }, // KOTTATHARA, Palakkad (legacy "PALGHAT")
  { code: "ACHENCOIL", expectedRiver: "Achencoil" }, // Achencoil, Kollam
  { code: "ARIANKAVU", expectedRiver: "Kallada" }, // Ariankavu, Kollam
  { code: "CW1PAR000963", expectedRiver: "Thodupuzha" }, // OLAMATTOM, Idukki
];

// Real survivors from the same bbox + district-resolution pass, but with no
// resolvable river (streamLocalriverId resolves to a station with name "-")
// — can't be matched to any route crossing, so deliberately not seeded.
// Logged at the top of every run rather than silently dropped.
const SKIPPED_NO_RIVER: { code: string; name: string }[] = [
  { code: "CHAMPAKULAM", name: "CHAMPAKULAM" },
  { code: "MALAPUARAM_CS", name: "MALAPPUARAM CIVIL STATION" },
  { code: "VIDYANAGAR", name: "VIDYA NAGAR" },
];

// CWC's own master data still has some tahsils pointing at pre-1956 Madras
// Presidency district names instead of the modern Kerala district — applied
// only when the raw resolved name actually matches one of these, so the
// recovery is auditable (logged below) rather than a silent rewrite.
const LEGACY_DISTRICT_ALIASES: Record<string, string> = {
  PALGHAT: "Palakkad",
  TRICHUR: "Thrissur",
  ALLEPPEY: "Alappuzha",
  QUILON: "Kollam",
  CALICUT: "Kozhikode",
  CANNANORE: "Kannur",
  TRIVANDRUM: "Thiruvananthapuram",
};

interface LayerStationDto {
  stationCode: string;
  name: string;
  lat: number;
  lon: number;
  streamLocalriverId: number | null;
  tahsilId: number | null;
}

interface FloodForecastStaticDto {
  warningLevel: number | null;
  dangerLevel: number | null;
  highestFlowLevel: number | null;
  highestFlowLevelDate: string | null;
}

interface MasterBasinLocalriverDto {
  name: string;
}

interface MasterTahsilDto {
  districtId: number;
}

interface LayerDistrictDto {
  name: string;
}

async function fetchJson<T>(path: string): Promise<T> {
  const url = `${API_BASE}/${path}`;
  const res = await fetch(url, { headers: { Accept: "application/json" } });
  if (!res.ok) {
    throw new Error(`GET ${url} failed: ${res.status} ${res.statusText}`);
  }
  return res.json() as Promise<T>;
}

// streamLocalriverId/tahsilId can repeat across stations in the same basin;
// avoid re-fetching the same lookup twice in one run.
const riverNameCache = new Map<number, string>();
const districtNameCache = new Map<number, string | null>();

async function resolveRiverName(streamLocalriverId: number | null): Promise<string | null> {
  if (streamLocalriverId == null) return null;
  const cached = riverNameCache.get(streamLocalriverId);
  if (cached) return cached;
  const dto = await fetchJson<MasterBasinLocalriverDto>(`master-basin-localriver/${streamLocalriverId}`);
  await sleep(REQUEST_DELAY_MS);
  riverNameCache.set(streamLocalriverId, dto.name);
  return dto.name;
}

async function resolveDistrictName(tahsilId: number | null): Promise<string | null> {
  if (tahsilId == null) return null;
  if (districtNameCache.has(tahsilId)) return districtNameCache.get(tahsilId) ?? null;

  const tahsil = await fetchJson<MasterTahsilDto>(`master-tahsil/${tahsilId}`);
  await sleep(REQUEST_DELAY_MS);
  let districtName: string | null = null;
  if (tahsil.districtId != null) {
    const district = await fetchJson<LayerDistrictDto>(`layer-district/${tahsil.districtId}`);
    await sleep(REQUEST_DELAY_MS);
    districtName = district.name;
    const legacy = LEGACY_DISTRICT_ALIASES[districtName.toUpperCase()];
    if (legacy) {
      console.log(`  (district "${districtName}" is a legacy name — storing as "${legacy}")`);
      districtName = legacy;
    }
  }
  districtNameCache.set(tahsilId, districtName);
  return districtName;
}

async function main() {
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) {
    throw new Error("DATABASE_URL environment variable is required");
  }

  if (SKIPPED_NO_RIVER.length > 0) {
    console.log(`Skipping ${SKIPPED_NO_RIVER.length} station(s) with no resolvable river (not seeded):`);
    for (const s of SKIPPED_NO_RIVER) console.log(`  ${s.code}  "${s.name}"`);
    console.log();
  }

  const client = new Client({ connectionString });
  await client.connect();

  try {
    for (const station of STATIONS) {
      const layerStation = await fetchJson<LayerStationDto>(`layer-station/${encodeURIComponent(station.code)}`);
      await sleep(REQUEST_DELAY_MS);
      const floodStatic = await fetchJson<FloodForecastStaticDto>(
        `flood-forecast-static/${encodeURIComponent(station.code)}`
      );
      await sleep(REQUEST_DELAY_MS);

      const riverName = await resolveRiverName(layerStation.streamLocalriverId);
      const districtName = await resolveDistrictName(layerStation.tahsilId);

      console.log(
        `${station.code}  "${layerStation.name}"  river=${riverName ?? "(unresolved)"} ` +
          `(expected "${station.expectedRiver}")  district=${districtName ?? "(unresolved)"}  ` +
          `lat=${layerStation.lat} lon=${layerStation.lon}  ` +
          `WL=${floodStatic.warningLevel} DL=${floodStatic.dangerLevel} ` +
          `HFL=${floodStatic.highestFlowLevel} (${floodStatic.highestFlowLevelDate ?? "no date"})`
      );

      await client.query(
        `insert into cwc_gauge_stations
           (station_code, river_name, station_name, district, basin, latitude, longitude,
            warning_level, danger_level, highest_flood_level, hfl_date, metadata_fetched_at)
         values ($1, $2, $3, $4, null, $5, $6, $7, $8, $9, $10, now())
         on conflict (station_code) do update set
           river_name = excluded.river_name,
           station_name = excluded.station_name,
           district = excluded.district,
           latitude = excluded.latitude,
           longitude = excluded.longitude,
           warning_level = excluded.warning_level,
           danger_level = excluded.danger_level,
           highest_flood_level = excluded.highest_flood_level,
           hfl_date = excluded.hfl_date,
           metadata_fetched_at = now()`,
        [
          station.code,
          riverName,
          layerStation.name,
          districtName,
          layerStation.lat,
          layerStation.lon,
          floodStatic.warningLevel,
          floodStatic.dangerLevel,
          floodStatic.highestFlowLevel,
          floodStatic.highestFlowLevelDate,
        ]
      );
    }

    console.log(`\nSeeded ${STATIONS.length} CWC gauge station(s).`);
  } finally {
    await client.end();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
