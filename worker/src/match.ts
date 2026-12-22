// Shared coverage engine (DESIGN.md: deterministic core, AI as mapper).
// BM25-grounded, code-verified, explainable. The same engine scores jobs for
// the user (Phase 1) and tailors the CV for the job (Phase 2/3).

export interface KeywordMatch {
  term: string;
  inFacts: boolean;
  evidence?: string;
}

const STOPWORDS = new Set([
  "the", "a", "an", "and", "or", "of", "in", "on", "for", "with", "to", "at", "by",
  "is", "are", "as", "your", "our", "you", "we", "be", "will", "that", "this",
  "from", "plus", "years", "year", "experience", "work", "working", "using",
  "strong", "good", "great", "etc", "any", "all", "new", "who", "their", "has",
]);

// Alias record: job-description spelling -> facts spelling (normalized).
const ALIASES: Record<string, string> = {
  js: "javascript",
  ts: "typescript",
  k8s: "kubernetes",
  postgres: "postgresql",
  "postgress": "postgresql",
  "node.js": "nodejs",
  node: "nodejs",
  "react.js": "react",
  reactjs: "react",
  "vue.js": "vuejs",
  golang: "go",
  "c++": "cpp",
  "c#": "csharp",
  ".net": "dotnet",
  "next.js": "nextjs",
  aws: "aws",
  gcp: "gcp",
  oop: "oop",
};

