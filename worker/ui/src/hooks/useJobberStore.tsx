import type { CvTarget } from "../components/cv/CvEditor";
import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useReducer,
  useRef,
} from "react";
import type {
  AiProvidersResponse,
  AiSelection,
  ApiApplication,
  ApiDraft,
  ApiJob,
  AppView,
  CompBreakdown,
  ManualRole,
  PipelineStage,
  RoleLocalMeta,
  SettingsTab,
  ToastState,
  UnifiedRole,
} from "../types";
import { apiFetch, fetchDraftBlob } from "../lib/api";
import { firstCity, parseCats } from "../lib/sanitize";
import {
  backendStatusToStageId,
  loadAiSelection,
  loadManualRoles,
  loadPassedSet,
  loadRoleMetaMap,
  loadStages,
  saveAiSelection,
  saveManualRoles,
  savePassedSet,
  saveRoleMetaMap,
  saveStages,
  stageIdToBackendStatus,
} from "../lib/storage";

type SheetMode =
  | { kind: "closed" }
  | { kind: "discover"; uid: string }
  | { kind: "role"; uid: string }
  | { kind: "addRole" };

interface StoreState {
  view: AppView;
  jobs: ApiJob[];
  applications: ApiApplication[];
  drafts: ApiDraft[];
  loading: boolean;
  loadError: string | null;
  stages: PipelineStage[];
  roleMeta: Record<string, RoleLocalMeta>;
  passedUids: string[];
  manualRoles: ManualRole[];
  sheet: SheetMode;
  artifact: CvTarget | null;
  settingsModal: "closed" | SettingsTab;
  toast: ToastState | null;
  pipelinePulse: boolean;
  chatDraftPrompt: string | null;
  aiProviders: AiProvidersResponse | null;
  aiProvidersLoaded: boolean;
  selectedAi: AiSelection;
}

type Action =
  | { type: "SET_VIEW"; view: AppView }
  | { type: "SET_LOADING"; loading: boolean }
  | {
      type: "SET_DATA";
      jobs: ApiJob[];
      applications: ApiApplication[];
      drafts: ApiDraft[];
      loadError: string | null;
    }
  | { type: "SET_APPLICATIONS"; applications: ApiApplication[] }
  | { type: "SET_JOBS"; jobs: ApiJob[] }
  | { type: "SET_STAGES"; stages: PipelineStage[] }
  | { type: "SET_ROLE_META"; roleMeta: Record<string, RoleLocalMeta> }
  | { type: "SET_PASSED"; passedUids: string[] }
  | { type: "SET_MANUAL_ROLES"; manualRoles: ManualRole[] }
  | { type: "SET_SHEET"; sheet: SheetMode }
  | { type: "SET_ARTIFACT"; artifact: CvTarget | null }
  | { type: "SET_SETTINGS_MODAL"; tab: "closed" | SettingsTab }
  | { type: "SET_TOAST"; toast: ToastState | null }
  | { type: "SET_PIPELINE_PULSE"; active: boolean }
  | { type: "SET_CHAT_PROMPT"; prompt: string | null }
  | { type: "SET_AI_PROVIDERS"; data: AiProvidersResponse | null }
  | { type: "SET_SELECTED_AI"; selection: AiSelection };

function reducer(state: StoreState, action: Action): StoreState {
  switch (action.type) {
    case "SET_VIEW":
      return { ...state, view: action.view };
    case "SET_LOADING":
      return { ...state, loading: action.loading };
    case "SET_DATA":
      return {
        ...state,
        jobs: action.jobs,
        applications: action.applications,
        drafts: action.drafts,
        loading: false,
        loadError: action.loadError,
      };
    case "SET_APPLICATIONS":
      return { ...state, applications: action.applications };
    case "SET_JOBS":
      return { ...state, jobs: action.jobs };
    case "SET_STAGES":
      return { ...state, stages: action.stages };
    case "SET_ROLE_META":
      return { ...state, roleMeta: action.roleMeta };
    case "SET_PASSED":
      return { ...state, passedUids: action.passedUids };
    case "SET_MANUAL_ROLES":
      return { ...state, manualRoles: action.manualRoles };
    case "SET_SHEET":
      return { ...state, sheet: action.sheet };
    case "SET_SETTINGS_MODAL":
      return { ...state, settingsModal: action.tab };
    case "SET_ARTIFACT":
      return { ...state, artifact: action.artifact };
    case "SET_TOAST":
      return { ...state, toast: action.toast };
    case "SET_PIPELINE_PULSE":
      return { ...state, pipelinePulse: action.active };
    case "SET_CHAT_PROMPT":
      return { ...state, chatDraftPrompt: action.prompt };
    case "SET_AI_PROVIDERS":
      return { ...state, aiProviders: action.data, aiProvidersLoaded: true };
    case "SET_SELECTED_AI":
      return { ...state, selectedAi: action.selection };
    default:
      return state;
  }
}

