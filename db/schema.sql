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