export function normalizeTerm(s: string): string {
  let t = String(s ?? "").toLowerCase().replace(/[^\p{L}\p{N}+#.]+/gu, " ").trim();
  t = t.replace(/\s+/g, " ");
  return ALIASES[t] ?? t;
}

export function tokenize(text: string): string[] {
  return normalizeTerm(text)
    .split(" ")
    .filter((t) => t.length >= 2 && !STOPWORDS.has(t));
}

/** skills ∪ stacks ∪ bullet tokens — the vocabulary of what the user did. */
export function factVocabulary(facts: Record<string, unknown>): string[] {
  const vocab = new Set<string>();
  const addPhrase = (s: unknown) => {
    if (typeof s !== "string") return;
    const t = s.trim();
    if (!t) return;
    vocab.add(normalizeTerm(t));
    for (const w of tokenize(t)) vocab.add(w);
  };
  const skills = facts.skills as Record<string, string[]> | string[] | undefined;
  if (Array.isArray(skills)) skills.forEach(addPhrase);
  else if (skills && typeof skills === "object") {
    for (const items of Object.values(skills)) if (Array.isArray(items)) items.forEach(addPhrase);
  }
  for (const key of ["experience", "projects"] as const) {
    const arr = facts[key] as Record<string, unknown>[] | undefined;
    if (!Array.isArray(arr)) continue;
    for (const e of arr) {
      if (Array.isArray(e.stack)) (e.stack as unknown[]).forEach(addPhrase);
      if (Array.isArray(e.bullets)) (e.bullets as unknown[]).forEach(addPhrase);
      addPhrase(e.role);
    }
  }
  return [...vocab].filter(Boolean);
}

/** Standard BM25 (k1=1.2, b=0.75) of one query against each doc. */
export function bm25Scores(query: string, docs: string[], k1 = 1.2, b = 0.75): number[] {
  const terms = tokenize(query);
  const docTokens = docs.map((d) => tokenize(d));
  const N = docs.length || 1;
  const avgdl = docTokens.reduce((a, t) => a + t.length, 0) / N || 1;
  const df = new Map<string, number>();
  for (const tokens of docTokens) {
    for (const t of new Set(tokens)) df.set(t, (df.get(t) ?? 0) + 1);
  }
  return docTokens.map((tokens) => {
    const tf = new Map<string, number>();
    for (const t of tokens) tf.set(t, (tf.get(t) ?? 0) + 1);
    let score = 0;
    for (const q of terms) {
      const f = tf.get(q);
      if (!f || f === 0) continue;
      const idf = Math.log(1 + (N - (df.get(q) ?? 0) + 0.5) / ((df.get(q) ?? 0) + 0.5));
      score += idf * ((f * (k1 + 1)) / (f + k1 * (1 - b + (b * tokens.length) / avgdl)));
    }
    return score;
  });
}

/** Per-requirement: does the user's facts vocabulary cover it? */
export function coverageTable(requirements: string[], facts: Record<string, unknown>): KeywordMatch[] {
  const vocab = new Set(factVocabulary(facts));
  return requirements.map((req) => {
    const terms = tokenize(req);
    const hit = terms.find((t) => vocab.has(t));
    return { term: String(req), inFacts: Boolean(hit), evidence: hit };
  });
}

/** Word-boundary match of any exclude_levels entry against a job title. */
export function levelExcluded(title: string, excludeLevels: string[]): boolean {
  return excludeLevels.some((lvl) => {
    const l = lvl.trim().toLowerCase();
    if (!l) return false;
    try {
      return new RegExp(`(^|[^\\p{L}])${l.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}([^\\p{L}]|$)`, "iu").test(title);
    } catch {
      return title.toLowerCase().includes(l);
    }
  });
}

/**
 * Bounded facts digest for prompts: skills groups + role titles + top bullet
 * keywords. Never the full facts — the model sees a summary, not the CV.
 */
export function factsDigest(facts: Record<string, unknown>): string {
  const lines: string[] = [];
  const skills = facts.skills as Record<string, string[]> | string[] | undefined;
  if (Array.isArray(skills)) lines.push(`skills: ${skills.join(", ")}`);
  else if (skills && typeof skills === "object") {
    for (const [group, items] of Object.entries(skills)) {
      if (Array.isArray(items) && items.length) lines.push(`${group}: ${items.join(", ")}`);
    }
  }
  const roles: string[] = [];
  for (const key of ["experience", "projects"] as const) {
    const arr = facts[key] as Record<string, unknown>[] | undefined;
    if (!Array.isArray(arr)) continue;
    for (const e of arr) if (typeof e.role === "string" && e.role) roles.push(`${e.role}${e.company ? ` @ ${e.company}` : ""}`);
  }
  if (roles.length) lines.push(`roles: ${roles.slice(0, 8).join("; ")}`);
  const bulletKeywords = new Map<string, number>();
  for (const key of ["experience", "projects"] as const) {
    const arr = facts[key] as Record<string, unknown>[] | undefined;
    if (!Array.isArray(arr)) continue;
    for (const e of arr) {
      if (!Array.isArray(e.bullets)) continue;
      for (const b of e.bullets as unknown[]) {
        if (typeof b !== "string") continue;
        for (const t of new Set(tokenize(b))) {
          if (t.length < 3) continue;
          bulletKeywords.set(t, (bulletKeywords.get(t) ?? 0) + 1);
        }
      }
    }
  }
  const top = [...bulletKeywords.entries()].sort((a, b) => b[1] - a[1]).slice(0, 40).map(([t]) => t);
  if (top.length) lines.push(`bullet keywords: ${top.join(", ")}`);
  return lines.join("\n").slice(0, 4000);
}

/** Top BM25-grounded matches between a JD and the facts vocabulary (prompt grounding). */
export function bm25Grounding(jd: string, facts: Record<string, unknown>, n = 15): string[] {
  const vocab = factVocabulary(facts).filter((t) => t.includes(" ") || t.length > 2);
  const docs = vocab.map((v) => v);
  const tokens = tokenize(jd);
  const scores = new Map<string, number>();
  for (const q of new Set(tokens)) {
    let total = 0;
    for (const v of docs) if (v.split(" ").includes(q) || v === q) total += 1;
    if (total > 0) scores.set(q, total);
  }
  const jdCounts = new Map<string, number>();
  for (const t of tokens) jdCounts.set(t, (jdCounts.get(t) ?? 0) + 1);
  return [...jdCounts.entries()]
    .filter(([t]) => scores.has(t))
    .sort((a, b) => b[1] - a[1])
    .slice(0, n)
    .map(([t]) => t);
}

/** Strips tags, decodes entities — ATS sees plain text. */
export function stripHtml(html: string): string {
  return html
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&mdash;/g, "—")
    .replace(/&nbsp;/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function termInText(term: string, text: string): boolean {
  const norm = normalizeTerm(term);
  if (!norm) return false;
  const t = normalizeTerm(text);
  if (t.includes(norm)) {
    try {
      return new RegExp(`(^|[^\\p{L}\\p{N}])${norm.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}([^\\p{L}\\p{N}]|$)`, "iu").test(t);
    } catch {
      return true;
    }
  }
  return false;
}

export interface AtsReport {
  score: number;
  missing: string[];
  covered: string[];
}

/**
 * ATS simulator: per-keyword hit/miss of the JD's requirements (plus JD
 * keywords) against the rendered draft text. The enemy model — used to
 * iterate drafts and render the coverage report.
 */
export function simulateAts(draftText: string, jd: string, requirements: string[]): AtsReport {
  const keywords = requirements.length ? requirements : tokenize(jd).filter((t) => t.length >= 3);
  const hits = keywords.filter((k) => termInText(k, draftText));
  const missing = keywords.filter((k) => !hits.includes(k));
  const total = keywords.length || 1;
  return { score: Math.round((100 * hits.length) / total), missing, covered: hits };
}
