-- Phase 2: resumable, fully-accounted discovery plans.
--
-- The query plan itself is stored in discovery_jobs.query_matrix (jsonb) with a
-- status per entry, so no new plan table is needed. This migration adds only
-- what the plan runner needs to be safe with more than one worker:
--
--   * a lease (owner + expiry) so two workers cannot advance one job at once,
--     and a stale worker cannot overwrite a newer worker's progress;
--   * the plan entry that produced each candidate, for coverage reporting.
--
-- Additive and safe to run more than once. No data is rewritten or deleted.

alter table discovery_jobs add column if not exists lease_owner text;
alter table discovery_jobs add column if not exists lease_until timestamptz;
alter table discovery_candidates add column if not exists query_id text;

-- the cron looks for idle paused jobs, oldest first
create index if not exists discovery_jobs_resume on discovery_jobs (status, updated_at) where status in ('paused', 'running');
