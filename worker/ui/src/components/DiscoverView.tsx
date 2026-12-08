import React, { useMemo, useState } from "react";
import { useJobberStore } from "../hooks/useJobberStore";
import { companyInitial, daysAgo } from "../lib/sanitize";
import { DiscoverCardSkeleton, SkeletonPill } from "./Skeleton";
import type { UnifiedRole } from "../types";

export const DiscoverView: React.FC = () => {
  const {
    state,
    discoverRoles,
    openDiscoverSheet,
    markInterested,
    passRole,
    setView,
  } = useJobberStore();

  const [query, setQuery] = useState("");
  const [cityFilter, setCityFilter] = useState("ALL");
  const [catFilter, setCatFilter] = useState("ALL");
  const [exiting, setExiting] = useState<Record<string, "interest" | "pass">>({});

  const cities = useMemo(() => {
    const counts = new Map<string, number>();
    for (const r of discoverRoles) {
      if (r.city) counts.set(r.city, (counts.get(r.city) ?? 0) + 1);
    }
    return [...counts.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 18)
      .map(([c]) => c);
  }, [discoverRoles]);

  const categories = useMemo(() => {
    const set = new Set<string>();
    for (const r of discoverRoles) {
      for (const c of r.categories) set.add(c);
    }
    return [...set].sort();
  }, [discoverRoles]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return discoverRoles.filter((r) => {
      if (cityFilter !== "ALL" && r.city !== cityFilter) return false;
      if (catFilter !== "ALL" && !r.categories.includes(catFilter)) return false;
      if (q) {
        const hay = `${r.title} ${r.company} ${r.city} ${r.country ?? ""} ${r.categories.join(" ")}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [discoverRoles, query, cityFilter, catFilter]);

  const [visibleCount, setVisibleCount] = useState(60);
  const shown = useMemo(() => filtered.slice(0, visibleCount), [filtered, visibleCount]);

  const handleInterest = (e: React.MouseEvent, role: UnifiedRole) => {
    e.stopPropagation();
    setExiting((prev) => ({ ...prev, [role.uid]: "interest" }));
    window.setTimeout(() => {
      void markInterested(role);
      setExiting((prev) => {
        const next = { ...prev };
        delete next[role.uid];
        return next;
      });
    }, 180);
  };

  const handlePass = (e: React.MouseEvent, role: UnifiedRole) => {
    e.stopPropagation();
    setExiting((prev) => ({ ...prev, [role.uid]: "pass" }));
    window.setTimeout(() => {
      passRole(role);
      setExiting((prev) => {
        const next = { ...prev };
        delete next[role.uid];
        return next;
      });
    }, 160);
  };

  return (
    <section className="view-in flex-1 max-w-5xl w-full mx-auto px-4 sm:px-7 py-7 space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <h1 className="text-2xl sm:text-3xl font-semibold tracking-[-0.035em] leading-tight">
          <span className="text-[#8A8A8E]">Software engineering</span>{" "}
          <span className="text-[#0B0B0C]">across Europe.</span>
        </h1>
        {state.loading && discoverRoles.length === 0 ? (
          <SkeletonPill />
        ) : (
          <span className="mono text-xs text-[#6A6A74]">
            {`${filtered.length} new role${filtered.length === 1 ? "" : "s"} to review`}
          </span>
        )}
      </div>

      {/* Search + Filters */}
      <div className="flex flex-wrap items-center gap-2.5">
        <div className="flex-1 min-w-[200px] lj-card !rounded-2xl px-3.5 py-2.5 flex items-center gap-2.5">
          <svg
            className="w-4 h-4 text-[#8A8A8E] shrink-0"
            fill="none"
            stroke="currentColor"
            strokeWidth={2}
            viewBox="0 0 24 24"
          >
            <circle cx="11" cy="11" r="7" />
            <path d="m20 20-3.5-3.5" />
          </svg>
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search role, company, Go, Rust, Paris…"
            className="w-full bg-transparent text-sm text-[#0B0B0C] placeholder-[#8A8A8E] outline-none"
          />
        </div>

        <select
          aria-label="Filter by European hub"
          value={cityFilter}
          onChange={(e) => setCityFilter(e.target.value)}
          className="lj-card !rounded-2xl px-3.5 py-2.5 text-xs sm:text-sm font-medium text-[#0B0B0C] outline-none cursor-pointer"
        >
          <option value="ALL">All EU Hubs</option>
          {cities.map((c) => (
            <option key={c} value={c}>
              {c}
            </option>
          ))}
        </select>

        <select
          aria-label="Filter by track"
          value={catFilter}
          onChange={(e) => setCatFilter(e.target.value)}
          className="lj-card !rounded-2xl px-3.5 py-2.5 text-xs sm:text-sm font-medium text-[#0B0B0C] outline-none cursor-pointer"
        >
          <option value="ALL">All Tracks</option>
          {categories.map((c) => (
            <option key={c} value={c}>
              {c}
            </option>
          ))}
        </select>
      </div>

      {/* Discovery Card Grid */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {state.loading && discoverRoles.length === 0 ? (
          <>
            <DiscoverCardSkeleton />
            <DiscoverCardSkeleton />
            <DiscoverCardSkeleton />
            <DiscoverCardSkeleton />
            <DiscoverCardSkeleton />
            <DiscoverCardSkeleton />
          </>
        ) : filtered.length === 0 ? (
          <div className="col-span-full lj-card p-10 text-center space-y-3">
            <div className="text-base font-semibold text-[#0B0B0C]">
              All caught up on new roles.
            </div>
            <p className="text-sm text-[#6A6A74]">
              Every match has been triaged into your Pipeline or passed.
            </p>
            <button
              type="button"
              onClick={() => setView("pipeline")}
              className="cobalt-btn mt-2 px-5 py-2.5 rounded-full text-xs font-semibold"
            >
              Open Pipeline &rarr;
            </button>
          </div>
        ) : (
          shown.map((r) => {
            const exitState = exiting[r.uid];
            const age = daysAgo(r.postedAt ?? r.firstSeen);
            return (
              <article
                key={r.uid}
                onClick={() => openDiscoverSheet(r.uid)}
                className={[
                  "lj-card cursor-pointer p-5 flex flex-col justify-between gap-4 hover:-translate-y-0.5",
                  exitState === "interest" ? "card-exiting-interest" : "",
                  exitState === "pass" ? "card-exiting-pass" : "",
                ].join(" ")}
              >
                <div className="space-y-3">
                  <div className="flex items-start justify-between gap-3">
                    <div className="flex items-center gap-3 min-w-0">
                      <div className="squircle w-10 h-10 shrink-0 flex items-center justify-center font-semibold text-sm">
                        {companyInitial(r.company)}
                      </div>
                      <div className="min-w-0">
                        <div className="text-sm font-semibold text-[#0B0B0C] truncate">
                          {r.company}
                        </div>
                        <div className="text-xs text-[#6A6A74] truncate">
                          {r.city}
                          {age ? ` · ${age}` : ""}
                        </div>
                      </div>
                    </div>

                    {r.fit != null ? (
                      <span className="mono text-xs font-semibold px-2.5 py-1 rounded-full bg-[#F4F4F6] text-[#0B0B0C] shrink-0">
                        Fit {r.fit}
                      </span>
                    ) : r.tier ? (
                      <span className="mono text-xs font-semibold px-2.5 py-1 rounded-full bg-[#F4F4F6] text-[#5C5C66] shrink-0">
                        Tier {r.tier}
                      </span>
                    ) : null}
                  </div>

                  <div>
                    <h2 className="text-base font-semibold tracking-[-0.018em] text-[#0B0B0C] leading-snug">
                      {r.title}
                    </h2>
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5">
                    {r.categories.slice(0, 4).map((c) => (
                      <span
                        key={c}
                        className="mono text-[11px] px-2.5 py-0.5 rounded-full bg-[#F4F4F6] text-[#5C5C66]"
                      >
                        {c}
                      </span>
                    ))}
                    {r.level && r.level !== "unknown" && (
                      <span className="mono text-[11px] px-2.5 py-0.5 rounded-full bg-[#F4F4F6] text-[#8A8A8E]">
                        {r.level}
                      </span>
                    )}
                  </div>
                </div>

                <div className="flex items-center gap-2 pt-3 border-t border-[#11111A]/[0.06]">
                  <button
                    type="button"
                    onClick={(e) => handlePass(e, r)}
                    className="press h-10 px-4 rounded-full bg-[#F4F4F6] hover:bg-[#E7E7EC] text-[#5C5C66] text-xs font-semibold"
                  >
                    Pass
                  </button>
                  <button
                    type="button"
                    onClick={(e) => handleInterest(e, r)}
                    className="cobalt-btn flex-1 h-10 px-4 rounded-full text-xs font-semibold"
                  >
                    Interested &rarr;
                  </button>
                </div>
              </article>
            );
          })
        )}
        {filtered.length > visibleCount && (
          <button
            type="button"
            onClick={() => setVisibleCount((c) => c + 100)}
            className="lj-card w-full py-3 text-xs font-semibold text-[#0B0B0C]"
          >
            Show more · {filtered.length - visibleCount} remaining
          </button>
        )}
      </div>
    </section>
  );
};
