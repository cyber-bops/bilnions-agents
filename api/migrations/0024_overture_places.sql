-- Overture Maps places: public listings of Nigerian health businesses.
--
-- Reference data, shared by every workspace. It is not a contact list: a place
-- becomes a contact only when discovery saves it, with the place id kept in
-- contacts.place_id ('overture:<id>') so it is never saved twice.
--
-- Loaded once a month by .github/workflows/overture-places.yml, which runs
-- api/scripts/import-overture.py against the newest Overture release. Each run
-- replaces the previous release's rows; places that disappear from Overture are
-- removed. Overture places data: Overture Maps Foundation, CDLA Permissive 2.0.
--
-- Safe to run more than once.

create table if not exists places (
  id text primary key,                     -- Overture place id
  release text not null,                   -- Overture release that last listed it, e.g. 2026-11-18.0
  name text not null,
  category text not null,                  -- clinic | hospital | pharmacy | dentist | laboratory
  overture_category text,                  -- Overture's own category, kept for audit
  address text,
  locality text,
  region text,
  phone text,                              -- local format, 0XXXXXXXXXX
  phone2 text,
  email text,
  website text,
  socials jsonb not null default '[]',
  lat double precision not null,
  lng double precision not null,
  confidence real,                         -- Overture's listing confidence, 0 to 1
  updated_at timestamptz not null default now()
);
create index if not exists places_category_geo on places (category, lat, lng);
create index if not exists places_geo on places (lat, lng);

-- One row per import run, so the dashboard and operators can see when the
-- listings were last refreshed and how many changed.
create table if not exists places_imports (
  id bigserial primary key,
  source text not null default 'overture',
  release text not null,
  rows integer not null default 0,
  removed integer not null default 0,
  started_at timestamptz not null default now(),
  finished_at timestamptz,
  error text
);
create index if not exists places_imports_recent on places_imports (started_at desc);

-- When fill_missing_details last worked on a contact, so the next call starts
-- with the ones it has not tried yet.
alter table contacts add column if not exists filled_at timestamptz;
