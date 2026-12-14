# Jobber

**Live app:** https://jobber-pipeline.joao-david-ferreira14.workers.dev

Jobber is a €0-by-default, Europe-wide job pipeline that runs entirely on the
Cloudflare free tier. Every morning it scrapes ~250 company job boards,
normalizes and scores new postings against your profile, sends you a tiered
digest in a chat-first UI, drafts a tailored CV per job, and tracks your
applications — end to end:

**Default CV → select company → draft CV → apply → track apply**

- [DESIGN.md](DESIGN.md) — the full worked design (v2)
- [config.schema.md](config.schema.md) — `companies.json`, the core config
- [worker/README.md](worker/README.md) — deploy, secrets, local dev

## How it works, end to end

```mermaid
flowchart TD
    subgraph ingest["① Fetch companies (daily cron 04:00 UTC)"]
        CRON["Cron trigger"] --> Q["Queue: 1 msg / company (~250)"]
        Q --> C["Consumer batch (≤5)"]
        C --> JSON["JSON boards: greenhouse / ashby / lever / smartrecruiters / workable / workday / atlassian / json-api"]
        C --> BR["Browser-only boards: Cloudflare Browser Rendering (headless Chromium, rendered-DOM extraction)"]
        JSON & BR --> NORM["normalize → country/city/tier → level classifier"]
        NORM --> HASH{"content hash seen?"}
        HASH -- "yes" --> BUMP["bump last_seen, done (no AI spend)"]
        HASH -- "no" --> GATE{"tier + level + dealbreakers pass?"}
        GATE -- "no" --> STORE["store, done (no Neurons on rejects)"]
        GATE -- "yes" --> AI["fetch description → Workers AI score + extract → Vectorize"]
        AI --> DIG["Sentinel msg → tiered digest (A: PT/remote-EU, B: IE/GB/NL, C: rest)"]
    end

    subgraph you["② Your pipeline (chat-first UI, Clerk auth)"]
        DIG --> CHAT["Chat: digest, natural-language search, confirm-before-act"]
        CHAT --> CV["Base CV — parsed once into a structured document, edited in the in-app editor"]
        CV --> PICK["Select company / job"]
        PICK --> DRAFT["Draft CV — AI tailors summary + skill order from a compact brief; edit with AI help in-app (Workers AI free default, BYOK optional)"]
        DRAFT --> PDF["PDF on demand — Browser Rendering: Jake's Resume layout, ATS-safe single-column A4"]
        PDF --> APPLY["You press Submit — Jobber prefills/drafts, never auto-applies"]
        APPLY --> TRACK["Track apply — Applications status board in D1, per-profile scoped"]
    end

    subgraph infra["Infrastructure (all Cloudflare free tier)"]
        D1[("D1: companies, jobs, scores, drafts, applications, runs")]
        VEC[("Vectorize: semantic job search")]
        Q2[("Queues + DLQ: scrape fan-out, dead-letter visibility")]
        BROWS[("Browser Rendering: PDFs + headless sites")]
        WAI[("Workers AI: scoring & drafting")]
    end

    STORE -.-> D1
    AI -.-> D1
    AI -.-> VEC
    C -.-> Q2
    DRAFT -.-> D1
    TRACK -.-> D1
    PDF -.-> BROWS
    BR -.-> BROWS
    AI -.-> WAI
```

## The pieces, briefly

| Piece | What it does |
|---|---|
| **companies.json** | The core config. Adding a company is a JSON edit, never a code change; board quirks live in `config`, not fetcher branches. |
| **Fetch layer** | Direct JSON endpoints per ATS board; browser-only boards go through Cloudflare Browser Rendering with rendered-DOM extraction (the Apple case). |
| **Content hashing** | Two-key scheme (`list_hash` → `repost_hash`) skips rescoring known jobs entirely; reposts in new locations are intentionally rescored. |
| **AI layer** | Scoring always on free Workers AI (bulk never burns user money); drafts prefer your own BYOK key when configured, with graceful fallback. |
| **CV pipeline** | Your CV is parsed once (every line checked against the source) into a structured document in D1 → view, edit and AI-edit it in the app (Jake's Resume layout) → per-job drafts are documents too → PDF regenerated on demand via Browser Rendering. |
| **Applications** | Draft/prefill only — you press Submit. Status is tracked per profile in D1. |

## Principles

- **€0 by default.** Free-tier everything; BYOK is opt-in twice (key configured AND chosen per use).
- **Confirm before act.** The chat proposes; you confirm. No silent applications, no hidden spends.
- **Config over code.** Boards, quirks, tiers, and strip-lists are data in the repo.

## Repo layout

```
companies.json        # core config: the company list
config.schema.md     # how to add a company / board quirks
DESIGN.md            # full worked design
schema/              # D1 schema
worker/              # Cloudflare Worker (cron, queue, chat UI, drafts)
tools/               # discovery / import / validation scripts
```
