// Seniority markers. `lead` is only treated as seniority in role-ish uses
// ("Tech Lead", "Lead Engineer"); a bare `lead` also appears in unrelated
// titles such as "Lead Generation Specialist".
const EXCLUDE =
  /\b(senior|snr|sr|staff|principal|manager|director|architect|head of|vp|vice president|distinguished)\b/i;
const LEAD_ROLE =
  /\b(?:(?:tech|technical|team|engineering|squad|project|product|design|technology|development)\s+lead|lead\s+(?:software|engineer|developer|designer|scientist|analyst|architect|consultant|programmer|data|backend|frontend|front-end|back-end|full[- ]?stack|qa|sre|devops|ml|ai|researcher|product|platform|mobile))\b/i;
// Roman-numeral levels (case-sensitive, trailing): "Engineer III/IV/V/VI" are
// treated as senior; I and II stay mid. "L5"+ style levels likewise.
const ROMAN_SENIOR = /\b(?:III|IV|VI?)\s*$/;
const L_LEVEL_SENIOR = /\bL[5-9]\b/;
const JUNIOR =
  /\b(junior|jr|graduate|grad|new grad|entry[- ]level|early career|intern|trainee|apprentice|associate)\b/i;

export function classifyLevel(title: string): "junior" | "mid" | "senior" | null {
  if (EXCLUDE.test(title) || LEAD_ROLE.test(title) || ROMAN_SENIOR.test(title) || L_LEVEL_SENIOR.test(title)) return "senior";
  if (JUNIOR.test(title)) return "junior";
  return "mid";
}
