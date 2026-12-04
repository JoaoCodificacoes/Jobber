// Chat intent parsing (DESIGN.md §4): deterministic fast-path first (free),
// small model fallback only when the regexes cannot decide. The parsed intent
// is returned to the UI for confirmation before any write happens.

import { MODEL } from "./ai.js";

export const STATUSES = ["interested", "drafted", "applied", "interviewing", "offer", "rejected", "withdrawn"] as const;
export type TrackStatus = (typeof STATUSES)[number];

export interface ChatIntent {
  intent: "digest" | "search" | "track" | "draft" | "pipeline" | "unknown";
  terms: string[];
  tier: "A" | "B" | "C" | null;
  level: "junior" | "senior" | null;
  status: TrackStatus | null;
  reply: string;
  source: "rules" | "model";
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
    return { intent: "digest", terms: [], tier: null, level: null, status: null, reply: "Here's your latest digest.", source: "rules" };
  }

  if (/\b(pipeline|statuses|status of|applications|tracker|where do i stand|my applications)\b/.test(text)) {
    return { intent: "pipeline", terms: [], tier: null, level: null, status: null, reply: "Here's where your applications stand.", source: "rules" };
  }

  if (terms.length > 0 || tier || level) {
    return {
      intent: "search",
      terms,
      tier,
      level,
      status: null,
      reply: "Matching roles:",
      source: "rules",
    };
  }

  return null;
}

function clampIntent(raw: Record<string, unknown>, source: "model"): ChatIntent {
  const intent = ["digest", "search", "track", "draft", "pipeline", "unknown"].includes(String(raw.intent))
    ? (String(raw.intent) as ChatIntent["intent"])
    : "unknown";
  const terms = Array.isArray(raw.terms) ? raw.terms.map(String).filter((t) => t.length > 1).slice(0, 6) : [];
  const tier = raw.tier === "A" || raw.tier === "B" || raw.tier === "C" ? raw.tier : null;
  const level = raw.level === "junior" || raw.level === "senior" ? raw.level : null;
  const status = STATUSES.includes(raw.status as TrackStatus) ? (raw.status as TrackStatus) : null;
  const reply = typeof raw.reply === "string" ? raw.reply.slice(0, 300) : "";
  return { intent: intent === "unknown" ? "search" : intent, terms, tier, level, status, reply, source };
}

const SYSTEM = `You translate a job-seeker's message into STRICT JSON only, no prose:
{"intent":"digest|search|track|draft|pipeline","terms":[],"tier":null,"level":null,"status":null,"reply":"one short sentence"}
- intent digest: wants the daily briefing / what's new. search: looking for roles. track: wants to record an application status. draft: wants a tailored CV. pipeline: wants their application statuses.
- terms: lowercase search keywords for title/company/city (empty array if none)
- tier: "A" (Portugal/remote-EU), "B" (Dublin/London/Amsterdam), "C" (rest of Europe), else null
- level: "junior" or "senior" if mentioned, else null
- status: one of interested/drafted/applied/interviewing/offer/rejected/withdrawn if tracking, else null
- reply: one short friendly sentence answering the message`;

export async function parseChatIntent(ai: AiLike, message: string): Promise<ChatIntent> {
  const rules = parseIntentRules(message);
  if (rules) return rules;
  try {
    const res = await ai.run(MODEL, {
      messages: [
        { role: "system", content: SYSTEM },
        { role: "user", content: message.slice(0, 500) },
      ],
    });
    const text = res.response ?? res.choices?.[0]?.message?.content ?? "";
    const start = text.indexOf("{");
    const end = text.lastIndexOf("}");
    if (start !== -1 && end > start) {
      const parsed = JSON.parse(text.slice(start, end + 1)) as Record<string, unknown>;
      return clampIntent(parsed, "model");
    }
  } catch {
    // fall through to a plain search so the turn still answers
  }
  return {
    intent: "search",
    terms: tokenize(message),
    tier: null,
    level: null,
    status: null,
    reply: "Matching roles:",
    source: "rules",
  };
}