interface JobberStoreValue {
  state: StoreState;
  discoverRoles: UnifiedRole[];
  pipelineRoles: UnifiedRole[];
  closedRoles: UnifiedRole[];
  allRolesByUid: Map<string, UnifiedRole>;
  setView: (view: AppView) => void;
  reloadAll: () => Promise<void>;
  reloadPipelineData: () => Promise<void>;
  searchRoles: (params: {
    q?: string;
    city?: string;
    category?: string;
    page: number;
    limit: number;
  }) => Promise<{ uids: string[]; total: number }>;
  openDiscoverSheet: (uid: string) => void;
  openRoleSheet: (uid: string) => void;
  openAddRoleSheet: () => void;
  closeSheet: () => void;
  openSettings: (tab?: SettingsTab) => void;
  closeSettings: () => void;
  refreshAiProviders: () => Promise<void>;
  setSelectedAi: (selection: AiSelection) => void;
  showToast: (message: string, undo?: () => void) => void;
  dismissToast: () => void;
  markInterested: (role: UnifiedRole) => Promise<void>;
  passRole: (role: UnifiedRole) => void;
  moveRoleToStage: (uid: string, stageId: string) => Promise<void>;
  removeRoleFromPipeline: (uid: string) => Promise<void>;
  updateRoleUrl: (uid: string, url: string) => void;
  updateRoleComp: (uid: string, comp: CompBreakdown) => void;
  toggleRoleStep: (uid: string, index: number) => void;
  addRoleStep: (uid: string, text: string) => void;
  removeRoleStep: (uid: string, index: number) => void;
  updateRoleNotesLocal: (uid: string, notes: string) => void;
  saveRoleNotes: (uid: string, notes: string) => Promise<void>;
  addManualRole: (input: {
    company: string;
    title: string;
    city: string;
    stageId: string;
    base: number;
    url: string;
  }) => void;
  addStage: (name: string) => void;
  renameStage: (id: string, name: string) => void;
  deleteStage: (id: string) => void;
  downloadCvPdf: (uid: string, company: string, ai?: AiSelection) => Promise<void>;
  openDraftHtml: (uid: string, regenerate?: boolean) => void;
  openBaseCv: () => void;
  closeArtifact: () => void;
  startCvDraftInChat: (role: UnifiedRole) => void;
  consumeChatPrompt: () => void;
  onAuthLost: () => void;
}

const JobberStoreContext = createContext<JobberStoreValue | null>(null);

function draftErrorMessage(err: unknown, action: string): string {
  const detail = err instanceof Error ? err.message : String(err);
  if (/no (facts|CV) on file/i.test(detail)) {
    return `Could not ${action}: no profile data on file. Add your details or CV in Profile first.`;
  }
  if (/job not found/i.test(detail)) {
    return `Could not ${action}: this role is not a scraped job (manual roles cannot be drafted).`;
  }
  if (/401|403|sign in/i.test(detail)) {
    return `Could not ${action}. Please sign in again and retry.`;
  }
  return `Could not ${action}: ${detail || "please retry."}`;
}

const DEFAULT_COMP: CompBreakdown = { currency: "€", base: 0, equity: 0, bonus: 0 };

const APP_VIEWS: AppView[] = ["jobs", "pipeline", "chat", "drafts", "profile"];
const FREE_AI: AiSelection = { provider: "free", model: null };

export function draftAiQuery(ai?: AiSelection | null): string {
  const sel = ai ?? FREE_AI;
  const qs = new URLSearchParams();
  qs.set("provider", sel.provider || "free");
  if (sel.provider !== "free" && sel.model?.trim()) {
    qs.set("model", sel.model.trim());
  }
  return `?${qs.toString()}`;
}

