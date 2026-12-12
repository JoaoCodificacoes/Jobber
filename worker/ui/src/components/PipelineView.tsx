import React, { useEffect, useMemo, useRef, useState } from "react";
import { useJobberStore } from "../hooks/useJobberStore";
import { companyInitial, totalComp } from "../lib/sanitize";
import { PipelineCardSkeleton } from "./Skeleton";
import type { UnifiedRole } from "../types";

interface PipelineCardProps {
  role: UnifiedRole;
  isOffer: boolean;
  isDragging: boolean;
  onClick: () => void;
  onDragStart: (e: React.DragEvent) => void;
  onDragEnd: () => void;
}

const PipelineCard: React.FC<PipelineCardProps> = ({
  role,
  isOffer,
  isDragging,
  onClick,
  onDragStart,
  onDragEnd,
}) => {
  const tc = totalComp(role.comp);
  const doneCount = role.steps.filter((s) => s.done).length;
  const nextStep = role.steps.find((s) => !s.done);

  if (isOffer) {
    return (
      <article
        draggable
        onClick={onClick}
        onDragStart={onDragStart}
        onDragEnd={onDragEnd}
        className={[
          "p-card cobalt-grad cursor-pointer p-4 space-y-2.5",
          isDragging ? "dragging" : "",
        ].join(" ")}
      >
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <div className="w-6 h-6 rounded-md bg-white/20 flex items-center justify-center text-xs font-bold shrink-0">
              {companyInitial(role.company)}
            </div>
            <span className="text-xs font-semibold truncate">{role.company}</span>
          </div>
          {tc > 0 && (
            <span className="mono text-sm font-bold shrink-0">
              {role.comp.currency}
              {tc}k
            </span>
          )}
        </div>
        <div className="text-sm font-semibold leading-snug">{role.title}</div>
        <div className="text-xs opacity-80 truncate">{role.city}</div>
        <div className="flex items-center justify-between pt-1 text-xs opacity-80 border-t border-white/20">
          <span>
            {role.steps.length ? `${doneCount}/${role.steps.length} steps` : "Offer"}
          </span>
          {role.notes ? <span className="italic">Notes</span> : null}
        </div>
      </article>
    );
  }

  return (
    <article
      draggable
      onClick={onClick}
      onDragStart={onDragStart}
      onDragEnd={onDragEnd}
      className={[
        "p-card cursor-pointer p-4 space-y-2",
        isDragging ? "dragging" : "",
      ].join(" ")}
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <div className="squircle w-6 h-6 flex items-center justify-center text-[11px] font-semibold shrink-0">
            {companyInitial(role.company)}
          </div>
          <span className="text-xs font-semibold text-[#3A3A40] truncate">
            {role.company}
          </span>
        </div>
        {tc > 0 ? (
          <span className="mono text-xs font-semibold text-[#0B0B0C] shrink-0">
            {role.comp.currency}
            {tc}k
          </span>
        ) : role.fit != null ? (
          <span className="mono text-[11px] font-medium text-[#6A6A74] shrink-0">
            Fit {role.fit}
          </span>
        ) : null}
      </div>
      <div className="text-sm font-medium text-[#0B0B0C] leading-snug">
        {role.title}
      </div>
      <div className="text-xs text-[#6A6A74] truncate">{role.city}</div>
      {nextStep && (
        <div className="text-xs text-[#3A3A40] bg-[#F4F4F6] rounded-xl px-2.5 py-1.5 truncate">
          Next: {nextStep.text}
        </div>
      )}
      <div className="flex items-center justify-between pt-1 text-xs text-[#8A8A8E]">
        <span>
          {role.steps.length ? `${doneCount}/${role.steps.length} steps` : "No steps"}
        </span>
        <div className="flex items-center gap-2">
          {role.cvReady && (
            <span className="mono text-[10px] font-semibold text-[#0B0B0C]">CV</span>
          )}
          {role.notes ? <span className="italic">Notes</span> : null}
        </div>
      </div>
    </article>
  );
};

