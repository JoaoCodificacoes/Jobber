import type { BackendStatus, ManualRole, PipelineStage, RoleLocalMeta } from "../types";

const KEY_STAGES = "jobber_stages_v1";
const KEY_META = "jobber_role_meta_v1";
const KEY_PASSED = "jobber_passed_v1";
const KEY_MANUAL = "jobber_manual_roles_v1";

export const DEFAULT_STAGES: PipelineStage[] = [
  { id: "interested", name: "Interested" },
  { id: "applied", name: "Applied" },
  { id: "oa", name: "Recruiter / OA" },
  { id: "onsite", name: "Technical / Final" },
  { id: "offer", name: "Offer" },
];

function readJson<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function writeJson<T>(key: string, value: T): void {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Ignore storage quota errors
  }
}

export function loadStages(): PipelineStage[] {
  const stored = readJson<PipelineStage[] | null>(KEY_STAGES, null);
  if (Array.isArray(stored) && stored.length >= 2) {
    return stored.filter((s) => s && typeof s.id === "string" && typeof s.name === "string");
  }
  return DEFAULT_STAGES;
}

export function saveStages(stages: PipelineStage[]): void {
  writeJson(KEY_STAGES, stages);
}

export function loadRoleMetaMap(): Record<string, RoleLocalMeta> {
  const stored = readJson<Record<string, RoleLocalMeta> | null>(KEY_META, null);
  return stored && typeof stored === "object" ? stored : {};
}

export function saveRoleMetaMap(map: Record<string, RoleLocalMeta>): void {
  writeJson(KEY_META, map);
}

export function loadPassedSet(): string[] {
  const stored = readJson<string[] | null>(KEY_PASSED, null);
  return Array.isArray(stored) ? stored.filter((x): x is string => typeof x === "string") : [];
}

export function savePassedSet(uids: string[]): void {
  writeJson(KEY_PASSED, uids);
}

export function loadManualRoles(): ManualRole[] {
  const stored = readJson<ManualRole[] | null>(KEY_MANUAL, null);
  return Array.isArray(stored) ? stored : [];
}

export function saveManualRoles(roles: ManualRole[]): void {
  writeJson(KEY_MANUAL, roles);
}

/**
 * Maps a UI pipeline stage ID to a valid Worker /applications status.
 */
export function stageIdToBackendStatus(stageId: string): BackendStatus {
  switch (stageId) {
    case "interested":
      return "interested";
    case "drafted":
      return "drafted";
    case "applied":
      return "applied";
    case "offer":
      return "offer";
    case "rejected":
      return "rejected";
    case "withdrawn":
      return "withdrawn";
    default:
      return "interviewing";
  }
}

/**
 * Maps a Worker /applications status to an active UI stage ID when no custom
 * local stage override is stored for that role.
 */
export function backendStatusToStageId(
  status: BackendStatus,
  stages: PipelineStage[],
  localStageId?: string
): string | null {
  if (status === "rejected" || status === "withdrawn") {
    return null;
  }
  if (localStageId && stages.some((s) => s.id === localStageId)) {
    // Only honor localStageId if it agrees with the backend bucket
    if (stageIdToBackendStatus(localStageId) === status) {
      return localStageId;
    }
  }
  if (stages.some((s) => s.id === status)) {
    return status;
  }
  if (status === "drafted") {
    return stages.find((s) => s.id === "interested")?.id ?? stages[0]?.id ?? null;
  }
  if (status === "interviewing") {
    return (
      stages.find((s) => s.id === "oa")?.id ??
      stages.find((s) => s.id === "onsite")?.id ??
      stages.find((s) => !["interested", "applied", "offer"].includes(s.id))?.id ??
      stages[Math.min(2, stages.length - 1)]?.id ??
      null
    );
  }
  return stages[0]?.id ?? null;
}
