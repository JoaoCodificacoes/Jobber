// Pure edit-operation reducer (Phase 3). The animation player reads from this;
// it mirrors worker/src/edit.ts (exhaustively tested there) so the browser
// applies exactly the ops the server validated.

export type EditOp =
  | { kind: "replace"; blockId: string; range: [number, number]; text: string }
  | { kind: "insert"; blockId: string; at: number; text: string }
  | { kind: "skills-reorder"; order: Record<string, string[]> };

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

export function flatOrderFromOps(ops: EditOp[]): string[] {
  const reorder = ops.find((o) => o.kind === "skills-reorder");
  return reorder && reorder.kind === "skills-reorder" ? Object.values(reorder.order).flat() : [];
}
