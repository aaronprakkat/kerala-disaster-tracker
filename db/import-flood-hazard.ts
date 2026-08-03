/**
 * One-time ingestion of the JRC/Copernicus GloFAS global river flood hazard
 * map (100-year return period, reclassified depth) for Idukki + Kottayam.
 *
 * Pipeline:
 *   1. gdalwarp -te <bbox> the two remote reclass tiles (read via /vsicurl/,
 *      no full download) that cover the combined district bbox.
 *   2. gdal raster polygonize the clipped result -> raw depth_class polygons.
 *   3. Load those raw polygons into a staging table.
 *   4. ST_Intersection against the real Idukki+Kottayam district union, so
 *      nothing outside the actual district shapes (only the rectangular
 *      bbox) ends up stored — insert the trimmed result into
 *      flood_hazard_zones, then drop the staging table.
 *
 * Source: https://jeodpp.jrc.ec.europa.eu/ftp/jrc-opendata/CEMS-GLOFAS/flood_hazard/
 * depth_class: 1 = <1m, 2 = 1-3m, 3 = 3-10m, 4 = >=10m (per source README).
 *
 * Requires GDAL (gdalwarp + the unified `gdal` CLI's `raster polygonize`
 * subcommand, GDAL >= 3.9) on PATH, or set GDALWARP_BIN / GDAL_BIN to the
 * full binary paths.
 *
 * Usage:
 *   DATABASE_URL="postgres://..." npx tsx db/import-flood-hazard.ts
 */

import "dotenv/config";
import { execFileSync } from "node:child_process";
import { readFileSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { Client } from "pg";

const GDALWARP_BIN = process.env.GDALWARP_BIN || "gdalwarp";
const GDAL_BIN = process.env.GDAL_BIN || "gdal";

const TARGET_DISTRICTS = ["Idukki", "Kottayam"];

const FLOOD_HAZARD_BASE_URL =
  "https://jeodpp.jrc.ec.europa.eu/ftp/jrc-opendata/CEMS-GLOFAS/flood_hazard/RP100";
// The 10x10 degree tiles covering Kerala's Idukki+Kottayam bbox — confirmed
// via the source's own tile_extents.geojson, not guessed from the naming
// scheme (the bbox straddles the N10/N20 grid line, so both are needed).
const RECLASS_TILES = [
  `${FLOOD_HAZARD_BASE_URL}/ID185_N20_E70_RP100_depth_reclass.tif`,
  `${FLOOD_HAZARD_BASE_URL}/ID186_N10_E70_RP100_depth_reclass.tif`,
];

interface GeoJSONFeature {
  type: "Feature";
  properties: { depth_class: number };
  geometry: { type: string; coordinates: unknown };
}

async function main() {
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) {
    throw new Error("DATABASE_URL environment variable is required");
  }

  const client = new Client({ connectionString });
  await client.connect();

  const workDir = mkdtempSync(join(tmpdir(), "flood-hazard-"));
  const clippedTif = join(workDir, "clipped_reclass.tif");
  const polygonsGeoJSON = join(workDir, "polygons.geojson");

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

    console.log("Clipping remote reclass tiles via gdalwarp (/vsicurl/, no full download)...");
    execFileSync(
      GDALWARP_BIN,
      [
        "-te",
        String(bbox.min_lng),
        String(bbox.min_lat),
        String(bbox.max_lng),
        String(bbox.max_lat),
        "-t_srs",
        "EPSG:4326",
        ...RECLASS_TILES.map((url) => `/vsicurl/${url}`),
        clippedTif,
        "-overwrite",
      ],
      { stdio: "inherit" }
    );

    console.log("Polygonizing clipped raster (excluding NoData=255)...");
    execFileSync(
      GDAL_BIN,
      [
        "raster",
        "polygonize",
        "--attribute-name",
        "depth_class",
        "--overwrite",
        clippedTif,
        polygonsGeoJSON,
      ],
      { stdio: "inherit" }
    );

    const geojson = JSON.parse(readFileSync(polygonsGeoJSON, "utf-8")) as {
      features: GeoJSONFeature[];
    };
    console.log(`Polygonize produced ${geojson.features.length} raw polygon(s).`);

    await client.query("drop table if exists flood_hazard_zones_staging");
    await client.query(
      `create table flood_hazard_zones_staging (
         depth_class integer not null,
         geometry geometry(Polygon, 4326) not null
       )`
    );

    // Batched via unnest() rather than one INSERT per feature — with 17k+
    // polygons, per-row round trips to a remote Postgres instance would take
    // well over an hour; batches of 1000 cut that to a couple of seconds.
    const BATCH_SIZE = 1000;
    let inserted = 0;
    for (let i = 0; i < geojson.features.length; i += BATCH_SIZE) {
      const batch = geojson.features.slice(i, i + BATCH_SIZE);
      const classes = batch.map((f) => f.properties.depth_class);
      const geomStrings = batch.map((f) => JSON.stringify(f.geometry));

      await client.query(
        `insert into flood_hazard_zones_staging (depth_class, geometry)
         select depth_class, ST_SetSRID(ST_GeomFromGeoJSON(geom_json), 4326)
         from unnest($1::int[], $2::text[]) as t(depth_class, geom_json)`,
        [classes, geomStrings]
      );
      inserted += batch.length;
      console.log(`  staged ${inserted}/${geojson.features.length}...`);
    }

    const rawAreaResult = await client.query(
      `select ST_Area(ST_Union(geometry)::geography) as area_m2 from flood_hazard_zones_staging`
    );
    const rawAreaKm2 = rawAreaResult.rows[0].area_m2 / 1_000_000;
    console.log(`Raw (bbox-clipped) area before trim: ${rawAreaKm2.toFixed(2)} km^2`);

    console.log("Trimming to the real Idukki+Kottayam district shapes via ST_Intersection...");
    await client.query("delete from flood_hazard_zones");
    const trimmedResult = await client.query(
      `with district_union as (
         select ST_Union(boundary) as geom from districts where name = any($1)
       ),
       trimmed as (
         select
           s.depth_class,
           (ST_Dump(ST_Intersection(s.geometry, d.geom))).geom as geom
         from flood_hazard_zones_staging s, district_union d
         where ST_Intersects(s.geometry, d.geom)
       )
       insert into flood_hazard_zones (depth_class, geometry)
       select depth_class, ST_Multi(geom)
       from trimmed
       where ST_Area(geom::geography) > 0
       returning id`,
      [TARGET_DISTRICTS]
    );
    console.log(`Inserted ${trimmedResult.rowCount} trimmed polygon(s) into flood_hazard_zones.`);

    const trimmedAreaResult = await client.query(
      `select ST_Area(ST_Union(geometry)::geography) as area_m2 from flood_hazard_zones`
    );
    const trimmedAreaKm2 = trimmedAreaResult.rows[0].area_m2 / 1_000_000;
    console.log(`Trimmed (real district shapes) area after trim: ${trimmedAreaKm2.toFixed(2)} km^2`);
    console.log(
      `Area reduction from trim: ${(rawAreaKm2 - trimmedAreaKm2).toFixed(2)} km^2 ` +
        `(${(((rawAreaKm2 - trimmedAreaKm2) / rawAreaKm2) * 100).toFixed(1)}%)`
    );

    await client.query("drop table if exists flood_hazard_zones_staging");

    const finalCount = await client.query("select count(*) from flood_hazard_zones");
    console.log(`Final flood_hazard_zones row count: ${finalCount.rows[0].count}`);
  } finally {
    rmSync(workDir, { recursive: true, force: true });
    await client.end();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
