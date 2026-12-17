export type BackendStatus =
  | "interested"
  | "drafted"
  | "applied"
  | "interviewing"
  | "offer"
  | "rejected"
  | "withdrawn";

export type AppView = "jobs" | "pipeline" | "chat" | "drafts" | "profile";

export type SettingsTab = "display" | "ai";

export interface AiSelection {
  provider: "free" | string;
  model: string | null;
}

export interface ApiJob {
  uid: string;
  repost_hash: string;
  title: string;
  company: string;
  tier: string | null;
  level: string | null;
  categories: string | null;
  city: string | null;
  country: string | null;
  url: string;
  first_seen: number | null;
  published_at: number | null;
  fit: number | null;
  quality: number | null;
  quality_flags: string | null;
  application_id: number | null;
  application_status: BackendStatus | null;
}

export interface ApiApplication {
  id: number;
  job_uid: string;
  job_hash: string;
  status: BackendStatus;
  notes: string | null;
  applied_at: number | null;
  updated_at: number | null;
  title: string;
  company: string;
  tier: string | null;
  city: string | null;
  country: string | null;
  url: string;
  fit: number | null;
  quality: number | null;
}

export interface ApiDraft {
  id: number;
  job_uid: string;
  job_hash: string;
  created_at: number | null;
  draft_status: string | null;
  title: string;
  company: string;
}

export interface AiModelOption {
  id: string;
  label: string;
  tier?: string;
}

export interface AiProvider {
  provider: string;
  label: string;
  configured: boolean;
  isDefault: boolean;
  model: string | null;
  defaultModel: string;
  models?: AiModelOption[];
}

export interface AiProvidersResponse {
  providers: AiProvider[];
  masterKeyConfigured: boolean;
}

export interface SearchProfileConfig {
  query: string;
  roles: string[];
  levels: string[];
  exclude_levels: string[];
  dealbreakers: string[];
  tiers: string[];
}

export interface ProfileResponse {
  config: SearchProfileConfig;
  stored: boolean;
}

export interface PipelineStage {
  id: string;
  name: string;
}

export interface FactsResponse {
  facts: Record<string, unknown> | null;
  keywords: string[];
}

export interface InterviewStep {
  text: string;
  done: boolean;
}

export interface CompBreakdown {
  currency: "€" | "£" | "$";
  base: number;
  equity: number;
  bonus: number;
}

export interface RoleLocalMeta {
  stageId?: string;
  customUrl?: string;
  comp?: CompBreakdown;
  steps?: InterviewStep[];
}

export interface ManualRole {
  uid: string;
  company: string;
  title: string;
  city: string;
  url: string;
  stageId: string;
  comp: CompBreakdown;
  steps: InterviewStep[];
  notes: string;
  createdAt: number;
}

export interface UnifiedRole {
  uid: string;
  isManual: boolean;
  applicationId: number | null;
  company: string;
  title: string;
  city: string;
  country: string | null;
  tier: string | null;
  level: string | null;
  categories: string[];
  url: string;
  firstSeen: number | null;
  postedAt: number | null;
  updatedAt: number | null;
  fit: number | null;
  quality: number | null;
  qualityFlags: string | null;
  stageId: string | null;
  backendStatus: BackendStatus | null;
  notes: string;
  comp: CompBreakdown;
  steps: InterviewStep[];
  cvReady: boolean;
}

export interface ToastState {
  id: number;
  message: string;
  undo?: () => void;
}

export interface ParsedChatIntent {
  intent: string;
  terms?: string[];
  tier?: string | null;
  level?: string | null;
  status?: BackendStatus | null;
  companyUrl?: string | null;
  companyName?: string | null;
  reply?: string;
}

export interface ChatCompanyCandidate {
  name: string;
  url: string;
  boardType: string;
  slug: string;
  supported?: boolean;
}

export interface ChatApiResponse {
  reply?: string;
  intent: string;
  parsed: ParsedChatIntent;
  digest?: string;
  applications?: ApiApplication[];
  jobs?: ApiJob[];
  company?: ChatCompanyCandidate | null;
  providerUsed?: string;
  fallbackNote?: string;
}

export interface ChatMessage {
  id: string;
  role: "user" | "assistant";
  text?: string;
  response?: ChatApiResponse;
  error?: string;
}

declare global {
  interface Window {
    JOBBER_CONFIG?: {
      clerkPublishableKey?: string;
      clerkFapiHost?: string;
    };
    Clerk?: {
      load: (opts?: Record<string, unknown>) => Promise<void>;
      session?: {
        getToken: () => Promise<string | null>;
      } | null;
      user?: {
        username?: string | null;
        firstName?: string | null;
        lastName?: string | null;
        fullName?: string | null;
        imageUrl?: string | null;
        hasImage?: boolean;
        externalAccounts?: { provider?: string | null; imageUrl?: string | null }[];
        primaryEmailAddress?: { emailAddress?: string | null } | null;
      } | null;
      addListener: (cb: (state: { session: unknown }) => void) => () => void;
      openSignIn: () => void;
      redirectToSignIn: (opts?: { signInFallbackRedirectUrl?: string }) => Promise<void>;
      signOut: () => Promise<void>;
    };
    __internal_ClerkUICtor?: unknown;
    __clerkScriptOk?: boolean;
    __clerkV5?: boolean;
    __clerkFailed?: boolean;
    __clerkUiFailed?: boolean;
  }
}
