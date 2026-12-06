-- Phase B: merchant discovery.
--
-- A discovery job is the durable record of one objective (e.g. "find dental
-- clinics in Lekki"). Candidates are persisted as soon as a source returns
-- them, before any model sees them, so an interrupted job never loses what it
-- already found. Field-level evidence is kept separately from the contact so
-- the contact record stays the canonical business record while provenance can
-- be retained, audited or pruned on its own schedule.
--
-- Safe to run more than once. Every row is workspace-scoped.

create table if not exists discovery_jobs (
  id bigserial primary key,
  workspace_id text not null references workspaces(id) on delete cascade,
  run_id bigint references runs(id) on delete set null,
  agent_kind text not null,
  objective text not null,
  area text not null,
  categories jsonb not null default '[]',
  status text not null default 'queued',          -- queued|running|paused|done|failed|cancelled
  query_matrix jsonb not null default '[]',
  cursor jsonb not null default '{}',
  stats jsonb not null default '{}',
  idempotency_key text,
  error text,
  started_at timestamptz,
  finished_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  expires_at timestamptz not null default (now() + interval '90 days')
);
create index if not exists discovery_jobs_ws_status on discovery_jobs (workspace_id, status, created_at desc);
create unique index if not exists discovery_jobs_idempotency on discovery_jobs (workspace_id, idempotency_key) where idempotency_key is not null;
create index if not exists discovery_jobs_expiry on discovery_jobs (expires_at);

-- Every raw result, persisted before enrichment or model involvement. A
-- candidate may be a duplicate of another candidate or of an existing contact;
-- `status` records that decision instead of deleting the evidence.
create table if not exists discovery_candidates (
  id bigserial primary key,
  workspace_id text not null references workspaces(id) on delete cascade,
  job_id bigint not null references discovery_jobs(id) on delete cascade,
  source text not null,                           -- osm|google|tavily|website|social|manual
  source_ref text,                                -- provider id, URL, or place id
  raw jsonb not null default '{}',
  name text,
  address text,
  area text,
  phone text,
  website text,
  email text,
  lat double precision,
  lng double precision,
  normalised_name text,
  normalised_domain text,
  normalised_phone text,
  dedupe_key text,
  contact_id bigint references contacts(id) on delete set null,
  status text not null default 'new',             -- new|duplicate|saved|rejected
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  expires_at timestamptz not null default (now() + interval '30 days')
);
create index if not exists discovery_candidates_job on discovery_candidates (job_id, status);
create index if not exists discovery_candidates_ws_dedupe on discovery_candidates (workspace_id, dedupe_key);
create unique index if not exists discovery_candidates_source_ref on discovery_candidates (job_id, source, source_ref) where source_ref is not null;
create index if not exists discovery_candidates_expiry on discovery_candidates (expires_at);

-- Normalised keys and verification state on the canonical contact. These are
-- nullable so existing rows stay valid. Status vocabulary is deliberately
-- explicit: a value is never "verified" just because a model found it.
alter table contacts add column if not exists normalised_name text;
alter table contacts add column if not exists normalised_domain text;
alter table contacts add column if not exists normalised_phone text;
alter table contacts add column if not exists email_status text;        -- unknown|found|syntax_valid|domain_verified|verified|bounced|invalid
alter table contacts add column if not exists email_confidence numeric(3,2);
alter table contacts add column if not exists email_verified_at timestamptz;
alter table contacts add column if not exists phone_status text;        -- unknown|found|syntax_valid|verified
alter table contacts add column if not exists website_status text;      -- unknown|found|reachable|verified
alter table contacts add column if not exists last_verified_at timestamptz;
alter table contacts add column if not exists discovery_job_id bigint references discovery_jobs(id) on delete set null;

create index if not exists contacts_ws_normalised_name on contacts (workspace_id, normalised_name) where normalised_name is not null;
create index if not exists contacts_ws_normalised_domain on contacts (workspace_id, normalised_domain) where normalised_domain is not null;
create index if not exists contacts_ws_normalised_phone on contacts (workspace_id, normalised_phone) where normalised_phone is not null;

-- One row per field value that supports a contact. `source` and `method` say
-- where it came from; `verified` is set only by a deterministic check, never by
-- the model's own confidence.
create table if not exists contact_evidence (
  id bigserial primary key,
  workspace_id text not null references workspaces(id) on delete cascade,
  contact_id bigint not null references contacts(id) on delete cascade,
  field text not null,                            -- business|email|phone|website|address
  value text not null,
  source text not null,                           -- osm|google|website|tavily|social|manual|import
  source_url text,
  method text,                                    -- listing|page_extract|search_snippet|model_inference
  confidence numeric(3,2) not null default 0.50,
  verified boolean not null default false,
  verified_at timestamptz,
  observed_at timestamptz not null default now(),
  expires_at timestamptz not null default (now() + interval '730 days')
);
create index if not exists contact_evidence_contact on contact_evidence (contact_id, field);
create index if not exists contact_evidence_ws on contact_evidence (workspace_id, observed_at desc);
create index if not exists contact_evidence_expiry on contact_evidence (expires_at);
