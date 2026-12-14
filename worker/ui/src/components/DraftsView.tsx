import React, { useState } from "react";
import { useJobberStore } from "../hooks/useJobberStore";
import { companyInitial, daysAgo, safeUrl } from "../lib/sanitize";
import { DraftRowSkeleton, SkeletonPill } from "./Skeleton";

export const DraftsView: React.FC = () => {
  const {
    state,
    allRolesByUid,
    downloadCvPdf,
    openDraftHtml,
    openBaseCv,
    setView,
  } = useJobberStore();

  const [busyUid, setBusyUid] = useState<string | null>(null);

  const handleDownload = async (uid: string, company: string) => {
    setBusyUid(uid);
    try {
      await downloadCvPdf(uid, company);
    } finally {
      setBusyUid(null);
    }
  };

  return (
    <section className="view-in flex-1 max-w-4xl w-full mx-auto px-4 sm:px-7 py-7 space-y-5">
      <div className="flex items-end justify-between gap-4">
        <h1 className="text-2xl sm:text-3xl font-semibold tracking-[-0.035em]">
          <span className="text-[#8A8A8E]">Tailored CVs,</span>{" "}
          <span className="text-[#0B0B0C]">ready to send.</span>
        </h1>
        {state.loading && state.drafts.length === 0 ? (
          <SkeletonPill />
        ) : (
          <span className="mono text-xs text-[#6A6A74]">
            {state.drafts.length} draft{state.drafts.length === 1 ? "" : "s"}
          </span>
        )}
      </div>

      {/* The base CV every draft starts from */}
      <div className="lj-card p-5 flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-3 min-w-0">
          <div className="squircle w-9 h-9 shrink-0 flex items-center justify-center text-[11px] font-semibold">CV</div>
          <div className="min-w-0">
            <div className="text-sm font-semibold text-[#0B0B0C]">Your base CV</div>
            <div className="text-xs text-[#6A6A74]">Jake&rsquo;s Resume layout · every tailored draft starts from it</div>
          </div>
        </div>
        <button type="button" onClick={openBaseCv} className="cobalt-btn px-4 py-2 rounded-full text-xs font-semibold">
          Open &amp; edit
        </button>
      </div>

      {state.loading && state.drafts.length === 0 ? (
        <div className="space-y-3.5">
          <DraftRowSkeleton />
          <DraftRowSkeleton />
          <DraftRowSkeleton />
        </div>
      ) : state.drafts.length === 0 ? (
        <div className="lj-card p-10 text-center space-y-3">
          <div className="text-base font-semibold text-[#0B0B0C]">
            No CV drafts built yet.
          </div>
          <p className="text-sm text-[#6A6A74]">
            Open any role in your Pipeline and click <strong>Build CV</strong>,
            or upload your CV in Settings first.
          </p>
          <button
            type="button"
            onClick={() => setView("chat")}
            className="cobalt-btn mt-2 px-5 py-2.5 rounded-full text-xs font-semibold"
          >
            Open Chat &rarr;
          </button>
        </div>
      ) : (
        <div className="space-y-3.5">
          {state.drafts.map((d) => {
            const role = allRolesByUid.get(d.job_uid);
            const applyHref = role ? safeUrl(role.url) : "#";
            const fileName = `CV_${d.company.replace(/[^a-zA-Z0-9_-]+/g, "_")}.pdf`;
            const isBusy = busyUid === d.job_uid;

            return (
              <div
                key={d.id}
                className="lj-card p-5 flex flex-wrap items-center justify-between gap-4"
              >
                <div className="flex items-center gap-3 min-w-0">
                  <div className="squircle w-9 h-9 shrink-0 flex items-center justify-center text-xs font-semibold">
                    {companyInitial(d.company)}
                  </div>
                  <div className="min-w-0">
                    <div className="text-sm font-semibold text-[#0B0B0C] truncate">
                      {fileName}
                    </div>
                    <div className="text-xs text-[#6A6A74] truncate">
                      {d.title} &middot; {d.company}
                      {d.created_at ? ` · ${daysAgo(d.created_at)}` : ""}
                    </div>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  {applyHref !== "#" && (
                    <a
                      href={applyHref}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="press px-3.5 py-2 rounded-full bg-[#F4F4F6] hover:bg-[#E7E7EC] text-xs font-semibold text-[#0B0B0C]"
                    >
                      Apply ↗
                    </a>
                  )}
                  <button
                    type="button"
                    onClick={() => void openDraftHtml(d.job_uid, false)}
                    className="press px-3.5 py-2 rounded-full bg-[#F4F4F6] hover:bg-[#E7E7EC] text-xs font-semibold text-[#0B0B0C]"
                  >
                    Open &amp; edit
                  </button>
                  <button
                    type="button"
                    disabled={isBusy}
                    onClick={() => void handleDownload(d.job_uid, d.company)}
                    className="cobalt-btn px-4 py-2 rounded-full text-xs font-semibold"
                  >
                    {isBusy ? "Downloading…" : "Download PDF"}
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
};
