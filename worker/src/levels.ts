const EXCLUDE =
  /\b(senior|staff|principal|lead|manager|director|architect|head of|vp\b|vice president|distinguished)\b/i;
const JUNIOR =
  /\b(junior|graduate|grad\b|new grad|entry[- ]level|entry level|early career|intern|trainee|apprentice|associate)\b/i;

export function classifyLevel(title: string): "junior" | "mid" | "senior" | null {
  if (EXCLUDE.test(title)) return "senior";
  if (JUNIOR.test(title)) return "junior";
  return "mid";
}
