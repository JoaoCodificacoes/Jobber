export interface RawJob {
  externalId: string;
  title: string;
  locationText: string;
  url: string;
  description?: string; // some boards include it in the light list call (Ashby descriptionPlain)
  publishedAt?: number | null; // epoch seconds from the board; null when unknown
}

export interface NormalizedJob {
  board: string; // `${boardType}:${slug}`
  jobId: string;
  title: string;
  locationText: string;
  country: string | null; // ISO 3166-1 alpha-2 or "remote-eu"
  city: string | null; // raw location text for now; proper extraction in Step 3
  tier: "A" | "B" | "C" | null; // null = outside Europe -> dropped
  level: "junior" | "mid" | "senior" | null;
  categories: string[]; // multi-label: ["Engineering", "AI", "Big Tech", ...]
  url: string;
  repostHash: string; // list-level hash; description re-hash lands with Step 3
  publishedAt: number | null; // board-provided posting date; null when unknown
}

export interface Env {
  SCRAPE_QUEUE: Queue<ScrapeMessage>;
  DB: D1Database;
  AI: Ai;
  BROWSER: import("@cloudflare/puppeteer").Browser;
  ASSETS: { fetch(request: Request): Promise<Response> };
  SELF: Fetcher;                 // service binding to this worker (queue -> fetch-context browser scrapes)
  WORKER_ORIGIN: string;         // [var] public origin of this worker (Clerk allowed origins)
  DIGEST_TOKEN?: string;
  MCP_TOKEN?: string;            // dedicated /mcp bearer secret: owner profile, non-admin, invalid elsewhere (src/mcp.ts)
  CLERK_SECRET_KEY?: string;
  CLERK_FAPI_HOST?: string;      // [var] - public by design
  CLERK_AUTHORIZED_PARTIES?: string; // [var] comma-separated allowed JWT azp origins
  CLERK_PUBLISHABLE_KEY?: string; // [var] - public by design
  SCRAPINGANT_API_KEY?: string; // residential proxy for Greenhouse boards (datacenter-egress blocked)
  SCRAPER_API_KEY?: string;      // alternative: ScraperAPI
  RETAIN_RUNS_DAYS?: string;       // [var] optional, default 60
  RETAIN_DIGESTS_DAYS?: string;    // [var] optional, default 90
  RETAIN_DRAFTS_PER_JOB?: string;  // [var] optional, default 3
  BYOK_MASTER_KEY?: string;      // AES-GCM master key for stored BYOK provider keys (DESIGN.md §5)
  RL_STRICT?: RateLimit;         // [[ratelimits]] 10/min: /chat, /draft generation, PUT /ai/providers (DESIGN.md §7)
  RL_READ?: RateLimit;           // [[ratelimits]] 120/min: read APIs
}

export interface ScrapeMessage {
  type: "company" | "digest";
  companyId?: number;
  roundId?: number;   // scrape_rounds.id (absent on messages from before rounds existed)
  fallback?: boolean; // delayed safety-net digest message
}
