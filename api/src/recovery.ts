import type { Deps } from './env'

// Recovery thresholds (Phase C item 3). Every value has a default that keeps
// the behaviour from before they were configurable, and a clamp so a typo in
// an environment variable cannot disable recovery or make it reckless.
//
//   RUN_STALE_SECONDS    no heartbeat and no lock for this long: the cron resumes the run (default 60)
//   RUN_ABANDON_SECONDS  no heartbeat for this long: the run is failed as abandoned (default 1800)
//   RUN_MAX_WALL_SECONDS default wall-clock budget of a run that does not set its own (default 1800);
//                        a run's own budget.max_wall_seconds wins, and 0 there means no cap.
export type Recovery = { staleMs: number; abandonMs: number; maxWallSeconds: number }

const num = (raw: string | undefined, fallback: number, min: number, max: number): number => {
  if (raw === undefined || raw.trim() === '') return fallback
  const n = Number(raw)
  return Number.isFinite(n) ? Math.min(max, Math.max(min, Math.floor(n))) : fallback
}

export function recoveryConfig(d: Deps): Recovery {
  const stale = num(d.env.RUN_STALE_SECONDS, 60, 15, 3600)
  const abandon = num(d.env.RUN_ABANDON_SECONDS, 1800, 60, 86400)
  return { staleMs: stale * 1000, abandonMs: Math.max(abandon, stale * 2) * 1000, maxWallSeconds: num(d.env.RUN_MAX_WALL_SECONDS, 1800, 60, 86400) }
}
