// The ONLY reader of personal facts (DESIGN.md §6). Facts live in the D1
// `facts` table, never in the (public) repo, and reach nothing public.
export interface CvFacts {
  name: string;
  contact: Record<string, string>;
  location: { city: string; country: string; basis?: string };
  education: { degree: string; school: string; location?: string; dates: string }[];
  skills: Record<string, string[]>;
  summary_signal?: string;
  projects: { name: string; stack: string[]; bullets: string[] }[];
  level?: Record<string, unknown>;
  [key: string]: unknown;
}

export async function loadFacts(db: D1Database, profileId: number): Promise<Record<string, unknown> | null> {
  const row = await db
    .prepare("SELECT facts_json FROM facts WHERE profile_id = ?")
    .bind(profileId)
    .first<{ facts_json: string }>();
  if (!row) return null;
  try {
    return JSON.parse(row.facts_json) as CvFacts;
  } catch {
    return null;
  }
}
