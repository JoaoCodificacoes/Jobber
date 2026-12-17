import React, { useEffect, useRef, useState } from "react";
import type { CompBreakdown, UnifiedRole } from "../types";
import { useJobberStore } from "../hooks/useJobberStore";
import { companyInitial, safeUrl, totalComp } from "../lib/sanitize";
import { ModelPicker } from "./ModelPicker";

interface RoleSheetProps {
  role: UnifiedRole;
}

export const RoleSheet: React.FC<RoleSheetProps> = ({ role }) => {
  const {
    state,
    closeSheet,
    moveRoleToStage,
    removeRoleFromPipeline,
    updateRoleUrl,
    updateRoleComp,
    toggleRoleStep,
    addRoleStep,
    removeRoleStep,
    updateRoleNotesLocal,
    saveRoleNotes,
    downloadCvPdf,
    openDraftHtml,
    showToast,
  } = useJobberStore();

  const [newStep, setNewStep] = useState("");
  const [downloading, setDownloading] = useState(false);
  const notesTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (notesTimerRef.current) window.clearTimeout(notesTimerRef.current);
    };
  }, []);

  const stages = state.stages;
  const stageIdx = Math.max(
    0,
    stages.findIndex((s) => s.id === role.stageId)
  );
  const hasActiveStage = role.stageId != null && stages.some((s) => s.id === role.stageId);
  const fillPct =
    !hasActiveStage
      ? 0
      : stages.length > 1
        ? (stageIdx / (stages.length - 1)) * 100
        : 100;
  const currentStageName =
    stages.find((s) => s.id === role.stageId)?.name ??
    role.backendStatus ??
    "Unassigned";

  const tc = totalComp(role.comp);
  const safeHref = safeUrl(role.url);

  const handleCompChange = (patch: Partial<CompBreakdown>) => {
    updateRoleComp(role.uid, { ...role.comp, ...patch });
  };

  const handleNotesChange = (value: string) => {
    updateRoleNotesLocal(role.uid, value);
    if (notesTimerRef.current) window.clearTimeout(notesTimerRef.current);
    notesTimerRef.current = window.setTimeout(() => {
      void saveRoleNotes(role.uid, value);
    }, 650);
  };

  const handleNotesBlur = () => {
    if (notesTimerRef.current) {
      window.clearTimeout(notesTimerRef.current);
      notesTimerRef.current = null;
    }
    void saveRoleNotes(role.uid, role.notes);
  };

  const handleAddStep = (e: React.FormEvent) => {
    e.preventDefault();
    if (!newStep.trim()) return;
    addRoleStep(role.uid, newStep);
    setNewStep("");
  };

  const handleApplyClick = () => {
    if (role.stageId === "interested" && stages.some((s) => s.id === "applied")) {
      void moveRoleToStage(role.uid, "applied");
      showToast(`Opened ${role.company} listing & moved to Applied`);
    }
  };

  const handleDownloadPdf = async () => {
    setDownloading(true);
    try {
      if (role.cvReady) {
        await downloadCvPdf(role.uid, role.company);
      } else {
        await openDraftHtml(role.uid, true);
      }
    } finally {
      setDownloading(false);
    }
  };

  return (
    <>
      <div className="flex-1 overflow-y-auto p-5 sm:p-6 space-y-5">
        {/* Header */}
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <div className="squircle ui-sq-10 shrink-0 flex items-center justify-center text-sm font-semibold">
              {companyInitial(role.company)}
            </div>
            <div className="min-w-0">
              <div className="text-xs font-semibold text-ink-3 truncate">
                {role.company} &middot; {role.city}
              </div>
              <h2 className="text-lg font-semibold tracking-[-0.02em] text-ink leading-snug">
                {role.title}
              </h2>
            </div>
          </div>
          <button
            type="button"
            aria-label="Close panel"
            onClick={closeSheet}
            className="press ui-sq-8 rounded-full bg-well hover:bg-well-hover flex items-center justify-center text-base text-ink-3 shrink-0"
          >
            &times;
          </button>
        </div>

        {/* Animated Connected-Circle Stage Stepper */}
        <div className="space-y-2 pt-1">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-ink-muted">
              Pipeline Progress
            </span>
            <span className="text-xs font-semibold text-ink">
              {currentStageName}
            </span>
          </div>
          <div className="stage-stepper">
            <div className="stage-track">
              <div className="stage-fill" style={{ width: `${fillPct}%` }} />
            </div>
            <div className="flex items-start justify-between gap-1">
              {stages.map((st, idx) => {
                const done = hasActiveStage && idx <= stageIdx;
                const current = hasActiveStage && idx === stageIdx;
                return (
                  <button
                    key={st.id}
                    type="button"
                    onClick={() => void moveRoleToStage(role.uid, st.id)}
                    className="flex flex-col items-center gap-1.5 min-w-0 flex-1 group"
                  >
                    <span
                      className={[
                        "stage-node w-6 h-6 rounded-full flex items-center justify-center text-2xs font-bold border-2",
                        current ? "current" : "",
                        done
                          ? "bg-primary border-primary text-primary-ink"
                          : "bg-surface border-line-strong text-ink-faint group-hover:border-primary",
                      ].join(" ")}
                    >
                      {done && !current ? "✓" : idx + 1}
                    </span>
                    <span
                      className={[
                        "text-2xs leading-tight text-center truncate w-full",
                        current
                          ? "font-semibold text-ink"
                          : done
                            ? "text-ink-2"
                            : "text-ink-faint",
                      ].join(" ")}
                    >
                      {st.name}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        </div>

        {/* Stored Editable Job Link */}
        <div className="space-y-1.5 pt-2 border-t border-line/[0.08]">
          <div className="flex items-center justify-between">
            <label
              htmlFor="role-url-input"
              className="text-xs font-medium text-ink-muted"
            >
              Job Link
            </label>
            {safeHref !== "#" && (
              <a
                href={safeHref}
                target="_blank"
                rel="noopener noreferrer"
                className="text-xs font-semibold text-ink hover:underline"
              >
                Open listing ↗
              </a>
            )}
          </div>
          <input
            id="role-url-input"
            type="url"
            value={role.url}
            onChange={(e) => updateRoleUrl(role.uid, e.target.value)}
            placeholder="https://company.com/jobs/..."
            className="mono w-full bg-well focus:bg-surface border border-transparent focus:border-primary rounded-xl px-3 py-2 text-xs text-ink-2 outline-none"
          />
        </div>

        {/* Comp / Offer */}
        <div className="space-y-2 pt-2 border-t border-line/[0.08]">
          <div className="flex items-baseline justify-between gap-2">
            <span className="text-xs font-medium text-ink-muted">
              Comp / Offer (k/yr)
            </span>
            <span className="mono text-sm font-bold text-ink">
              Total: {role.comp.currency}
              {tc}k
            </span>
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
            <div>
              <label className="text-xs text-ink-faint block mb-1">Curr</label>
              <select
                value={role.comp.currency}
                onChange={(e) =>
                  handleCompChange({
                    currency: e.target.value as CompBreakdown["currency"],
                  })
                }
                className="w-full bg-well rounded-xl px-2 py-2 text-sm outline-none"
              >
                <option value="€">€</option>
                <option value="£">£</option>
                <option value="$">$</option>
              </select>
            </div>
            <div>
              <label className="text-xs text-ink-faint block mb-1">Base</label>
              <input
                type="number"
                min={0}
                value={role.comp.base || ""}
                onChange={(e) =>
                  handleCompChange({ base: Number(e.target.value) || 0 })
                }
                className="mono w-full bg-well focus:bg-surface border border-transparent focus:border-primary rounded-xl px-2.5 py-2 text-sm outline-none"
              />
            </div>
            <div>
              <label className="text-xs text-ink-faint block mb-1">
                Equity/yr
              </label>
              <input
                type="number"
                min={0}
                value={role.comp.equity || ""}
                onChange={(e) =>
                  handleCompChange({ equity: Number(e.target.value) || 0 })
                }
                className="mono w-full bg-well focus:bg-surface border border-transparent focus:border-primary rounded-xl px-2.5 py-2 text-sm outline-none"
              />
            </div>
            <div>
              <label className="text-xs text-ink-faint block mb-1">Bonus</label>
              <input
                type="number"
                min={0}
                value={role.comp.bonus || ""}
                onChange={(e) =>
                  handleCompChange({ bonus: Number(e.target.value) || 0 })
                }
                className="mono w-full bg-well focus:bg-surface border border-transparent focus:border-primary rounded-xl px-2.5 py-2 text-sm outline-none"
              />
            </div>
          </div>
        </div>

        {/* Interview Steps Checklist */}
        <div className="space-y-2 pt-2 border-t border-line/[0.08]">
          <span className="text-xs font-medium text-ink-muted block">
            Interview Steps
          </span>
          {role.steps.length > 0 && (
            <div className="space-y-1.5">
              {role.steps.map((st, idx) => (
                <label
                  key={`${idx}-${st.text}`}
                  className="flex items-center justify-between gap-2 px-3 py-2 rounded-xl bg-well hover:bg-well-active cursor-pointer"
                >
                  <span
                    className={[
                      "flex items-center gap-2.5 text-sm min-w-0",
                      st.done ? "line-through text-ink-faint" : "text-ink",
                    ].join(" ")}
                  >
                    <input
                      type="checkbox"
                      checked={st.done}
                      onChange={() => toggleRoleStep(role.uid, idx)}
                      className="accent-primary w-4 h-4 shrink-0"
                    />
                    <span className="truncate">{st.text}</span>
                  </span>
                  <button
                    type="button"
                    aria-label={`Remove step ${st.text}`}
                    onClick={(e) => {
                      e.preventDefault();
                      removeRoleStep(role.uid, idx);
                    }}
                    className="text-xs text-ink-faint hover:text-danger px-1 shrink-0"
                  >
                    &times;
                  </button>
                </label>
              ))}
            </div>
          )}
          <form onSubmit={handleAddStep} className="flex gap-2">
            <input
              type="text"
              value={newStep}
              onChange={(e) => setNewStep(e.target.value)}
              placeholder="Add step (e.g. System design, Hiring manager)…"
              className="flex-1 min-w-0 bg-well focus:bg-surface border border-transparent focus:border-primary rounded-xl px-3 py-2 text-xs outline-none"
            />
            <button
              type="submit"
              className="press px-3.5 py-2 rounded-xl bg-primary text-primary-ink text-xs font-semibold"
            >
              Add
            </button>
          </form>
        </div>

        {/* Notes */}
        <div className="space-y-1.5 pt-2 border-t border-line/[0.08]">
          <label
            htmlFor="role-notes-input"
            className="text-xs font-medium text-ink-muted block"
          >
            Notes
          </label>
          <textarea
            id="role-notes-input"
            rows={3}
            value={role.notes}
            onChange={(e) => handleNotesChange(e.target.value)}
            onBlur={handleNotesBlur}
            placeholder="Interviewers, topics asked, deadlines, negotiation notes…"
            className="w-full bg-well focus:bg-surface border border-transparent focus:border-primary rounded-2xl p-3 text-sm leading-relaxed outline-none"
          />
        </div>
      </div>

      {/* Footer: Build CV / Download CV PDF + Apply ↗ + Remove */}
      <div className="shrink-0 px-5 py-3.5 border-t border-line/[0.06] bg-surface-subtle/80 space-y-2">
        {!role.isManual && (
          <div className="flex items-center justify-between gap-2">
            <span className="text-2xs font-medium text-ink-muted">Draft model</span>
            <ModelPicker
              size="xs"
              align="right"
              dropUp
              title="Model used when building a CV draft"
            />
          </div>
        )}
        <div className="flex items-center gap-2">
        {!role.isManual &&
          (role.cvReady ? (
            <button
              type="button"
              disabled={downloading}
              onClick={() => void handleDownloadPdf()}
              className="press h-10 px-4 rounded-full bg-well hover:bg-well-hover text-ink text-xs font-semibold whitespace-nowrap"
            >
              {downloading ? "Downloading…" : "Download CV PDF"}
            </button>
          ) : (
            <button
              type="button"
              disabled={downloading}
              onClick={() => void handleDownloadPdf()}
              className="press h-10 px-4 rounded-full bg-well hover:bg-well-hover text-ink text-xs font-semibold whitespace-nowrap"
            >
              {downloading ? "Building…" : "Build CV"}
            </button>
          ))}

        {safeHref !== "#" ? (
          <a
            href={safeHref}
            target="_blank"
            rel="noopener noreferrer"
            onClick={handleApplyClick}
            className="cobalt-btn flex-1 h-10 rounded-full text-xs font-semibold flex items-center justify-center gap-1"
          >
            Apply ↗
          </a>
        ) : (
          <span className="flex-1 h-10 rounded-full bg-well text-ink-faint text-xs font-semibold flex items-center justify-center">
            No Job Link
          </span>
        )}

        <button
          type="button"
          title="Remove from pipeline"
          aria-label="Remove from pipeline"
          onClick={() => void removeRoleFromPipeline(role.uid)}
          className="press h-10 w-10 rounded-full bg-well hover:bg-danger-soft-hover text-danger text-sm font-semibold flex items-center justify-center shrink-0"
        >
          &times;
        </button>
        </div>
      </div>
    </>
  );
};
