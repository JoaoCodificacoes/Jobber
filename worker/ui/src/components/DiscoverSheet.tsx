import React from "react";
import type { UnifiedRole } from "../types";
import { useJobberStore } from "../hooks/useJobberStore";
import { companyInitial, daysAgo, formatQualityFlags, safeUrl } from "../lib/sanitize";

interface DiscoverSheetProps {
  role: UnifiedRole;
}

export const DiscoverSheet: React.FC<DiscoverSheetProps> = ({ role }) => {
  const { closeSheet, markInterested, passRole } = useJobberStore();
  const href = safeUrl(role.url);
  const age = daysAgo(role.postedAt ?? role.firstSeen);
  const flags = formatQualityFlags(role.qualityFlags);

  return (
    <>
      <div className="flex-1 overflow-y-auto p-5 sm:p-6 space-y-5">
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <div className="squircle w-11 h-11 shrink-0 flex items-center justify-center text-sm font-semibold">
              {companyInitial(role.company)}
            </div>
            <div className="min-w-0">
              <div className="text-xs font-semibold text-[#1E5BFF] truncate">
                {role.company} &middot; {role.city}
              </div>
              <h2 className="text-xl font-semibold tracking-[-0.025em] text-[#0B0B0C] leading-snug mt-0.5">
                {role.title}
              </h2>
            </div>
          </div>
          <button
            type="button"
            aria-label="Close panel"
            onClick={closeSheet}
            className="press w-8 h-8 rounded-full bg-[#F2F2F4] hover:bg-[#E5E5E9] flex items-center justify-center text-base text-[#5C5C66] shrink-0"
          >
            &times;
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {role.fit != null && (
            <span className="mono text-xs font-semibold px-3 py-1 rounded-full bg-[#F4F4F6] text-[#0B0B0C]">
              Fit {role.fit}
              {role.quality != null ? ` / Q${role.quality}` : ""}
            </span>
          )}
          {role.tier && (
            <span className="mono text-xs font-medium px-3 py-1 rounded-full bg-[#F4F4F6] text-[#5C5C66]">
              Tier {role.tier}
            </span>
          )}
          {age && (
            <span className="mono text-xs px-3 py-1 rounded-full bg-[#F4F4F6] text-[#6A6A74]">
              {age}
            </span>
          )}
        </div>

        {role.categories.length > 0 && (
          <div className="pt-2 border-t border-[#11111A]/[0.06] space-y-1.5">
            <div className="text-xs font-medium text-[#8A8A8E]">Categories</div>
            <div className="flex flex-wrap gap-1.5">
              {role.categories.map((c) => (
                <span
                  key={c}
                  className="mono text-xs px-2.5 py-1 rounded-full bg-[#F4F4F6] text-[#3A3A40]"
                >
                  {c}
                </span>
              ))}
            </div>
          </div>
        )}

        {flags && (
          <div className="pt-2 border-t border-[#11111A]/[0.06] space-y-1">
            <div className="text-xs font-medium text-[#8A8A8E]">Notes / Flags</div>
            <div className="mono text-xs text-[#6A6A74]">{flags}</div>
          </div>
        )}

        {href !== "#" && (
          <div className="pt-2 border-t border-[#11111A]/[0.06]">
            <a
              href={href}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#0B0B0C] hover:underline"
            >
              Open original job posting ↗
            </a>
          </div>
        )}

        <div className="bg-[#F4F4F6] rounded-2xl p-4 text-xs text-[#5C5C66] leading-relaxed">
          Clicking <strong className="text-[#0B0B0C]">I&rsquo;m Interested</strong> moves
          this role out of Discover and into your{" "}
          <strong className="text-[#1747D6]">Pipeline</strong> so you can tailor a CV
          PDF, track interview steps, and log comp.
        </div>
      </div>

      <div className="shrink-0 px-5 py-3.5 border-t border-[#11111A]/[0.06] bg-[#F7F7F9]/80 flex items-center justify-between gap-2.5">
        <button
          type="button"
          onClick={() => {
            closeSheet();
            passRole(role);
          }}
          className="press h-11 px-5 rounded-full bg-[#F2F2F4] hover:bg-[#E5E5E9] text-[#5C5C66] text-xs font-semibold"
        >
          Pass
        </button>
        <button
          type="button"
          onClick={() => {
            closeSheet();
            void markInterested(role);
          }}
          className="cobalt-btn flex-1 h-11 rounded-full text-xs font-semibold"
        >
          I&rsquo;m Interested &rarr; Pipeline
        </button>
      </div>
    </>
  );
};
