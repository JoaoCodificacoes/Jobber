import { bm25Grounding, factVocabulary, factsDigest, levelExcluded, tokenize } from "./match.js";
// Workers AI scoring (DESIGN.md §5). Small model, one call does fit+quality+extract.
// Cost principle: defaults stay inside the free Neuron quota; the consumer
// caps scores per batch so a flood of new jobs cannot burn the daily budget.

// Catalog-verified 2026-11-30 via cf ai models list; 3.1-8b no longer exists.
export const MODEL = "@cf/mistralai/mistral-small-3.1-24b-instruct";

export interface ProfileConfig {
  query: string;
  roles: string[];
  levels: string[];
  exclude_levels: string[];
  tiers: string[];
  dealbreakers: string[];
}

export const DEFAULT_PROFILE: ProfileConfig = {
  query: "payments / fintech engineering roles (billing, payouts, money movement, ledgers), junior or new grad",
  roles: ["payments", "billing", "payouts", "money movement", "ledger", "fintech", "psp", "checkout"],
  levels: ["junior", "new grad", "graduate", "entry level", "early career", "mid"],
  exclude_levels: ["senior", "staff", "principal", "lead", "manager", "director"],
  tiers: ["A", "B", "C"],
  dealbreakers: ["US-only location", "security clearance required", "internship-only"],
};

export interface Requirement {
  req: string;
  evidence: string;
  weight: "hard" | "soft";
}

export interface FitBreakdown {
  covered: string[];
  missing: string[];
  hard_covered: number;
  hard_total: number;
  soft_covered: number;
  soft_total: number;
  note: string;
}

export interface ScoreRecord {
  fit: number;
  quality: number;
  pay_hint: { currency: string; range: [number, number]; basis: "est" | "posted" | "unknown" };
  quality_flags: string[];
  requirements: Requirement[];
  hard_requirements: string[];
  soft_requirements: string[];
  red_flags: string[];
  company_notes: string;
  level_excluded?: boolean;
  fit_breakdown?: FitBreakdown;
}

const HARD_WEIGHT = 3;
const SOFT_WEIGHT = 1;

function extractJson(text: string): Record<string, unknown> | null {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start === -1 || end === -1 || end <= start) return null;
  try {
    return JSON.parse(text.slice(start, end + 1)) as Record<string, unknown>;
  } catch {
    return null;
  }
}

const SYSTEM = `You analyze a job posting for a job seeker. You do NOT judge fit — a deterministic engine does. Return STRICT JSON only, no prose, matching exactly:
{"requirements":[{"req":"","evidence":"","weight":"hard|soft"}],"quality":0-100,"quality_flags":[],"pay_hint":{"currency":"EUR","range":[0,0],"basis":"est|posted|unknown"},"red_flags":[],"company_notes":""}
- requirements: up to 8 concrete requirements stated in the job description (e.g. "3+ years Java", "Kubernetes in production"). weight "hard" if the description calls it required, "soft" if nice-to-have.
- For each requirement, "evidence" = the seeker fact or skill from the seeker digest that covers it, or exactly "none" if the digest shows nothing that covers it. NEVER invent evidence not present in the digest.
- quality rubric: 90-100 exceptional (top pay, strong growth, great brand), 70-89 good, 50-69 average, below 50 concerning. Anchor to the rubric, do not inflate.
- quality_flags from: ["pay-below-floor","below-market-pay","recent-layoffs","acquired","frozen-board","weak-growth"]
- red_flags: ONLY observations from the job data itself (e.g. "senior-only team", "on-site 5 days"). NEVER copy the seeker's dealbreakers into red_flags.
- Use only information present in the job data; mark unknowns as "unknown"`;

interface AiLike {
  // Method-style call: the binding's run needs its receiver intact
  // (a detached `const r = ai.run; r(...)` throws "Cannot set properties
  // of undefined (setting '#options')" — documented pitfall).
  run(model: string, inputs: Record<string, unknown>): Promise<{
    response?: string;
    choices?: { message?: { content?: string } }[];
  }>;
}

