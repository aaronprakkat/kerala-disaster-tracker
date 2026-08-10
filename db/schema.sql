-- Kerala Disaster Tracker — Neon Postgres schema
-- Enables PostGIS and defines districts + incidents tables.

create extension if not exists postgis;

create type alert_level as enum ('green', 'yellow', 'orange', 'red');
create type incident_type as enum ('landslide', 'flood', 'road_block', 'building_collapse', 'other');
create type source_type as enum ('official', 'news', 'social_media', 'volunteer', 'other');
create type incident_status as enum ('unconfirmed', 'confirmed', 'resolved', 'false_report');

create table if not exists districts (
    id                   uuid primary key default gen_random_uuid(),
    name                 text not null unique,
    boundary             geometry(MultiPolygon, 4326),
    current_alert_level  alert_level not null default 'green',
    control_room_phone   text,
    created_at           timestamptz not null default now(),
    updated_at           timestamptz not null default now()
);

create index if not exists districts_boundary_gix on districts using gist (boundary);

create table if not exists incidents (
    id             uuid primary key default gen_random_uuid(),
    type           incident_type not null,
    location       geometry(Point, 4326) not null,
    district_id    uuid references districts(id) on delete set null,
    severity       smallint not null check (severity between 1 and 5),
    source_type    source_type not null,
    status         incident_status not null default 'unconfirmed',
    reported_at    timestamptz not null default now(),
    confirmed_at   timestamptz,
    description    text,
    source_url     text,
    created_at     timestamptz not null default now(),
    updated_at     timestamptz not null default now()
);

create index if not exists incidents_location_gix on incidents using gist (location);
create index if not exists incidents_district_id_idx on incidents (district_id);
create index if not exists incidents_reported_at_idx on incidents (reported_at desc);

create table if not exists route_cache (
    id           uuid primary key default gen_random_uuid(),
    origin_lat   double precision not null,
    origin_lng   double precision not null,
    dest_lat     double precision not null,
    dest_lng     double precision not null,
    geometry     geometry(LineString, 4326) not null,
    distance_m   double precision not null,
    duration_s   double precision not null,
    fetched_at   timestamptz not null default now()
);

-- Rounding to ~4 decimal places (~11m precision) lets near-identical repeat
-- queries hit the cache instead of re-fetching from OSRM.
create unique index if not exists route_cache_coords_idx on route_cache (
    round(origin_lat::numeric, 4),
    round(origin_lng::numeric, 4),
    round(dest_lat::numeric, 4),
    round(dest_lng::numeric, 4)
);

create index if not exists route_cache_geometry_gix on route_cache using gist (geometry);

create table if not exists geocode_cache (
    place_name  text primary key,
    lat         double precision not null,
    lng         double precision not null,
    cached_at   timestamptz not null default now()
);

-- Sourced once from Overpass (OSM waterway=river ways) via
-- db/fetch-rivers.ts, not fetched live by the app.
create table if not exists rivers (
    id           uuid primary key default gen_random_uuid(),
    name         text,
    geometry     geometry(MultiLineString, 4326) not null,
    district_id  uuid references districts(id) on delete set null,
    created_at   timestamptz not null default now()
);

create index if not exists rivers_geometry_gix on rivers using gist (geometry);
create index if not exists rivers_district_id_idx on rivers (district_id);

-- Seeded demo data via db/seed-dams.ts (Nominatim-geocoded, not a live feed).
-- status/status_updated_at exist so a real KSEB feed could update them later
-- without a schema change; until then every row stays 'normal'.
create table if not exists dams (
    id                  uuid primary key default gen_random_uuid(),
    name                text not null,
    location            geometry(Point, 4326) not null,
    district_id         uuid references districts(id) on delete set null,
    linked_river_name   text,
    status              text not null default 'normal',
    status_updated_at   timestamptz not null default now()
);

create index if not exists dams_location_gix on dams using gist (location);
create index if not exists dams_district_id_idx on dams (district_id);

-- Sourced once from JRC/Copernicus GloFAS global river flood hazard maps
-- (100-year return period, reclassified depth), polygonized via GDAL and
-- trimmed to the real Idukki+Kottayam district shapes — not fetched live.
-- depth_class: 1 = <1m, 2 = 1-3m, 3 = 3-10m, 4 = >=10m (per source README).
create table if not exists flood_hazard_zones (
    id           uuid primary key default gen_random_uuid(),
    depth_class  integer not null check (depth_class between 1 and 4),
    geometry     geometry(MultiPolygon, 4326) not null,
    created_at   timestamptz not null default now()
);

create index if not exists flood_hazard_zones_geometry_gix on flood_hazard_zones using gist (geometry);
create index if not exists flood_hazard_zones_depth_class_idx on flood_hazard_zones (depth_class);

-- Cached Open-Meteo GloFAS river discharge trend, one row per river per
-- calendar day. Fetched at most once daily (see src/lib/river-discharge.ts)
-- so a route-check never calls Open-Meteo directly. discharge/min/max are
-- today's reading (min/max are the ensemble spread, used for the
-- uncertainty tier); baseline_discharge is the trailing 7-day mean of the
-- days before today, computed from the same API response.
create table if not exists river_discharge_cache (
    id                  uuid primary key default gen_random_uuid(),
    river_id            uuid not null references rivers(id) on delete cascade,
    query_date          date not null,
    query_lat           double precision not null,
    query_lng           double precision not null,
    discharge           double precision not null,
    discharge_min       double precision not null,
    discharge_max       double precision not null,
    baseline_discharge  double precision not null,
    fetched_at          timestamptz not null default now()
);

create unique index if not exists river_discharge_cache_river_date_idx
    on river_discharge_cache (river_id, query_date);

-- Live CWC (Central Water Commission) river gauge network, via
-- ffs.india-water.gov.in — measured readings from physical gauges, not a
-- hydrological model. Kept as its own higher-trust category rather than
-- merged into river_discharge_cache (that table is GloFAS model output).
-- Seeded once via db/seed-cwc-stations.ts; WL/DL/HFL come from the API's
-- flood-forecast-static endpoint, not the layer-station endpoint, which
-- only carries name/location/relation IDs.
create table if not exists cwc_gauge_stations (
    station_code          text primary key,
    river_name            text,
    station_name          text not null,
    district              text,
    basin                 text,
    latitude               double precision not null,
    longitude              double precision not null,
    warning_level           double precision,
    danger_level            double precision,
    highest_flood_level     double precision,
    hfl_date                date,
    metadata_fetched_at     timestamptz not null default now()
);

-- One row per station per reading. reading_time is the gauge's own
-- dataTime from the API (when the measurement was taken), not our fetch
-- time — fetched_at tracks that separately so re-fetching the same
-- already-seen reading is a harmless no-op via the unique index below.
create table if not exists cwc_gauge_readings (
    id            uuid primary key default gen_random_uuid(),
    station_code  text not null references cwc_gauge_stations(station_code) on delete cascade,
    reading_time  timestamptz not null,
    water_level   double precision,
    rainfall_mm   double precision,
    fetched_at    timestamptz not null default now()
);

create unique index if not exists cwc_gauge_readings_station_time_idx
    on cwc_gauge_readings (station_code, reading_time);

-- Keep updated_at fresh on row changes.
create or replace function set_updated_at()
returns trigger as $$
begin
    new.updated_at = now();
    return new;
end;
$$ language plpgsql;

create trigger districts_set_updated_at
    before update on districts
    for each row execute function set_updated_at();

create trigger incidents_set_updated_at
    before update on incidents
    for each row execute function set_updated_at();
