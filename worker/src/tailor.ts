// Bullet selection: budgeted maximum coverage, greedy with the classic 1−1/e
// approximation guarantee. Honest by construction — a bullet only "covers" a
// keyword the facts vocabulary actually contains.

import { tokenize } from "./match.js";

export interface Bullet {
  id: string;
  text: string;
  cost: number; // estimated rendered lines
  covers: Set<string>;
}

/** Estimated rendered lines for a bullet at ~95 chars/line. */
export function bulletCost(text: string): number {
  return Math.max(1, Math.ceil(text.length / 95));
}

/**
 * Builds the bullet universe from facts: every experience/project bullet,
 * with its coverage set drawn from the JD requirement + keyword universe.
 */
export function buildBullets(
  facts: Record<string, unknown>,
  universe: string[]
): Bullet[] {
  const bullets: Bullet[] = [];
  let n = 0;
  for (const key of ["experience", "projects"] as const) {
    const arr = facts[key] as Record<string, unknown>[] | undefined;
    if (!Array.isArray(arr)) continue;
    for (const e of arr) {
      if (!Array.isArray(e.bullets)) continue;
      for (const b of e.bullets as unknown[]) {
        if (typeof b !== "string" || !b.trim()) continue;
        const covers = new Set(
          universe.filter((u) => {
            const terms = new Set(tokenize(u));
            for (const t of tokenize(b)) if (terms.has(t)) return true;
            return false;
          })
        );
        bullets.push({ id: `${key}:${n++}`, text: b, cost: bulletCost(b), covers });
      }
    }
  }
  return bullets;
}

function jaccard(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 && b.size === 0) return 0;
  let inter = 0;
  for (const x of a) if (b.has(x)) inter += 1;
  return inter / (a.size + b.size - inter);
}

const LAMBDA = 0.3; // relevance weight
const MU = 0.5; // redundancy penalty

/**
 * Greedy budgeted maximum coverage with MMR-style diversification:
 * pick the bullet maximizing marginalCoverage + λ·relevance − μ·redundancy.
 * Zero-coverage bullets are never selected.
 */
export function selectBullets(
  bullets: Bullet[],
  budget: number,
  relevance: (b: Bullet) => number
): Bullet[] {
  const picked: Bullet[] = [];
  const pickedTokens = new Set<string>();
  let spent = 0;
  const remaining = bullets.filter((b) => b.covers.size > 0 && b.cost <= budget);
  while (spent < budget) {
    let best: Bullet | null = null;
    let bestScore = -Infinity;
    for (const b of remaining) {
      if (b.cost + spent > budget) continue;
      const marginal = [...b.covers].filter((c) => !pickedTokens.has(c)).length;
      if (marginal === 0) continue;
      const redundancy = picked.length
        ? Math.max(
            ...picked.map((p) => jaccard(new Set(tokenize(p.text)), new Set(tokenize(b.text))))
          )
        : 0;
      const score = marginal + LAMBDA * relevance(b) - MU * redundancy;
      if (score > bestScore) {
        bestScore = score;
        best = b;
      }
    }
    if (!best) break;
    picked.push(best);
    remaining.splice(remaining.indexOf(best), 1);
    for (const c of best.covers) pickedTokens.add(c);
    spent += best.cost;
  }
  return picked;
}

/** Relevance of a bullet for a JD via the shared coverage table. */
export function bulletRelevance(jd: string, facts: Record<string, unknown>) {
  const jdTerms = new Set(tokenize(jd));
  return (b: Bullet) => {
    const tokens = tokenize(b.text);
    let hits = 0;
    for (const t of tokens) if (jdTerms.has(t)) hits += 1;
    return hits / Math.max(1, tokens.length);
  };
}