/** Code-checkable dealbreakers (Layer 1) — deterministic, no AI call. */
function dealbreakerExcluded(
  profile: ProfileConfig,
  job: { title: string; location: string; description?: string }
): string | null {
  const loc = `${job.location} ${job.description ?? ""}`.toLowerCase();
  const has = (re: RegExp) => re.test(loc);
  for (const db of profile.dealbreakers) {
    const d = db.toLowerCase();
    if (d.includes("us-only") && has(/\b(us|u\.s\.|usa|united states)\b/) && !has(/\b(remote|europe|eu|portugal|london|dublin|amsterdam|berlin|paris|madrid|barcelona|lisbon)\b/)) {
      return "dealbreaker-us-only";
    }
    if (d.includes("clearance") && has(/security clearance|ts\/sci|top secret/)) return "dealbreaker-clearance";
    if (d.includes("internship") && has(/\binternship\b/) && !has(/\bfull[- ]time\b/)) return "dealbreaker-internship";
  }
  return null;
}

function parseRequirements(v: unknown): Requirement[] {
  if (!Array.isArray(v)) return [];
  const out: Requirement[] = [];
  for (const r of v) {
    if (!r || typeof r !== "object") continue;
    const rec = r as Record<string, unknown>;
    if (typeof rec.req !== "string" || !rec.req.trim()) continue;
    out.push({
      req: rec.req.trim(),
      evidence: typeof rec.evidence === "string" ? rec.evidence.trim() : "none",
      weight: rec.weight === "hard" || rec.weight === "soft" ? rec.weight : "hard",
    });
  }
  return out;
}

/**
 * Fit is computed in CODE from the requirements/evidence table (D4): the AI
 * maps requirements to evidence, this function verifies each claimed
 * evidence actually exists in the facts vocabulary (anti-hallucination) and
 * applies the hard=3 / soft=1 weighting.
 */
export function computeFit(
  requirements: Requirement[],
  facts: Record<string, unknown>
): { fit: number; breakdown: FitBreakdown } {
  const vocab = new Set(factVocabulary(facts));
  const covered: string[] = [];
  const missing: string[] = [];
  let hardCovered = 0, hardTotal = 0, softCovered = 0, softTotal = 0;
  for (const r of requirements) {
    const claimed = r.evidence && r.evidence.toLowerCase() !== "none";
    // The model's claim is verified in code: at least one cited token must
    // exist in the facts vocabulary (anti-hallucination, D4).
    const ok = claimed && tokenize(r.evidence).some((t) => vocab.has(t));
    if (r.weight === "hard") {
      hardTotal += 1;
      if (ok) hardCovered += 1;
    } else {
      softTotal += 1;
      if (ok) softCovered += 1;
    }
    (ok ? covered : missing).push(r.req);
  }
  const totalWeighted = HARD_WEIGHT * hardTotal + SOFT_WEIGHT * softTotal;
  const coveredWeighted = HARD_WEIGHT * hardCovered + SOFT_WEIGHT * softCovered;
  const fit = totalWeighted > 0 ? Math.round((100 * coveredWeighted) / totalWeighted) : 0;
  const breakdown: FitBreakdown = {
    covered,
    missing,
    hard_covered: hardCovered,
    hard_total: hardTotal,
    soft_covered: softCovered,
    soft_total: softTotal,
    note:
      totalWeighted > 0
        ? `covered ${hardCovered}/${hardTotal} hard (weight 3) and ${softCovered}/${softTotal} soft (weight 1) -> fit ${fit}`
        : "no requirements extracted -> fit 0",
  };
  return { fit, breakdown };
}

