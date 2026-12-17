// Chat intent parsing (DESIGN.md §4): deterministic fast-path first (free),
// small model fallback only when the regexes cannot decide. The parsed intent
// is returned to the UI for confirmation before any write happens.

import { MODEL } from "./ai.js";

export const STATUSES = ["interested", "drafted", "applied", "interviewing", "offer", "rejected", "withdrawn"] as const;
export type TrackStatus = (typeof STATUSES)[number];

export interface ChatIntent {
  intent: "digest" | "search" | "track" | "draft" | "pipeline" | "add_company" | "unknown";
  terms: string[];
  tier: "A" | "B" | "C" | null;
  level: "junior" | "senior" | null;
  status: TrackStatus | null;
  companyUrl: string | null;
  companyName: string | null;
  reply: string;
  source: "rules" | "model";
  usedByok?: boolean;
}

export interface DetectedCompany {
  boardType: string;
  slug: string;
  config: Record<string, string>;
  name: string;
  supported: boolean;
  via: "direct" | "careers-page";
}

interface AiLike {
  run(model: string, inputs: Record<string, unknown>): Promise<{
    response?: string;
    choices?: { message?: { content?: string } }[];
  }>;
}

const STOPWORDS = new Set([
  "a", "an", "the", "show", "me", "find", "what", "whats", "any", "jobs", "job",
  "roles", "role", "new", "today", "in", "at", "for", "with", "and", "of", "is",
  "are", "there", "get", "give", "list", "all", "please", "about", "on", "to",
  "my", "track", "mark", "set", "move", "as", "status", "draft", "cv", "resume",
  "digest", "pipeline", "update", "it", "that", "this", "tier", "one",
]);

function tokenize(text: string, extra: string[] = []): string[] {
  const drop = new Set([...STOPWORDS, ...extra]);
  return text
    .toLowerCase()
    .replace(/[^a-z0-9äöüßàâéèêíóôúñç\s-]/g, " ")
    .split(/\s+/)
    .filter((w) => w.length > 1 && !drop.has(w));
}

// Status words recognised in a track message. Only consulted once the message
// is known to be a track request, so "what do they offer" never yields status=offer.
const STATUS_ALIASES: [RegExp, TrackStatus][] = [
  [/\binterested\b/, "interested"],
  [/\bdrafted\b/, "drafted"],
  [/\bapplied\b/, "applied"],
  [/\b(interviewing|interviewed|interview)\b/, "interviewing"],
  [/\boffer(?:ed)?\b/, "offer"],
  [/\brejected\b/, "rejected"],
  [/\bwithdrawn\b/, "withdrawn"],
];
const STATUS_WORDS = ["interested", "drafted", "applied", "interviewing", "interviewed", "interview", "offer", "offered", "rejected", "withdrawn"];
const STATUS_ALT = STATUS_WORDS.join("|");

// Words that only matter for intent detection, never as search terms.
const DIGEST_WORDS = ["digest", "briefing", "yesterday", "latest", "newest", "news", "recent", "recently"];

function detectStatus(text: string): TrackStatus | null {
  for (const [re, st] of STATUS_ALIASES) if (re.test(text)) return st;
  return null;
}

// Known hosted-board URL shapes: the slug is read straight off the path so a
// pasted board URL becomes a fetchable company with no probing. Workday needs
// host+site config instead of a path slug.

function titleCaseSlug(slug: string): string {
  return slug
    .replace(/[^a-z0-9]+/gi, " ")
    .trim()
    .split(/\s+/)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(" ");
}

const BOARD_URL_PATTERNS: [RegExp, string][] = [
  [/boards\.greenhouse\.io\/([a-z0-9_.-]+)/i, "greenhouse"],
  [/boards-api\.greenhouse\.io\/v[01]\/boards\/([a-z0-9_.-]+)/i, "greenhouse"],
  [/api\.ashbyhq\.com\/posting-api\/job-board\/([a-z0-9_.-]+)/i, "ashby"],
  [/boards\.ashbyhq\.com\/([a-z0-9_.-]+)/i, "ashby"],
  [/jobs\.ashbyhq\.com\/([a-z0-9_.-]+)/i, "ashby"],
  [/jobs\.lever\.co\/([a-z0-9_.-]+)/i, "lever"],
  [/api\.lever\.co\/v0\/postings\/([a-z0-9_.-]+)/i, "lever"],
  [/jobs\.smartrecruiters\.com\/([a-z0-9_.-]+)/i, "smartrecruiters"],
  [/api\.smartrecruiters\.com\/v1\/companies\/([a-z0-9_.-]+)\/postings/i, "smartrecruiters"],
];