export const PipelineView: React.FC = () => {
  const {
    state,
    pipelineRoles,
    closedRoles,
    openRoleSheet,
    openAddRoleSheet,
    removeRoleFromPipeline,
    moveRoleToStage,
    addStage,
    renameStage,
    deleteStage,
  } = useJobberStore();

  const [query, setQuery] = useState("");
  const [showStageForm, setShowStageForm] = useState(false);
  const [newStageName, setNewStageName] = useState("");
  const [mobileStage, setMobileStage] = useState(state.stages[0]?.id ?? "interested");
  const [dragUid, setDragUid] = useState<string | null>(null);
  const [overStageId, setOverStageId] = useState<string | null>(null);
  const [showClosed, setShowClosed] = useState(false);
  const [boardScrollX, setBoardScrollX] = useState(0);

  const dragPos = useRef<{ x: number; y: number } | null>(null);
  const boardRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    let raf = 0;
    const tick = () => {
      const pos = dragPos.current;
      const board = boardRef.current;
      if (pos && board) {
        const rect = board.getBoundingClientRect();
        const edge = 90;
        const speed = 16;
        if (pos.x < rect.left + edge) board.scrollLeft -= speed;
        else if (pos.x > rect.right - edge) board.scrollLeft += speed;
        if (pos.y < edge) window.scrollBy(0, -speed);
        else if (pos.y > window.innerHeight - edge) window.scrollBy(0, speed);
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, []);

  const stopDragScroll = () => {
    dragPos.current = null;
  };

  const activeMobileStage = state.stages.some((s) => s.id === mobileStage)
    ? mobileStage
    : state.stages[0]?.id ?? "interested";

  const rolesByStage = useMemo(() => {
    const q = query.trim().toLowerCase();
    const map = new Map<string, UnifiedRole[]>();
    for (const s of state.stages) map.set(s.id, []);
    for (const r of pipelineRoles) {
      if (!r.stageId) continue;
      if (q) {
        const hay = `${r.company} ${r.title} ${r.city} ${r.notes}`.toLowerCase();
        if (!hay.includes(q)) continue;
      }
      const list = map.get(r.stageId);
      if (list) list.push(r);
    }
    return map;
  }, [pipelineRoles, query, state.stages]);

  const handleAddStage = (e: React.FormEvent) => {
    e.preventDefault();
    if (!newStageName.trim()) return;
    addStage(newStageName);
    setNewStageName("");
    setShowStageForm(false);
  };

  const handleDrop = (stageId: string, uid: string | null) => {
    setOverStageId(null);
    stopDragScroll();
    if (uid) {
      void moveRoleToStage(uid, stageId);
      setDragUid(null);
    }
  };

  const cardDragStart = (e: React.DragEvent, uid: string) => {
    e.dataTransfer.setData("text/plain", uid);
    e.dataTransfer.effectAllowed = "move";
    setDragUid(uid);
  };

  const boardLoading = state.loading && pipelineRoles.length === 0;

  const mobileItems = rolesByStage.get(activeMobileStage) ?? [];

  return (
    <section className="view-in flex-1 w-full max-w-[1440px] mx-auto px-4 sm:px-7 py-6 space-y-5">
      {/* Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3 w-full sm:w-auto">
          <div className="lj-card !rounded-2xl px-3.5 py-2 flex items-center gap-2 flex-1 sm:w-64">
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
              placeholder="Filter pipeline or notes…"
              className="w-full bg-transparent text-sm text-[#0B0B0C] placeholder-[#8A8A8E] outline-none"
            />
          </div>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setShowStageForm((v) => !v)}
            className="press lj-card !rounded-full h-9 px-4 text-xs font-semibold text-[#0B0B0C]"
          >
            + Stage
          </button>
          <button
            type="button"
            onClick={openAddRoleSheet}
            className="gloss-dark rounded-full h-9 px-4 text-xs font-semibold"
          >
            + Add Role
          </button>
        </div>
      </div>

      {/* Inline Add Stage Form */}
      {showStageForm && (
        <form
          onSubmit={handleAddStage}
          className="lj-card !rounded-2xl p-3 flex flex-wrap sm:flex-nowrap items-center gap-2"
        >
          <input
            autoFocus
            type="text"
            value={newStageName}
            onChange={(e) => setNewStageName(e.target.value)}
            placeholder="Stage name (e.g. Take-Home, System Design, Negotiating)…"
            className="flex-1 min-w-0 bg-[#F4F4F6] rounded-xl px-3.5 py-2 text-sm outline-none"
          />
          <div className="flex gap-2">
            <button
              type="submit"
              className="cobalt-btn h-9 px-4 rounded-xl text-xs font-semibold"
            >
              Add Stage
            </button>
            <button
              type="button"
              onClick={() => {
                setShowStageForm(false);
                setNewStageName("");
              }}
              className="press h-9 px-3 rounded-xl bg-[#F4F4F6] text-[#5C5C66] text-xs font-medium"
            >
              Cancel
            </button>
          </div>
        </form>
      )}

      {/* Mobile Stage Strip (< md) */}
      <div className="md:hidden flex items-center gap-1.5 overflow-x-auto whitespace-nowrap pb-1">
        {state.stages.map((st) => {
          const cnt = rolesByStage.get(st.id)?.length ?? 0;
          const active = st.id === activeMobileStage;
          return (
            <button
              key={st.id}
              type="button"
              onClick={() => setMobileStage(st.id)}
              className={[
                "press px-3.5 py-1.5 rounded-full text-xs font-medium flex items-center gap-1.5",
                active
                  ? "bg-[#0B0B0C] text-white"
                  : "lj-card !rounded-full text-[#5C5C66]",
              ].join(" ")}
            >
              <span>{st.name}</span>
              <span className="mono opacity-70">{cnt}</span>
            </button>
          );
        })}
      </div>

      <div className="md:hidden space-y-2.5">
        {boardLoading ? (
          <>
            <PipelineCardSkeleton />
            <PipelineCardSkeleton />
            <PipelineCardSkeleton />
          </>
        ) : mobileItems.length > 0 ? (
          mobileItems.map((r) => (
            <PipelineCard
              key={r.uid}
              role={r}
              isOffer={activeMobileStage === "offer"}
              isDragging={dragUid === r.uid}
              onClick={() => openRoleSheet(r.uid)}
              onDragStart={(e) => cardDragStart(e, r.uid)}
              onDragEnd={() => {
                setDragUid(null);
                setOverStageId(null);
                stopDragScroll();
              }}
            />
          ))
        ) : (
          <div className="py-10 text-center text-sm text-[#6A6A74] lj-card">
            No roles in this stage.
          </div>
        )}
      </div>

      {/* Desktop Full-Screen Board (>= md) */}
      <div className="hidden md:block">
        <div className="sticky top-16 z-10 pb-2 -mb-2 pointer-events-none">
          <div
            className="flex gap-4"
            style={{ transform: `translateX(${-boardScrollX}px)` }}
          >
            {state.stages.map((st) => {
              const items = rolesByStage.get(st.id) ?? [];
              const isOffer = st.id === "offer";
              return (
                <div
                  key={st.id}
                  className="flex-1 min-w-[240px] max-w-[340px]"
                >
                  <div
                    className={[
                      "pointer-events-auto flex items-center justify-between gap-2 px-3 py-1.5 rounded-xl bg-[#F4F4F6]/85 backdrop-blur-xl shadow-[0_1px_2px_rgba(17,17,26,0.06)] ring-1 ring-[#11111A]/[0.06]",
                      overStageId === st.id ? "ring-[#1747D6]/60 bg-[#EEF3FF]/90" : "",
                    ].join(" ")}
                    onDragOver={(e) => {
                      e.preventDefault();
                      e.dataTransfer.dropEffect = "move";
                      if (overStageId !== st.id) setOverStageId(st.id);
                    }}
                    onDrop={(e) => {
                      e.preventDefault();
                      const uid = e.dataTransfer.getData("text/plain") || dragUid;
                      handleDrop(st.id, uid);
                    }}
                  >
                    <input
                      aria-label={`Rename stage ${st.name}`}
                      defaultValue={st.name}
                      key={`${st.id}-${st.name}`}
                      onBlur={(e) => {
                        if (e.target.value.trim() && e.target.value.trim() !== st.name) {
                          renameStage(st.id, e.target.value);
                        }
                      }}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") (e.target as HTMLInputElement).blur();
                      }}
                      title="Click to rename stage"
                      className="bg-transparent font-semibold text-sm tracking-[-0.01em] text-[#0B0B0C] focus:bg-white focus:px-2 py-0.5 rounded-lg outline-none w-full min-w-0"
                    />
                    <div className="flex items-center gap-1 shrink-0">
                      <span
                        className={[
                          "mono text-xs px-2 py-0.5 rounded-full",
                          isOffer
                            ? "bg-[#EEF3FF] text-[#1747D6] font-semibold"
                            : "bg-white text-[#5C5C66]",
                        ].join(" ")}
                      >
                        {items.length}
                      </span>
                      {items.length === 0 && state.stages.length > 2 && (
                        <button
                          type="button"
                          onClick={() => deleteStage(st.id)}
                          title="Remove empty stage"
                          className="text-xs text-[#8A8A8E] hover:text-[#DC2626] px-1"
                        >
                          &times;
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
        <div
          ref={boardRef}
          onScroll={(e) => setBoardScrollX((e.target as HTMLDivElement).scrollLeft)}
          onDragOver={(e) => {
            dragPos.current = { x: e.clientX, y: e.clientY };
          }}
          className="flex items-start gap-4 overflow-x-auto pb-6"
        >
        {state.stages.map((st) => {
          const items = rolesByStage.get(st.id) ?? [];
          const isOffer = st.id === "offer";
          const isOver = overStageId === st.id;
          return (
            <section
              key={st.id}
              onDragOver={(e) => {
                e.preventDefault();
                e.dataTransfer.dropEffect = "move";
                if (overStageId !== st.id) setOverStageId(st.id);
              }}
              onDragLeave={() => {
                if (overStageId === st.id) setOverStageId(null);
              }}
              onDrop={(e) => {
                e.preventDefault();
                const uid = e.dataTransfer.getData("text/plain") || dragUid;
                handleDrop(st.id, uid);
              }}
              className={[
                "lj-well flex-1 min-w-[240px] max-w-[340px] rounded-3xl p-3 space-y-2.5",
                isOver ? "over" : "",
                dragUid ? "droptarget" : "",
              ].join(" ")}
            >
              <div className="space-y-2.5 min-h-[150px]">
                {boardLoading ? (
                  <>
                    <PipelineCardSkeleton isOffer={isOffer} />
                    <PipelineCardSkeleton isOffer={isOffer} />
                  </>
                ) : items.length > 0 ? (
                  items.map((r) => (
                    <PipelineCard
                      key={r.uid}
                      role={r}
                      isOffer={isOffer}
                      isDragging={dragUid === r.uid}
                      onClick={() => openRoleSheet(r.uid)}
                      onDragStart={(e) => cardDragStart(e, r.uid)}
                      onDragEnd={() => {
                        setDragUid(null);
                        setOverStageId(null);
                        stopDragScroll();
                      }}
                    />
                  ))
                ) : (
                  <div className="h-24 rounded-2xl border border-dashed border-[#11111A]/15 flex items-center justify-center text-xs text-[#8A8A8E]">
                    Drop role here
                  </div>
                )}
              </div>
            </section>
          );
        })}
        </div>
      </div>

      {/* Closed / Archived applications (rejected / withdrawn) */}
      {closedRoles.length > 0 && (
        <div className="pt-2">
          <button
            type="button"
            onClick={() => setShowClosed((v) => !v)}
            className="text-xs font-medium text-[#6A6A74] hover:text-[#0B0B0C] flex items-center gap-1.5"
          >
            <span>{showClosed ? "Hide" : "Show"} closed roles</span>
            <span className="mono opacity-75">({closedRoles.length})</span>
          </button>
          {showClosed && (
            <div className="mt-3 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
              {closedRoles.map((r) => (
                <article
                  key={r.uid}
                  onClick={() => openRoleSheet(r.uid)}
                  className="lj-card cursor-pointer p-4 flex items-center justify-between gap-3 opacity-80 hover:opacity-100"
                >
                  <div className="min-w-0">
                    <div className="text-xs font-semibold text-[#5C5C66] truncate">
                      {r.company}
                    </div>
                    <div className="text-sm font-medium text-[#0B0B0C] truncate">
                      {r.title}
                    </div>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <span className="mono text-[11px] px-2.5 py-0.5 rounded-full bg-[#F4F4F6] text-[#6A6A74]">
                      {r.backendStatus}
                    </span>
                    <button
                      type="button"
                      title="Delete closed role"
                      aria-label={`Delete closed role ${r.company} ${r.title}`}
                      onClick={(e) => {
                        e.stopPropagation();
                        void removeRoleFromPipeline(r.uid);
                      }}
                      className="press w-7 h-7 rounded-full bg-[#F2F2F4] hover:bg-[#FEE2E2] text-[#8A8A8E] hover:text-[#DC2626] text-sm font-semibold flex items-center justify-center"
                    >
                      &times;
                    </button>
                  </div>
                </article>
              ))}
            </div>
          )}
        </div>
      )}
    </section>
  );
};