export async function scoreJob(
  ai: AiLike,
  profile: ProfileConfig,
  job: { title: string; location: string; description?: string; company: string },
  facts?: Record<string, unknown> | null
): Promise<{ ok: true; record: ScoreRecord } | { ok: false; error: string }> {
  // Layer 1: deterministic gates (pre-AI, free — saves Neurons).
  const gated = (flag: string): { ok: true; record: ScoreRecord } => ({
    ok: true,
    record: {
      fit: 0,
      quality: 0,
      pay_hint: { currency: "EUR", range: [0, 0], basis: "unknown" },
      quality_flags: [flag],
      requirements: [],
      hard_requirements: [],
      soft_requirements: [],
      red_flags: [],
      company_notes: "",
      level_excluded: flag === "level-excluded",
      fit_breakdown: {
        covered: [], missing: [], hard_covered: 0, hard_total: 0, soft_covered: 0, soft_total: 0,
        note: `gate: ${flag} -> fit 0 without AI call`,
      },
    },
  });
  if (levelExcluded(job.title, profile.exclude_levels)) return gated("level-excluded");
  const dbHit = dealbreakerExcluded(profile, job);
  if (dbHit) return gated(dbHit);

  const digest = facts ? factsDigest(facts) : "";
  const grounding = facts ? bm25Grounding(`${job.title} ${job.description ?? ""}`, facts) : [];
  const user = `Profile: ${JSON.stringify({
    query: profile.query,
    levels: profile.levels,
    dealbreakers: profile.dealbreakers,
  })}${digest ? `\n\nSeeker digest (the ONLY facts you may cite as evidence):\n${digest}` : ""}${grounding.length ? `\n\nGrounding: JD terms also present in the seeker's facts: ${grounding.join(", ")}` : ""}

Job:
- company: ${job.company}
- title: ${job.title}
- location: ${job.location}
${job.description ? `- description:\n${job.description}` : "- description: (not available; judge from title and location only)"}`;

  try {
    // max_tokens is set explicitly: the default cap truncates long score
    // records mid-JSON (observed: output cut inside pay_hint), and the
    // first{...last} extractor then fails to parse.
    const run = (system: string) =>
      ai.run(MODEL, {
        messages: [
          { role: "system", content: system },
          { role: "user", content: user },
        ],
        max_tokens: 2000,
      });
    const res = await run(SYSTEM);
    let text = res.response ?? res.choices?.[0]?.message?.content ?? "";

    let parsed = extractJson(text);
    if (!parsed) {
      // One retry: some turns come back wrapped in ```json fences or cut at
      // the token cap; the strict no-prose system line is usually enough.
      const retry = await run(`${SYSTEM}\nOutput raw JSON only - no markdown fences, no prose.`);
      text = retry.response ?? retry.choices?.[0]?.message?.content ?? "";
      parsed = extractJson(text);
    }
    if (!parsed) return { ok: false, error: `unparseable: ${text.slice(0, 80)}` };

    const requirements = parseRequirements(parsed.requirements);
    // Layer 2: AI as mapper, code as judge — fit is computed here, never by
    // the model. With no facts on file the table cannot be verified, so fit
    // degrades to 0 with an explanatory breakdown rather than a guess.
    const { fit, breakdown } = facts ? computeFit(requirements, facts) : { fit: 0, breakdown: {
      covered: [], missing: [], hard_covered: 0, hard_total: 0, soft_covered: 0, soft_total: 0,
      note: "no facts on file -> fit 0 (quality still AI-judged)",
    } as FitBreakdown };
    return { ok: true, record: {
      fit: Math.max(0, Math.min(100, fit)),
      quality: Math.max(0, Math.min(100, Math.round(Number(parsed.quality ?? 0) || 0))),
      pay_hint: (parsed.pay_hint as ScoreRecord["pay_hint"]) ?? { currency: "EUR", range: [0, 0], basis: "unknown" },
      quality_flags: Array.isArray(parsed.quality_flags) ? parsed.quality_flags.map(String) : [],
      requirements,
      hard_requirements: requirements.filter((r) => r.weight === "hard").map((r) => r.req),
      soft_requirements: requirements.filter((r) => r.weight === "soft").map((r) => r.req),
      red_flags: Array.isArray(parsed.red_flags) ? parsed.red_flags.map(String) : [],
      company_notes: typeof parsed.company_notes === "string" ? parsed.company_notes.slice(0, 300) : "",
      fit_breakdown: breakdown,
    } };
  } catch (err) {
    return { ok: false, error: String(err instanceof Error ? err.message : err).slice(0, 120) };
  }
}

// Budget: cap on scoring calls per queue message (per board per run).
export const MAX_SCORES_PER_BATCH = 40;