// Fixed-endpoint boards: the fetcher hardcodes the endpoint (Amazon/Microsoft/
// Netflix/Google JSON APIs, Apple/Meta/JetBrains browser scrapes), so any URL
// on these domains maps to the board; the slug is just an identity key.
const FIXED_BOARD_DOMAINS: [RegExp, string, string][] = [
  [/^https?:\/\/(?:www\.)?amazon\.jobs\//i, "amazon", "amazon"],
  [/^https?:\/\/(?:www\.)?careers\.microsoft\.com\//i, "microsoft", "microsoft"],
  [/^https?:\/\/(?:www\.)?explore\.jobs\.netflix\.net\//i, "netflix", "netflix"],
  [/^https?:\/\/(?:www\.)?google\.com\/about\/careers\//i, "google", "google"],
  [/^https?:\/\/(?:www\.)?(?:jobs|careers)\.apple\.com\//i, "apple-web", "apple"],
  [/^https?:\/\/(?:www\.)?metacareers\.com\//i, "meta-web", "meta"],
  [/^https?:\/\/(?:www\.)?jetbrains\.com\/careers\//i, "jetbrains-web", "jetbrains"],
];

export function detectCompanyFromUrl(rawUrl: string): DetectedCompany | null {
  for (const [re, boardType, slug] of FIXED_BOARD_DOMAINS) {
    if (re.test(rawUrl)) {
      return { boardType, slug, config: {}, name: titleCaseSlug(slug), supported: true, via: "direct" };
    }
  }
  for (const [re, boardType] of BOARD_URL_PATTERNS) {
    const m = rawUrl.match(re);
    if (m) {
      // boards.greenhouse.io/embed/<slug>/job/... — the slug sits after /embed.
      let slug = m[1].toLowerCase();
      if (slug === "embed") {
        // /embed/job_board?for=<slug> (the embed widget) vs /embed/<slug>/job/...
        const forM = rawUrl.match(/[?&]for=([a-z0-9_.-]+)/i);
        if (forM) {
          slug = forM[1].toLowerCase();
        } else {
          const next = rawUrl.toLowerCase().match(/\/embed\/([a-z0-9_.-]+)/);
          if (!next || next[1] === "job_board") return null;
          slug = next[1];
        }
      }
      return { boardType, slug, config: {}, name: titleCaseSlug(slug), supported: true, via: "direct" };
    }
  }
  const wd = rawUrl.match(/^https?:\/\/([^\/?#\s]*myworkday[^\/?#\s]*)/i);
  if (wd) {
    let site = "";
    try {
      const segs = new URL(rawUrl).pathname.split("/").filter(Boolean);
      for (const s of segs) {
        if (/^en-[a-z]{2}$/i.test(s) || /^(wday|cxs|jobs|external)$/i.test(s)) continue;
        if (!site) site = s;
      }
    } catch {
      return null;
    }
    if (!site) return null;
    return {
      boardType: "workday",
      slug: wd[1].toLowerCase(),
      config: { host: wd[1], site },
      name: titleCaseSlug(site),
      supported: true,
      via: "direct",
    };
  }
  return null;
}

// A generic careers URL (e.g. palantir.com/careers) usually embeds or links to
// the real hosted board somewhere in its HTML. Sniff those board URLs out of
// the page and classify the hit with the direct URL patterns.
const BOARD_HINT_RE =
  /https?:\/\/(?:boards\.greenhouse\.io\/(?:embed\/)?[a-z0-9_.-]+(?:\?for=[a-z0-9_.-]+)?|boards-api\.greenhouse\.io\/v[01]\/boards\/[a-z0-9_.-]+(?:\/[a-z0-9_.-]+)*|api\.ashbyhq\.com\/posting-api\/job-board\/[a-z0-9_.-]+|boards\.ashbyhq\.com\/[a-z0-9_.-]+|jobs\.ashbyhq\.com\/[a-z0-9_.-]+(?:\/[a-z0-9-]+)?|jobs\.lever\.co\/[a-z0-9_.-]+|api\.lever\.co\/v0\/postings\/[a-z0-9_.-]+|jobs\.smartrecruiters\.com\/[a-z0-9_.-]+|api\.smartrecruiters\.com\/v1\/companies\/[a-z0-9_.-]+\/postings|[a-z0-9.-]*myworkday(?:jobs)?\.[a-z.]*\/[a-z0-9_\/-]+)/i;

export function boardHintFromHtml(html: string): string | null {
  const m = html.match(BOARD_HINT_RE);
  return m ? m[0] : null;
}

function nameFromUrlHost(rawUrl: string): string | null {
  try {
    const labels = new URL(rawUrl).hostname.toLowerCase().split(".");
    const meaningful = labels.filter((l) => !["www", "jobs", "careers", "apply"].includes(l));
    const label = meaningful[0];
    return label && label.length > 1 ? titleCaseSlug(label) : null;
  } catch {
    return null;
  }
}

// Direct board URLs classify instantly; anything else is fetched once and
// scanned for an underlying board link. A careers-page hit names the company
// from the site host (palantir.com -> Palantir), not the board slug.
export async function detectCompanyDeep(
  rawUrl: string,
  fetchImpl: typeof fetch = fetch
): Promise<DetectedCompany | null> {
  const direct = detectCompanyFromUrl(rawUrl);
  if (direct) return direct;
  let html = "";
  try {
    const res = await fetchImpl(rawUrl, {
      headers: { "user-agent": "jobber/0.2 (+https://github.com/JoaoCodificacoes/Jobber)", accept: "text/html" },
      redirect: "follow",
      signal: AbortSignal.timeout(8000),
    });
    if (res.ok) html = (await res.text()).slice(0, 500000);
  } catch {
    return null;
  }
  const hint = boardHintFromHtml(html);
  if (!hint) return null;
  const fromHint = detectCompanyFromUrl(hint);
  if (!fromHint) return null;
  return { ...fromHint, via: "careers-page", name: nameFromUrlHost(rawUrl) ?? fromHint.name };
}

// "Add company <name> <url>" — the name (when given) is the capitalized run of
// words before the URL; otherwise it is derived from the board slug.
function companyNameFromMessage(message: string, url: string): string | null {
  const withoutUrl = message.replace(url, " ");
  const m = withoutUrl.match(/\b(?:company|add)\s+(?:[Cc]ompan(?:y|ies)\s+)?([A-Z][\w&.'-]*(?:\s+[A-Z][\w&.'-]*)*)/);
  if (m) return m[1].slice(0, 80);
  return null;
}

// Explicit track constructions only: "track/mark ...", "i applied", "applied to/for/at",
// or move/set/update/change followed by "to/as/status <status>". Bare "move"/"set" are not enough.
function isTrackRequest(text: string): boolean {
  if (/\bdraft\b/.test(text)) return false;
  if (/\b(track|mark)\b/.test(text)) return true;
  if (/\b(i applied|i'?ve applied|i have applied|applied (?:to|for|at))\b/.test(text)) return true;
  if (new RegExp(`\\b(?:move|set|update|change)\\b.*\\b(?:to|as|status)\\s+(?:${STATUS_ALT})\\b`).test(text)) return true;
  return false;
}

export function parseIntentRules(message: string): ChatIntent | null {
  const text = message.toLowerCase().trim();
  if (!text) return null;

  if (isTrackRequest(text)) {
    const status = detectStatus(text);
    const terms = tokenize(text, [...STATUS_WORDS, "applied", "applying", "apply"]);
    return {
      intent: "track",
      terms,
      tier: null,
      level: null,
      status: status ?? "applied",
      reply: "Which role is this? Confirm below and I'll track it.",
      companyUrl: null,
      companyName: null,
      source: "rules",
    };
  }

  const addUrl = message.match(/https?:\/\/\S+/i)?.[0] ?? null;
  if (addUrl && /\b(add|scrape|follow)\b/.test(text) && /\b(compan(?:y|ies)|board|careers?|jobs? page)\b/.test(text)) {
    return {
      intent: "add_company",
      terms: [],
      tier: null,
      level: null,
      status: null,
      companyUrl: addUrl,
      companyName: companyNameFromMessage(message, addUrl),
      reply: "Confirm below and I'll add the company and run a one-off scrape.",
      source: "rules",
    };
  }

  if (/\b(draft|cv|resume|cover letter)\b/.test(text)) {
    return {
      intent: "draft",
      terms: tokenize(text),
      tier: null,
      level: null,
      status: null,
      companyUrl: null,
      companyName: null,
      reply: "Here are matching roles — draft straight from the card.",
      source: "rules",
    };
  }

  const tier = /\btier a\b|\bportugal\b|\bremote (?:europe|eu)\b/.test(text)
    ? ("A" as const)
    : /\btier b\b|\b(?:dublin|london|amsterdam)\b/.test(text)
      ? ("B" as const)
      : /\btier c\b/.test(text)
        ? ("C" as const)
        : null;
  const level = /\b(senior|staff|principal|lead)\b/.test(text) ? ("senior" as const) : /\b(junior|new grad|graduate|entry)\b/.test(text) ? ("junior" as const) : null;

  // Region phrases already encoded by the tier must not become LIKE terms
  // (they would over-filter, e.g. city LIKE '%europe%').
  const searchText = text.replace(/\bremote (?:europe|eu)\b|\bportugal\b/g, " ");
  const terms = tokenize(searchText, DIGEST_WORDS);

  // Digest only wins when nothing meaningful is left to search for.
  if (/\b(digest|what'?s new|whats new|briefing|yesterday|new roles|new jobs|latest)\b/.test(text) && terms.length === 0 && !tier && !level) {
    return { intent: "digest", terms: [], tier: null, level: null, status: null, companyUrl: null, companyName: null, reply: "Here's your latest digest.", source: "rules" };
  }

  if (/\b(pipeline|statuses|status of|applications|tracker|where do i stand|my applications)\b/.test(text)) {
    return { intent: "pipeline", terms: [], tier: null, level: null, status: null, companyUrl: null, companyName: null, reply: "Here's where your applications stand.", source: "rules" };
  }

  if (terms.length > 0 || tier || level) {
    return {
      intent: "search",
      terms,
      tier,
      level,
      status: null,
      companyUrl: null,
      companyName: null,
      reply: "Matching roles:",
      source: "rules",
    };
  }

  return null;
}

function clampIntent(raw: Record<string, unknown>, source: "model"): ChatIntent {
  const intent = ["digest", "search", "track", "draft", "pipeline", "add_company", "unknown"].includes(String(raw.intent))
    ? (String(raw.intent) as ChatIntent["intent"])
    : "unknown";
  const terms = Array.isArray(raw.terms) ? raw.terms.map(String).filter((t) => t.length > 1).slice(0, 6) : [];
  const tier = raw.tier === "A" || raw.tier === "B" || raw.tier === "C" ? raw.tier : null;
  const level = raw.level === "junior" || raw.level === "senior" ? raw.level : null;
  const status = STATUSES.includes(raw.status as TrackStatus) ? (raw.status as TrackStatus) : null;
  const reply = typeof raw.reply === "string" ? raw.reply.slice(0, 300) : "";
  const companyUrl = typeof raw.companyUrl === "string" && /^https?:\/\//i.test(raw.companyUrl) ? raw.companyUrl.slice(0, 300) : null;
  const companyName = typeof raw.companyName === "string" && raw.companyName.trim() ? raw.companyName.trim().slice(0, 80) : null;
  const clamped = intent === "unknown" ? ("search" as ChatIntent["intent"]) : intent;
  return { intent: clamped, terms, tier, level, status, companyUrl, companyName, reply, source };
}

const SYSTEM = `You translate a job-seeker's message into STRICT JSON only, no prose:
{"intent":"digest|search|track|draft|pipeline|add_company","terms":[],"tier":null,"level":null,"status":null,"companyUrl":null,"companyName":null,"reply":"one short sentence"}
- intent digest: wants the daily briefing / what's new. search: looking for roles. track: wants to record an application status. draft: wants a tailored CV. pipeline: wants their application statuses. add_company: wants to add a new company to track/scrape (message contains its careers/board URL).
- companyUrl: the careers/board URL from the message when intent is add_company, else null
- companyName: the company name from the message when intent is add_company, else null
- terms: lowercase search keywords for title/company/city (empty array if none)
- tier: "A" (Portugal/remote-EU), "B" (Dublin/London/Amsterdam), "C" (rest of Europe), else null
- level: "junior" or "senior" if mentioned, else null
- status: one of interested/drafted/applied/interviewing/offer/rejected/withdrawn if tracking, else null
- reply: one short friendly sentence answering the message`;

function extractIntentJson(text: string): Record<string, unknown> | null {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start === -1 || end <= start) return null;
  try {
    const parsed = JSON.parse(text.slice(start, end + 1)) as Record<string, unknown>;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

export interface ParseChatIntentOptions {
  byokCall?: (system: string, user: string) => Promise<string>;
  onByokError?: (err: unknown) => void;
}

export async function parseChatIntent(
  ai: AiLike,
  message: string,
  opts?: ParseChatIntentOptions
): Promise<ChatIntent> {
  const rules = parseIntentRules(message);
  if (rules) return rules;
  const trimmed = message.slice(0, 500);
  if (opts?.byokCall) {
    try {
      const byokText = await opts.byokCall(SYSTEM, trimmed);
      const parsed = extractIntentJson(byokText);
      if (parsed) return { ...clampIntent(parsed, "model"), usedByok: true };
      opts.onByokError?.(new Error("unparseable response"));
    } catch (err) {
      opts.onByokError?.(err);
    }
  }
  try {
    const res = await ai.run(MODEL, {
      messages: [
        { role: "system", content: SYSTEM },
        { role: "user", content: trimmed },
      ],
    });
    const text = res.response ?? res.choices?.[0]?.message?.content ?? "";
    const parsed = extractIntentJson(text);
    if (parsed) return { ...clampIntent(parsed, "model"), usedByok: false };
  } catch {
    // fall through to a plain search so the turn still answers
  }
  return {
    intent: "search",
    terms: tokenize(message),
    tier: null,
    level: null,
    status: null,
    companyUrl: null,
    companyName: null,
    reply: "Matching roles:",
    source: "rules",
  };
}
