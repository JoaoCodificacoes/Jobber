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

export interface ScoreRecord {
  fit: number;
  quality: number;
  pay_hint: { currency: string; range: [number, number]; basis: "est" | "posted" | "unknown" };
  quality_flags: string[];
  hard_requirements: string[];
  soft_requirements: string[];
  red_flags: string[];
  company_notes: string;
}

function extractJson(text: string): ScoreRecord | null {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start === -1 || end === -1 || end <= start) return null;
  try {
    return JSON.parse(text.slice(start, end + 1)) as ScoreRecord;
  } catch {
    return null;
  }
}

const SYSTEM = `You score job fit AND opportunity quality for a job seeker. Return STRICT JSON only, no prose, matching exactly:
{"fit":0-100,"quality":0-100,"pay_hint":{"currency":"EUR","range":[0,0],"basis":"est|posted|unknown"},"quality_flags":[],"hard_requirements":[],"soft_requirements":[],"red_flags":[],"company_notes":""}
- fit: how well the role matches the seeker's profile query and level
- quality: is this role worth applying to (pay level vs market, company strength, growth)
- quality_flags from: ["pay-below-floor","below-market-pay","recent-layoffs","acquired","frozen-board","weak-growth"]
- hard_requirements: EXTRACT up to 5 concrete requirements stated in the job description (e.g. "3+ years Java", "Kubernetes in production"). Empty ONLY if the description truly states none.
- soft_requirements: up to 5 nice-to-haves from the description
- red_flags: ONLY observations from the job data itself (e.g. "senior-only team", "on-site 5 days"). NEVER copy the seeker's dealbreakers into red_flags; a dealbreaker hit means lowering fit instead.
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

export async function scoreJob(
  ai: AiLike,
  profile: ProfileConfig,
  job: { title: string; location: string; description?: string; company: string }
): Promise<{ ok: true; record: ScoreRecord } | { ok: false; error: string }> {
  const user = `Profile: ${JSON.stringify({
    query: profile.query,
    levels: profile.levels,
    exclude_levels: profile.exclude_levels,
    dealbreakers: profile.dealbreakers,
  })}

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
    // Binding returns OpenAI-style chat.completion; REST returns {response}.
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
    return { ok: true, record: {
      fit: Math.max(0, Math.min(100, Math.round(parsed.fit ?? 0))),
      quality: Math.max(0, Math.min(100, Math.round(parsed.quality ?? 0))),
      pay_hint: parsed.pay_hint ?? { currency: "EUR", range: [0, 0], basis: "unknown" },
      quality_flags: Array.isArray(parsed.quality_flags) ? parsed.quality_flags : [],
      hard_requirements: Array.isArray(parsed.hard_requirements) ? parsed.hard_requirements : [],
      soft_requirements: Array.isArray(parsed.soft_requirements) ? parsed.soft_requirements : [],
      red_flags: Array.isArray(parsed.red_flags) ? parsed.red_flags : [],
      company_notes: typeof parsed.company_notes === "string" ? parsed.company_notes.slice(0, 300) : "",
    } };
  } catch (err) {
    return { ok: false, error: String(err instanceof Error ? err.message : err).slice(0, 120) };
  }
}

// Budget: cap on scoring calls per queue message (per board per run).
export const MAX_SCORES_PER_BATCH = 40;