const hashName = (): string => window.location.hash.replace(/^#/, "");

const viewFromHash = (): AppView => {
  const h = hashName();
  return APP_VIEWS.includes(h as AppView) ? (h as AppView) : "jobs";
};

export const JobberStoreProvider: React.FC<{
  isAuthenticated: boolean;
  onAuthLost: () => void;
  children: React.ReactNode;
}> = ({ isAuthenticated, onAuthLost, children }) => {
  const hasStoredAiRef = useRef<boolean>(loadAiSelection() !== null);
  const [state, dispatch] = useReducer(reducer, undefined, (): StoreState => ({
    view: viewFromHash(),
    jobs: [],
    applications: [],
    drafts: [],
    loading: false,
    loadError: null,
    stages: loadStages(),
    roleMeta: loadRoleMetaMap(),
    passedUids: loadPassedSet(),
    manualRoles: loadManualRoles(),
    sheet: { kind: "closed" },
    settingsModal: hashName() === "settings" ? "display" : "closed",
    artifact: null,
    toast: null,
    pipelinePulse: false,
    chatDraftPrompt: null,
    aiProviders: null,
    aiProvidersLoaded: false,
    selectedAi: loadAiSelection() ?? FREE_AI,
  }));

  const toastTimerRef = useRef<number | null>(null);
  const pulseTimerRef = useRef<number | null>(null);
  const stateRef = useRef(state);
  stateRef.current = state;

  const showToast = useCallback((message: string, undo?: () => void) => {
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    dispatch({ type: "SET_TOAST", toast: { id: Date.now(), message, undo } });
    toastTimerRef.current = window.setTimeout(() => {
      dispatch({ type: "SET_TOAST", toast: null });
    }, 3600);
  }, []);

  const dismissToast = useCallback(() => {
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    dispatch({ type: "SET_TOAST", toast: null });
  }, []);

  const triggerPipelinePulse = useCallback(() => {
    if (pulseTimerRef.current) window.clearTimeout(pulseTimerRef.current);
    dispatch({ type: "SET_PIPELINE_PULSE", active: true });
    pulseTimerRef.current = window.setTimeout(() => {
      dispatch({ type: "SET_PIPELINE_PULSE", active: false });
    }, 380);
  }, []);

  const reloadAll = useCallback(async () => {
    dispatch({ type: "SET_LOADING", loading: true });
    const results = await Promise.allSettled([
      apiFetch("/applications", {}, onAuthLost).then((r) => r.json() as Promise<{ applications?: ApiApplication[] }>),
      apiFetch("/jobs?level=junior", {}, onAuthLost).then((r) => r.json() as Promise<{ jobs?: ApiJob[] }>),
      apiFetch("/drafts", {}, onAuthLost).then((r) => r.json() as Promise<{ drafts?: ApiDraft[] }>),
    ]);

    const failed = results
      .filter((r): r is PromiseRejectedResult => r.status === "rejected")
      .map((r) => r.reason);

    let loadError: string | null = null;
    if (failed.length) {
      const res = failed.find((r) => r instanceof Response) as Response | undefined;
      if (res && (res.status === 401 || res.status === 404) && !window.Clerk?.session) {
        onAuthLost();
        return;
      }
      if (res?.status === 403) {
        loadError = (await res.text().catch(() => "")) || "This account is not enabled.";
      } else if (res?.status === 404) {
        loadError = "The server did not accept your sign-in. Try signing out and in again.";
      } else if (res?.status === 429) {
        loadError = "Too many requests. Wait a minute, then retry.";
      } else {
        loadError = "Some of your data could not be loaded.";
      }
    }

    const apps = results[0].status === "fulfilled" ? results[0].value.applications ?? [] : stateRef.current.applications;
    const jobs = results[1].status === "fulfilled" ? results[1].value.jobs ?? [] : stateRef.current.jobs;
    const drafts = results[2].status === "fulfilled" ? results[2].value.drafts ?? [] : stateRef.current.drafts;

    dispatch({ type: "SET_DATA", jobs, applications: apps, drafts, loadError });
  }, [onAuthLost]);

  // Refresh applications/drafts only, keeping the current jobs window intact so
  // an in-progress Discover search (filters/pagination) is not clobbered.
  const reloadPipelineData = useCallback(async () => {
    const results = await Promise.allSettled([
      apiFetch("/applications", {}, onAuthLost).then((r) => r.json() as Promise<{ applications?: ApiApplication[] }>),
      apiFetch("/drafts", {}, onAuthLost).then((r) => r.json() as Promise<{ drafts?: ApiDraft[] }>),
    ]);

    for (const r of results) {
      if (r.status !== "rejected") continue;
      const res = r.reason;
      if (res instanceof Response && (res.status === 401 || res.status === 404) && !window.Clerk?.session) {
        onAuthLost();
        return;
      }
    }

    const apps =
      results[0].status === "fulfilled"
        ? results[0].value.applications ?? []
        : stateRef.current.applications;
    const drafts =
      results[1].status === "fulfilled"
        ? results[1].value.drafts ?? []
        : stateRef.current.drafts;

    dispatch({
      type: "SET_DATA",
      jobs: stateRef.current.jobs,
      applications: apps,
      drafts,
      loadError: null,
    });
  }, [onAuthLost]);

  const setSelectedAi = useCallback((selection: AiSelection) => {
    const clean: AiSelection = {
      provider: selection.provider || "free",
      model: selection.provider !== "free" && selection.model?.trim() ? selection.model.trim() : null,
    };
    hasStoredAiRef.current = true;
    saveAiSelection(clean);
    dispatch({ type: "SET_SELECTED_AI", selection: clean });
  }, []);

  const refreshAiProviders = useCallback(async () => {
    try {
      const res = await apiFetch("/ai/providers", {}, onAuthLost);
      const data = (await res.json()) as AiProvidersResponse;
      dispatch({ type: "SET_AI_PROVIDERS", data });
      const configured = new Set(data.providers.filter((p) => p.configured).map((p) => p.provider));
      const defaultRow = data.providers.find((p) => p.configured && p.isDefault);
      const fallback: AiSelection = defaultRow ? { provider: defaultRow.provider, model: null } : FREE_AI;
      const current = stateRef.current.selectedAi;
      if (!hasStoredAiRef.current) {
        if (current.provider !== fallback.provider || current.model !== fallback.model) {
          dispatch({ type: "SET_SELECTED_AI", selection: fallback });
        }
      } else if (current.provider !== "free" && !configured.has(current.provider)) {
        saveAiSelection(fallback);
        dispatch({ type: "SET_SELECTED_AI", selection: fallback });
      }
    } catch {
      dispatch({ type: "SET_AI_PROVIDERS", data: stateRef.current.aiProviders });
    }
  }, [onAuthLost]);

  useEffect(() => {
    if (isAuthenticated) {
      void reloadAll();
      void refreshAiProviders();
    }
  }, [isAuthenticated, reloadAll, refreshAiProviders]);

  useEffect(() => {
    const onHashChange = () => {
      const h = hashName();
      if (h === "settings") {
        dispatch({ type: "SET_SETTINGS_MODAL", tab: "display" });
        return;
      }
      const next = viewFromHash();
      if (next !== state.view) {
        dispatch({ type: "SET_VIEW", view: next });
      }
    };
    window.addEventListener("hashchange", onHashChange);
    return () => window.removeEventListener("hashchange", onHashChange);
  }, [state.view]);

  // Build unified roles map from jobs + applications + manual roles + drafts + localStorage metadata
  const { discoverRoles, pipelineRoles, closedRoles, allRolesByUid } = useMemo(() => {
    const draftUids = new Set(state.drafts.map((d) => d.job_uid));
    const appByUid = new Map<string, ApiApplication>();
    for (const a of state.applications) appByUid.set(a.job_uid, a);
    const passedSet = new Set(state.passedUids);

    const byUid = new Map<string, UnifiedRole>();

    // 1. Add all jobs from /jobs
    for (const j of state.jobs) {
      const app = appByUid.get(j.uid) ?? null;
      const meta = state.roleMeta[j.uid] ?? {};
      const backendStatus = app?.status ?? j.application_status ?? null;
      const stageId = backendStatus
        ? backendStatusToStageId(backendStatus, state.stages, meta.stageId)
        : null;

      byUid.set(j.uid, {
        uid: j.uid,
        isManual: false,
        applicationId: app?.id ?? j.application_id ?? null,
        company: j.company,
        title: j.title,
        city: firstCity(j.city, j.country),
        country: j.country,
        tier: j.tier,
        level: j.level,
        categories: parseCats(j.categories),
        url: meta.customUrl || j.url,
        firstSeen: j.first_seen,
        postedAt: j.published_at ?? j.first_seen,
        updatedAt: app?.updated_at ?? j.first_seen,
        fit: j.fit ?? app?.fit ?? null,
        quality: j.quality ?? app?.quality ?? null,
        qualityFlags: j.quality_flags,
        stageId,
        backendStatus,
        notes: app?.notes ?? "",
        comp: meta.comp ?? DEFAULT_COMP,
        steps: meta.steps ?? [],
        cvReady: draftUids.has(j.uid),
      });
    }

    // 2. Add applications whose job isn't in the current /jobs window (e.g. older than 30d or senior)
    for (const a of state.applications) {
      if (byUid.has(a.job_uid)) continue;
      const meta = state.roleMeta[a.job_uid] ?? {};
      const stageId = backendStatusToStageId(a.status, state.stages, meta.stageId);
      byUid.set(a.job_uid, {
        uid: a.job_uid,
        isManual: false,
        applicationId: a.id,
        company: a.company,
        title: a.title,
        city: firstCity(a.city, a.country),
        country: a.country,
        tier: a.tier,
        level: null,
        categories: [],
        url: meta.customUrl || a.url,
        firstSeen: a.applied_at ?? a.updated_at,
        postedAt: a.applied_at ?? a.updated_at,
        updatedAt: a.updated_at,
        fit: a.fit,
        quality: a.quality,
        qualityFlags: null,
        stageId,
        backendStatus: a.status,
        notes: a.notes ?? "",
        comp: meta.comp ?? DEFAULT_COMP,
        steps: meta.steps ?? [],
        cvReady: draftUids.has(a.job_uid),
      });
    }

    // 3. Add manual roles from localStorage
    for (const m of state.manualRoles) {
      const validStage = state.stages.some((s) => s.id === m.stageId)
        ? m.stageId
        : state.stages[0]?.id ?? "interested";
      byUid.set(m.uid, {
        uid: m.uid,
        isManual: true,
        applicationId: null,
        company: m.company,
        title: m.title,
        city: m.city,
        country: null,
        tier: null,
        level: null,
        categories: [],
        url: m.url,
        firstSeen: m.createdAt,
        postedAt: m.createdAt,
        updatedAt: m.createdAt,
        fit: null,
        quality: null,
        qualityFlags: null,
        stageId: validStage,
        backendStatus: stageIdToBackendStatus(validStage),
        notes: m.notes,
        comp: m.comp,
        steps: m.steps,
        cvReady: false,
      });
    }

    const discover: UnifiedRole[] = [];
    const pipeline: UnifiedRole[] = [];
    const closed: UnifiedRole[] = [];

    for (const r of byUid.values()) {
      if (r.stageId) {
        pipeline.push(r);
      } else if (r.backendStatus === "rejected" || r.backendStatus === "withdrawn") {
        closed.push(r);
      } else if (!passedSet.has(r.uid) && !r.isManual) {
        discover.push(r);
      }
    }

    return {
      discoverRoles: discover,
      pipelineRoles: pipeline,
      closedRoles: closed,
      allRolesByUid: byUid,
    };
  }, [state.jobs, state.applications, state.drafts, state.stages, state.roleMeta, state.passedUids, state.manualRoles]);

  // Server-side Discover search/pagination: fetches one page of /jobs with
  // filters applied in SQL, merges any not-yet-known jobs into state so the
  // role cards and sheets can resolve them, and returns the page's uids.
  const searchRoles = useCallback(
    async (params: {
      q?: string;
      city?: string;
      category?: string;
      page: number;
      limit: number;
    }) => {
      const sp = new URLSearchParams();
      sp.set("level", "junior");
      if (params.q?.trim()) sp.set("q", params.q.trim());
      if (params.city && params.city !== "ALL") sp.set("city", params.city);
      if (params.category && params.category !== "ALL") sp.set("category", params.category);
      sp.set("page", String(params.page));
      sp.set("limit", String(params.limit));
      const res = await apiFetch(`/jobs?${sp.toString()}`, {}, onAuthLost);
      const j = (await res.json()) as { jobs?: ApiJob[]; total?: number };
      const jobs = j.jobs ?? [];
      const known = new Set(stateRef.current.jobs.map((x) => x.uid));
      const merged = [...stateRef.current.jobs, ...jobs.filter((x) => !known.has(x.uid))];
      dispatch({ type: "SET_JOBS", jobs: merged });
      return { uids: jobs.map((x) => x.uid), total: j.total ?? jobs.length };
    },
    [onAuthLost]
  );

  const updateMeta = useCallback((uid: string, patch: Partial<RoleLocalMeta>) => {
    const next = {
      ...stateRef.current.roleMeta,
      [uid]: { ...(stateRef.current.roleMeta[uid] ?? {}), ...patch },
    };
    saveRoleMetaMap(next);
    dispatch({ type: "SET_ROLE_META", roleMeta: next });
  }, []);

  const updateManualRole = useCallback((uid: string, patch: Partial<ManualRole>) => {
    const next = stateRef.current.manualRoles.map((m) =>
      m.uid === uid ? { ...m, ...patch } : m
    );
    saveManualRoles(next);
    dispatch({ type: "SET_MANUAL_ROLES", manualRoles: next });
  }, []);

  const markInterested = useCallback(
    async (role: UnifiedRole) => {
      const targetStage = stateRef.current.stages[0]?.id ?? "interested";
      const prevApps = stateRef.current.applications;

      // Optimistic application upsert
      const optimisticApp: ApiApplication = {
        id: role.applicationId ?? -Date.now(),
        job_uid: role.uid,
        job_hash: role.uid,
        status: stageIdToBackendStatus(targetStage),
        notes: role.notes || null,
        applied_at: null,
        updated_at: Math.floor(Date.now() / 1000),
        title: role.title,
        company: role.company,
        tier: role.tier,
        city: role.city,
        country: role.country,
        url: role.url,
        fit: role.fit,
        quality: role.quality,
      };
      const nextApps = [
        optimisticApp,
        ...prevApps.filter((a) => a.job_uid !== role.uid),
      ];
      dispatch({ type: "SET_APPLICATIONS", applications: nextApps });
      updateMeta(role.uid, { stageId: targetStage });
      triggerPipelinePulse();

      const appIdRef = { id: role.applicationId ?? null };
      showToast(`${role.company} added to Pipeline → ${stateRef.current.stages[0]?.name ?? "Interested"}`, () => {
        // Undo: delete the application row so the role returns to Discover
        dispatch({ type: "SET_APPLICATIONS", applications: prevApps });
        updateMeta(role.uid, { stageId: undefined });
        if (appIdRef.id && appIdRef.id > 0) {
          void apiFetch(
            `/applications/${appIdRef.id}`,
            { method: "DELETE" },
            onAuthLost
          ).then(() => reloadPipelineData()).catch(() => {});
        }
      });

      try {
        const res = await apiFetch(
          "/applications",
          {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              job_uid: role.uid,
              status: stageIdToBackendStatus(targetStage),
            }),
          },
          onAuthLost
        );
        const created = (await res.json().catch(() => null)) as { id?: number } | null;
        if (created?.id) appIdRef.id = created.id;
        void reloadPipelineData();
      } catch {
        dispatch({ type: "SET_APPLICATIONS", applications: prevApps });
        showToast(`Could not save ${role.company} — please retry.`);
      }
    },
    [onAuthLost, reloadPipelineData, showToast, triggerPipelinePulse, updateMeta]
  );

  const passRole = useCallback(
    (role: UnifiedRole) => {
      const prev = stateRef.current.passedUids;
      const next = prev.includes(role.uid) ? prev : [...prev, role.uid];
      savePassedSet(next);
      dispatch({ type: "SET_PASSED", passedUids: next });
      showToast(`Passed on ${role.company}`, () => {
        savePassedSet(prev);
        dispatch({ type: "SET_PASSED", passedUids: prev });
      });
    },
    [showToast]
  );

  const moveRoleToStage = useCallback(
    async (uid: string, stageId: string) => {
      const role = allRolesByUid.get(uid);
      if (!role) return;

      if (role.isManual) {
        updateManualRole(uid, { stageId });
        return;
      }

      const backendStatus = stageIdToBackendStatus(stageId);
      const prevApps = stateRef.current.applications;
      const existing = prevApps.find((a) => a.job_uid === uid);

      const updatedApps = existing
        ? prevApps.map((a) =>
            a.job_uid === uid
              ? { ...a, status: backendStatus, updated_at: Math.floor(Date.now() / 1000) }
              : a
          )
        : [
            {
              id: -Date.now(),
              job_uid: uid,
              job_hash: uid,
              status: backendStatus,
              notes: role.notes || null,
              applied_at: backendStatus === "applied" ? Math.floor(Date.now() / 1000) : null,
              updated_at: Math.floor(Date.now() / 1000),
              title: role.title,
              company: role.company,
              tier: role.tier,
              city: role.city,
              country: role.country,
              url: role.url,
              fit: role.fit,
              quality: role.quality,
            },
            ...prevApps,
          ];

      dispatch({ type: "SET_APPLICATIONS", applications: updatedApps });
      updateMeta(uid, { stageId });

      try {
        if (existing && existing.id > 0) {
          await apiFetch(
            `/applications/${existing.id}`,
            {
              method: "PATCH",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({ status: backendStatus }),
            },
            onAuthLost
          );
        } else {
          await apiFetch(
            "/applications",
            {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({ job_uid: uid, status: backendStatus }),
            },
            onAuthLost
          );
        }
        void reloadAll();
      } catch {
        dispatch({ type: "SET_APPLICATIONS", applications: prevApps });
        showToast("Could not update stage — please retry.");
      }
    },
    [allRolesByUid, onAuthLost, reloadAll, showToast, updateManualRole, updateMeta]
  );

  const removeRoleFromPipeline = useCallback(
    async (uid: string) => {
      const role = allRolesByUid.get(uid);
      if (!role) return;

      dispatch({ type: "SET_SHEET", sheet: { kind: "closed" } });

      if (role.isManual) {
        const prev = stateRef.current.manualRoles;
        const next = prev.filter((m) => m.uid !== uid);
        saveManualRoles(next);
        dispatch({ type: "SET_MANUAL_ROLES", manualRoles: next });
        showToast(`Removed ${role.company}`, () => {
          saveManualRoles(prev);
          dispatch({ type: "SET_MANUAL_ROLES", manualRoles: prev });
        });
        return;
      }

      const prevStage = role.stageId;
      const prevApps = stateRef.current.applications;
      const prevPassed = stateRef.current.passedUids;
      const existing = prevApps.find((a) => a.job_uid === uid);
      const wasClosed =
        !prevStage &&
        (role.backendStatus === "rejected" || role.backendStatus === "withdrawn");
      const nextPassed =
        wasClosed && !prevPassed.includes(uid) ? [...prevPassed, uid] : prevPassed;

      const nextApps = prevApps.filter((a) => a.job_uid !== uid);
      dispatch({ type: "SET_APPLICATIONS", applications: nextApps });
      if (nextPassed !== prevPassed) {
        savePassedSet(nextPassed);
        dispatch({ type: "SET_PASSED", passedUids: nextPassed });
      }

      showToast(`Removed ${role.company}`, () => {
        if (prevStage) {
          void moveRoleToStage(uid, prevStage);
        } else {
          dispatch({ type: "SET_APPLICATIONS", applications: prevApps });
          if (nextPassed !== prevPassed) {
            savePassedSet(prevPassed);
            dispatch({ type: "SET_PASSED", passedUids: prevPassed });
          }
        }
      });

      try {
        if (existing && existing.id > 0) {
          await apiFetch(
            `/applications/${existing.id}`,
            { method: "DELETE" },
            onAuthLost
          );
        }
        void reloadAll();
      } catch {
        dispatch({ type: "SET_APPLICATIONS", applications: prevApps });
        if (nextPassed !== prevPassed) {
          savePassedSet(prevPassed);
          dispatch({ type: "SET_PASSED", passedUids: prevPassed });
        }
        showToast("Could not remove role — please retry.");
      }
    },
    [allRolesByUid, moveRoleToStage, onAuthLost, reloadAll, showToast]
  );

  const updateRoleUrl = useCallback(
    (uid: string, url: string) => {
      const role = allRolesByUid.get(uid);
      if (role?.isManual) {
        updateManualRole(uid, { url });
      } else {
        updateMeta(uid, { customUrl: url });
      }
    },
    [allRolesByUid, updateManualRole, updateMeta]
  );

  const updateRoleComp = useCallback(
    (uid: string, comp: CompBreakdown) => {
      const role = allRolesByUid.get(uid);
      if (role?.isManual) {
        updateManualRole(uid, { comp });
      } else {
        updateMeta(uid, { comp });
      }
    },
    [allRolesByUid, updateManualRole, updateMeta]
  );

  const toggleRoleStep = useCallback(
    (uid: string, index: number) => {
      const role = allRolesByUid.get(uid);
      if (!role) return;
      const nextSteps = role.steps.map((s, i) =>
        i === index ? { ...s, done: !s.done } : s
      );
      if (role.isManual) {
        updateManualRole(uid, { steps: nextSteps });
      } else {
        updateMeta(uid, { steps: nextSteps });
      }
    },
    [allRolesByUid, updateManualRole, updateMeta]
  );

  const addRoleStep = useCallback(
    (uid: string, text: string) => {
      const role = allRolesByUid.get(uid);
      if (!role || !text.trim()) return;
      const nextSteps = [...role.steps, { text: text.trim(), done: false }];
      if (role.isManual) {
        updateManualRole(uid, { steps: nextSteps });
      } else {
        updateMeta(uid, { steps: nextSteps });
      }
    },
    [allRolesByUid, updateManualRole, updateMeta]
  );

  const removeRoleStep = useCallback(
    (uid: string, index: number) => {
      const role = allRolesByUid.get(uid);
      if (!role) return;
      const nextSteps = role.steps.filter((_, i) => i !== index);
      if (role.isManual) {
        updateManualRole(uid, { steps: nextSteps });
      } else {
        updateMeta(uid, { steps: nextSteps });
      }
    },
    [allRolesByUid, updateManualRole, updateMeta]
  );

  const updateRoleNotesLocal = useCallback(
    (uid: string, notes: string) => {
      const role = allRolesByUid.get(uid);
      if (!role) return;
      if (role.isManual) {
        updateManualRole(uid, { notes });
      } else {
        const nextApps = stateRef.current.applications.map((a) =>
          a.job_uid === uid ? { ...a, notes } : a
        );
        dispatch({ type: "SET_APPLICATIONS", applications: nextApps });
      }
    },
    [allRolesByUid, updateManualRole]
  );

  const saveRoleNotes = useCallback(
    async (uid: string, notes: string) => {
      const role = allRolesByUid.get(uid);
      if (!role || role.isManual) return;
      const existing = stateRef.current.applications.find((a) => a.job_uid === uid);
      try {
        if (existing && existing.id > 0) {
          await apiFetch(
            `/applications/${existing.id}`,
            {
              method: "PATCH",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({ notes }),
            },
            onAuthLost
          );
        } else {
          await apiFetch(
            "/applications",
            {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({ job_uid: uid, notes }),
            },
            onAuthLost
          );
        }
      } catch {
        showToast("Could not save note — please retry.");
      }
    },
    [allRolesByUid, onAuthLost, showToast]
  );

  const addManualRole = useCallback(
    (input: {
      company: string;
      title: string;
      city: string;
      stageId: string;
      base: number;
      url: string;
    }) => {
      const uid = `manual_${Date.now()}`;
      const newRole: ManualRole = {
        uid,
        company: input.company.trim(),
        title: input.title.trim(),
        city: input.city.trim() || "Europe",
        url: input.url.trim(),
        stageId: input.stageId,
        comp: { currency: "€", base: input.base || 0, equity: 0, bonus: 0 },
        steps: [],
        notes: "",
        createdAt: Math.floor(Date.now() / 1000),
      };
      const next = [newRole, ...stateRef.current.manualRoles];
      saveManualRoles(next);
      dispatch({ type: "SET_MANUAL_ROLES", manualRoles: next });
      dispatch({ type: "SET_SHEET", sheet: { kind: "role", uid } });
      showToast(`Added ${newRole.company} to Pipeline`);
    },
    [showToast]
  );

  const addStage = useCallback((name: string) => {
    const trimmed = name.trim();
    if (!trimmed) return;
    const next = [...stateRef.current.stages, { id: `s_${Date.now()}`, name: trimmed }];
    saveStages(next);
    dispatch({ type: "SET_STAGES", stages: next });
  }, []);

  const renameStage = useCallback((id: string, name: string) => {
    const trimmed = name.trim();
    if (!trimmed) return;
    const next = stateRef.current.stages.map((s) => (s.id === id ? { ...s, name: trimmed } : s));
    saveStages(next);
    dispatch({ type: "SET_STAGES", stages: next });
  }, []);

  const deleteStage = useCallback((id: string) => {
    if (stateRef.current.stages.length <= 2) return;
    const next = stateRef.current.stages.filter((s) => s.id !== id);
    saveStages(next);
    dispatch({ type: "SET_STAGES", stages: next });
  }, []);

  const downloadCvPdf = useCallback(
    async (uid: string, company: string, ai?: AiSelection) => {
      const filename = `CV_${company.replace(/[^a-zA-Z0-9_-]+/g, "_")}.pdf`;
      const qs = draftAiQuery(ai ?? stateRef.current.selectedAi);
      try {
        showToast(`Preparing ${filename}…`);
        await fetchDraftBlob(
          `/draft/${encodeURIComponent(uid)}.pdf${qs}`,
          { method: "GET", downloadFilename: filename },
          onAuthLost
        );
        showToast(`Downloaded ${filename}`);
      } catch (err) {
        showToast(draftErrorMessage(err, "download the CV PDF"));
      }
    },
    [onAuthLost, showToast]
  );

  // CVs open in the in-app editor (components/cv/CvEditor.tsx), never in a
  // separate HTML tab: view, edit (by hand or with AI) and download the PDF.
  const openDraftHtml = useCallback((uid: string, regenerate = false, ai = stateRef.current.selectedAi) => {
    dispatch({ type: "SET_ARTIFACT", artifact: { kind: "draft", uid, regenerate, ai } });
    void reloadAll();
  }, [reloadAll]);

  const openBaseCv = useCallback(() => {
    dispatch({ type: "SET_ARTIFACT", artifact: { kind: "base" } });
  }, []);

  const closeArtifact = useCallback(() => {
    dispatch({ type: "SET_ARTIFACT", artifact: null });
    // A newly built/edited draft shows up in Drafts and moves the role to "drafted".
    void reloadAll();
  }, [reloadAll]);

  const startCvDraftInChat = useCallback(
    (role: UnifiedRole) => {
      dispatch({ type: "SET_SHEET", sheet: { kind: "closed" } });
      dispatch({ type: "SET_VIEW", view: "chat" });
      dispatch({
        type: "SET_CHAT_PROMPT",
        prompt: `Draft a CV for ${role.company} — ${role.title}`,
      });
      showToast(`Ready in Chat — press Send to draft ${role.company} CV`);
    },
    [showToast]
  );

  const consumeChatPrompt = useCallback(() => {
    dispatch({ type: "SET_CHAT_PROMPT", prompt: null });
  }, []);

  const value: JobberStoreValue = {
    state,
    discoverRoles,
    pipelineRoles,
    closedRoles,
    allRolesByUid,
    setView: (view) => {
      const hash = `#${view}`;
      if (window.location.hash !== hash) {
        window.history.replaceState(null, "", hash);
      }
      dispatch({ type: "SET_VIEW", view });
    },
    reloadAll,
    reloadPipelineData,
    searchRoles,
    openDiscoverSheet: (uid) => dispatch({ type: "SET_SHEET", sheet: { kind: "discover", uid } }),
    openRoleSheet: (uid) => dispatch({ type: "SET_SHEET", sheet: { kind: "role", uid } }),
    openAddRoleSheet: () => dispatch({ type: "SET_SHEET", sheet: { kind: "addRole" } }),
    closeSheet: () => dispatch({ type: "SET_SHEET", sheet: { kind: "closed" } }),
    openSettings: (tab: SettingsTab = "display") =>
      dispatch({ type: "SET_SETTINGS_MODAL", tab }),
    closeSettings: () => {
      if (hashName() === "settings") {
        window.history.replaceState(null, "", `#${stateRef.current.view}`);
      }
      dispatch({ type: "SET_SETTINGS_MODAL", tab: "closed" });
    },
    refreshAiProviders,
    setSelectedAi,
    showToast,
    dismissToast,
    markInterested,
    passRole,
    moveRoleToStage,
    removeRoleFromPipeline,
    updateRoleUrl,
    updateRoleComp,
    toggleRoleStep,
    addRoleStep,
    removeRoleStep,
    updateRoleNotesLocal,
    saveRoleNotes,
    addManualRole,
    addStage,
    renameStage,
    deleteStage,
    downloadCvPdf,
    openDraftHtml,
    openBaseCv,
    closeArtifact,
    startCvDraftInChat,
    consumeChatPrompt,
    onAuthLost,
  };

  return (
    <JobberStoreContext.Provider value={value}>
      {children}
    </JobberStoreContext.Provider>
  );
};

export function useJobberStore(): JobberStoreValue {
  const ctx = useContext(JobberStoreContext);
  if (!ctx) throw new Error("useJobberStore must be used inside JobberStoreProvider");
  return ctx;
}
