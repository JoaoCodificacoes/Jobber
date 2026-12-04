// Job description storage (job_descriptions table), keyed on the stable
// (board, job_id) pair - not repost_hash, which changes on reposts/edits.
// Descriptions are fetched for scoring anyway; keeping them lets /draft tailor
// the CV summary to the actual posting instead of title/company only.

export const DESCRIPTION_MAX_CHARS = 8000;

export interface DescriptionRow {
  board: string; // `${boardType}:${slug}`
  jobId: string;
  text: string;
  source: string; // e.g. "ashby:list", "greenhouse:job-page"
}

export function clampDescription(text: string): string {
  return text.trim().slice(0, DESCRIPTION_MAX_CHARS);
}

const UPSERT_SQL = `INSERT INTO job_descriptions (board, job_id, text, source, fetched_at)
  VALUES (?, ?, ?, ?, ?)
  ON CONFLICT (board, job_id) DO UPDATE SET
    text = excluded.text, source = excluded.source, fetched_at = excluded.fetched_at
  WHERE job_descriptions.text != excluded.text`;

// Upsert many descriptions with one batched D1 round trip per chunk. Rows with
// an empty text are skipped. Unchanged texts are left alone (fetched_at keeps
// the time the current text was first stored).
export async function saveDescriptions(
  db: D1Database,
  rows: DescriptionRow[],
  nowSec: number = Math.floor(Date.now() / 1000)
): Promise<number> {
  const stmts = rows
    .map((r) => ({ ...r, text: clampDescription(r.text) }))
    .filter((r) => r.text.length > 0)
    .map((r) => db.prepare(UPSERT_SQL).bind(r.board, r.jobId, r.text, r.source, nowSec));
  const CHUNK = 50;
  for (let i = 0; i < stmts.length; i += CHUNK) {
    await db.batch(stmts.slice(i, i + CHUNK));
  }
  return stmts.length;
}

export async function loadDescription(
  db: D1Database,
  board: string,
  jobId: string
): Promise<string | undefined> {
  try {
    const row = await db
      .prepare("SELECT text FROM job_descriptions WHERE board = ? AND job_id = ?")
      .bind(board, jobId)
      .first<{ text: string }>();
    return row?.text || undefined;
  } catch {
    return undefined; // e.g. table not migrated yet: behave as "no description"
  }
}

// Stored description, or - for Greenhouse, whose list call carries none - an
// on-demand fetch of the job page, stored for next time. Never throws: a
// missing description just means the draft falls back to title/company.
export async function getOrFetchDescription(
  db: D1Database,
  board: string,
  jobId: string,
  fetchGreenhouse: (slug: string, jobId: string) => Promise<string | undefined>
): Promise<string | undefined> {
  try {
    const stored = await loadDescription(db, board, jobId);
    if (stored) return stored;
    const [boardType, slug] = board.split(":");
    if (boardType !== "greenhouse" || !slug) return undefined;
    const fetched = await fetchGreenhouse(slug, jobId);
    if (!fetched) return undefined;
    const text = clampDescription(fetched);
    if (!text) return undefined;
    await saveDescriptions(db, [{ board, jobId, text, source: "greenhouse:job-page" }]);
    return text;
  } catch {
    return undefined;
  }
}
