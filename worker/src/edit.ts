// Edit-operation protocol (Phase 3, the foundation). The AI returns ops,
// never rewritten blobs; the server validates every op before it is applied
// or streamed. Body blocks are immutable — only Summary and Skills mutate.

export type EditOp =
  | { kind: "replace"; blockId: string; range: [number, number]; text: string }
  | { kind: "insert"; blockId: string; at: number; text: string }
  | { kind: "skills-reorder"; order: Record<string, string[]> };

export const EDITABLE_BLOCKS = new Set(["summary", "skills"]);

export function applyOps(text: string, ops: EditOp[]): string {
  let out = text;
  for (const op of ops) {
    if (op.kind === "replace" && Array.isArray(op.range)) {
      const [start, end] = op.range;
      if (start < 0 || end < start || start > out.length || end > out.length) continue;
      out = out.slice(0, start) + op.text + out.slice(end);
    } else if (op.kind === "insert") {
      const at = op.at;
      if (at < 0 || at > out.length) continue;
      out = out.slice(0, at) + op.text + out.slice(at);
    }
    // skills-reorder is applied at the render level, not on plain text.
  }
  return out;
}

export interface RejectedOp {
  op: EditOp;
  reason: string;
}

export interface ValidationResult {
  ok: boolean;
  reason?: string;
}

const BODY_IMMUTABLE = "Body is immutable — drafts only tailor Summary and Skills.";

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return Boolean(v) && typeof v === "object" && !Array.isArray(v);
}

/**
 * Validates one op against the current block text and the facts. Summary ops
 * must be in range; skills-reorder must be an EXACT permutation of the facts
 * skills groups; anything touching a body block is rejected.
 */
export function validateOp(
  op: EditOp,
  block: string,
  text: string,
  facts: Record<string, unknown>
): ValidationResult {
  if (op.kind === "skills-reorder") {
    if (block !== "skills") return { ok: false, reason: "skills-reorder only applies to the skills block" };
    const skills = facts.skills as Record<string, string[]> | string[] | undefined;
    if (Array.isArray(skills) || !skills || typeof skills !== "object") {
      return { ok: false, reason: "no grouped skills on file" };
    }
    const norm = (xs: string[]) => [...xs].map((x) => x.trim().toLowerCase()).sort();
    for (const [group, items] of Object.entries(op.order)) {
      const current = skills[group];
      if (!Array.isArray(current)) return { ok: false, reason: `unknown skills group ${group}` };
      if (!Array.isArray(items) || items.length !== current.length) {
        return { ok: false, reason: `skills-reorder for ${group} must be an exact permutation of the facts` };
      }
      if (JSON.stringify(norm(items)) !== JSON.stringify(norm(current.map(String)))) {
        return { ok: false, reason: `skills-reorder for ${group} contains skills not in the facts` };
      }
    }
    return { ok: true };
  }
  if (op.kind === "replace" || op.kind === "insert") {
    if (op.blockId !== "summary" || block !== "summary") {
      return { ok: false, reason: BODY_IMMUTABLE };
    }
    if (typeof op.text !== "string") return { ok: false, reason: "op.text must be a string" };
    if (op.kind === "replace") {
      const [start, end] = op.range ?? [-1, -1];
      if (!Array.isArray(op.range) || start < 0 || end < start || start > text.length || end > text.length) {
        return { ok: false, reason: `range [${start}, ${end}] out of bounds for summary (${text.length} chars)` };
      }
    } else if (op.at < 0 || op.at > text.length) {
      return { ok: false, reason: `insert at ${op.at} out of bounds for summary (${text.length} chars)` };
    }
    return { ok: true };
  }
  return { ok: false, reason: `unknown op kind ${JSON.stringify((op as Record<string, unknown>).kind)}` };
}

/** Parses the model's STRICT JSON reply into validated ops + rejections. */
export function parseEditOpsResponse(
  text: string,
  block: string,
  currentText: string,
  facts: Record<string, unknown>
): { ops: EditOp[]; rejected: RejectedOp[] } {
  const start = text.indexOf("[");
  const end = text.lastIndexOf("]");
  const ops: EditOp[] = [];
  const rejected: RejectedOp[] = [];
  let raw: unknown[] = [];
  if (start !== -1 && end > start) {
    try {
      raw = JSON.parse(text.slice(start, end + 1)) as unknown[];
    } catch {
      return { ops, rejected: [{ op: { kind: "insert", blockId: block, at: 0, text: "" }, reason: "unparseable ops array" }] };
    }
  }
  let working = currentText;
  for (const r of raw) {
    if (!isPlainObject(r)) continue;
    const kind = r.kind;
    let op: EditOp | null = null;
    if (kind === "replace" && typeof r.text === "string" && Array.isArray(r.range)) {
      op = { kind: "replace", blockId: String(r.blockId ?? block), range: [Number(r.range[0]), Number(r.range[1])], text: String(r.text) };
    } else if (kind === "insert" && typeof r.text === "string") {
      op = { kind: "insert", blockId: String(r.blockId ?? block), at: Number(r.at ?? 0), text: String(r.text) };
    } else if (kind === "skills-reorder" && isPlainObject(r.order)) {
      const order: Record<string, string[]> = {};
      for (const [g, items] of Object.entries(r.order)) {
        if (Array.isArray(items)) order[g] = items.map(String);
      }
      op = { kind: "skills-reorder", order };
    }
    if (!op) {
      rejected.push({ op: { kind: "insert", blockId: block, at: 0, text: "" }, reason: `unsupported op: ${JSON.stringify(kind)}` });
      continue;
    }
    const v = validateOp(op, op.kind === "skills-reorder" ? "skills" : block, working, facts);
    if (v.ok) {
      ops.push(op);
      if (op.kind !== "skills-reorder") working = applyOps(working, [op]);
    } else {
      rejected.push({ op, reason: v.reason ?? "invalid op" });
    }
  }
  return { ops, rejected };
}

export const EDIT_SYSTEM_PROMPT =
  'You edit ONE block of a CV. Return STRICT JSON only, no prose, no markdown fences: an array of edit operations against the current block text. Use ONLY facts provided. For the Summary: minimal edits, keep every number. For Skills: only reorder/promote existing items — never add. Ops: {"kind":"replace","blockId":"summary","range":[start,end],"text":"..."} (char offsets in the current summary text), {"kind":"insert","blockId":"summary","at":n,"text":"..."}, or {"kind":"skills-reorder","order":{"Languages":["Java","Go",...]}} (exact permutation of the skills given). Return [] if the instruction needs anything else.';
