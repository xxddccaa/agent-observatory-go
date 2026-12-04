// Public liveness/readiness probes. They opt out of the global 401 handler and
// therefore never turn a health failure into an authentication redirect.
import { get } from "./client";

export type HealthState = "ok" | "degraded";
export type ComponentState = "up" | "down" | "stale" | "degraded";
export type HealthComponentName =
  | "sqlite"
  | "indexer";

export interface LiveHealth {
  status: "ok";
  version: string;
}

export interface HealthComponent {
  status: ComponentState;
  message?: string | null;
  last_seen_at?: string | null;
}

export interface ReadyHealth {
  status: HealthState;
  version: string;
  environment: string;
  components: Partial<Record<HealthComponentName, HealthComponent>>;
  recovery_actions: string[];
}

/** Compatibility alias used by existing views. */
export type Health = ReadyHealth;

export function getLiveHealth(): Promise<LiveHealth> {
  return get<LiveHealth>("/api/health/live");
}

export function getReadyHealth(): Promise<ReadyHealth> {
  return get<ReadyHealth>("/api/health/ready");
}

export function getHealth(): Promise<ReadyHealth> {
  return getReadyHealth();
}

export interface Meta {
  app: string;
  version: string;
  data_dir_hash: string;
  collection_mode: "personal" | "all-users";
  run_uid: number | null;
  run_user: string;
}

export function getMeta(): Promise<Meta> {
  return get<Meta>("/api/meta");
}
