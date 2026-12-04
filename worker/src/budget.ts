// Per-invocation subrequest accounting.
//
// Workers on the free plan may make at most 50 subrequests per invocation;
// past that the runtime throws mid-run. Instead of estimating how many
// requests a board's list fetch will take, every outbound fetch goes through
// `budget.fetch` (counted) and every other subrequest-costing call (Workers AI
// runs) claims a slot with `budget.take()` first, so later stages
// (description fetches, scoring) see exactly what is left.

export const FREE_PLAN_SUBREQUEST_LIMIT = 50;

export class BudgetExhaustedError extends Error {
  constructor(limit: number) {
    super(`subrequest budget exhausted (limit ${limit})`);
    this.name = "BudgetExhaustedError";
  }
}

export interface Budget {
  /** Counting fetch: rejects with BudgetExhaustedError once the limit is reached. */
  fetch: typeof fetch;
  /** Claim n slots (e.g. an AI call). Returns false and claims nothing if fewer remain. */
  take(n?: number): boolean;
  remaining(): number;
  used(): number;
  readonly limit: number;
}

export function createBudget(
  limit: number,
  baseFetch: typeof fetch = (input, init) => globalThis.fetch(input, init)
): Budget {
  let used = 0;
  const take = (n = 1): boolean => {
    if (n < 0 || used + n > limit) return false;
    used += n;
    return true;
  };
  const countedFetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    if (!take(1)) return Promise.reject(new BudgetExhaustedError(limit));
    return baseFetch(input, init);
  }) as typeof fetch;
  return {
    fetch: countedFetch,
    take,
    remaining: () => limit - used,
    used: () => used,
    limit,
  };
}
