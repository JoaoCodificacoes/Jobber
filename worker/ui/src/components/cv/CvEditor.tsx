// The CV studio: view, edit (by hand or with AI help) and download a CV
// without leaving Jobber. One component for the base CV and for tailored
// drafts; both are the same structured document the PDF is printed from.
import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { apiFetch, fetchDraftBlob } from "../../lib/api";
import { cvFontFaceCss, newId, type CvDoc, type CvSectionKind } from "../../../../src/cv/doc";
import type { AssistChange } from "../../../../src/cv/assist";
import type { AiSelection } from "../../types";
import { CV_EDITOR_CSS, CvPage, blankEntry, changeKey, requestFocus, type ChangeMap } from "./CvPage";

export type CvTarget = { kind: "base" } | { kind: "draft"; uid: string; regenerate: boolean; ai?: AiSelection };

interface Coverage {
  score: number;
  covered: string[];
  missing: string[];
}

interface ParseReport {
  lines: number;
  repaired: number;
  unplaced: string[];
}

interface Proposal {
  doc: CvDoc;
  changes: AssistChange[];
  rejected: string[];
  note: string;
  provider?: string;
  coverage?: Coverage;
}

interface Props {
  target: CvTarget;
  onClose: () => void;
  onToast: (message: string) => void;
  onAuthLost: () => void;
  onOpenSettings?: () => void;
}

type SaveState = "idle" | "dirty" | "saving" | "saved" | "error";

const FONT_CSS = cvFontFaceCss((f) => `/fonts/${f}`);
const MM = 96 / 25.4; // CSS px per mm
const PAGE_CONTENT_PX = (297 - 12.7 - 12) * MM; // printable height of one A4 page

async function errorText(err: unknown, fallback: string): Promise<string> {
  if (err instanceof Response) {
    const body = await err.text().catch(() => "");
    try {
      const j = JSON.parse(body) as { error?: string };
      if (j.error) return j.error;
    } catch {
      /* plain text */
    }
    return body.trim().slice(0, 200) || `${fallback} (${err.status})`;
  }
  return err instanceof Error ? err.message : fallback;
}

const SECTION_KINDS: { kind: CvSectionKind; label: string; heading: string }[] = [
  { kind: "summary", label: "Summary", heading: "Summary" },
  { kind: "experience", label: "Experience", heading: "Experience" },
  { kind: "education", label: "Education", heading: "Education" },
  { kind: "projects", label: "Projects", heading: "Projects" },
  { kind: "skills", label: "Skills", heading: "Technical Skills" },
  { kind: "other", label: "Custom list", heading: "Certifications" },
];

export const CvEditor: React.FC<Props> = ({ target, onClose, onToast, onAuthLost, onOpenSettings }) => {
  const isDraft = target.kind === "draft";
  const base = isDraft ? `/draft/${encodeURIComponent(target.uid)}` : "/cv";
  const draftUrl =
    target.kind === "draft" && target.ai
      ? `${base}?${new URLSearchParams({
          provider: target.ai.provider,
          ...(target.ai.model ? { model: target.ai.model } : {}),
        }).toString()}`
      : base;

  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [doc, setDoc] = useState<CvDoc | null>(null);
  const [past, setPast] = useState<CvDoc[]>([]);
  const [future, setFuture] = useState<CvDoc[]>([]);
  const [save, setSave] = useState<SaveState>("idle");
  const [mode, setMode] = useState<"edit" | "preview">("edit");
  const [report, setReport] = useState<ParseReport | null>(null);
  const [coverage, setCoverage] = useState<Coverage | null>(null);
  const [job, setJob] = useState<{ title: string; company: string; url: string | null } | null>(null);
  const [proposal, setProposal] = useState<Proposal | null>(null);
  const [aiBusy, setAiBusy] = useState(false);
  const [instruction, setInstruction] = useState("");
  const [scope, setScope] = useState<string>("");
  const [downloading, setDownloading] = useState(false);
  const [pages, setPages] = useState(1);
  const [zoom, setZoom] = useState(1);
  const [addOpen, setAddOpen] = useState(false);
  const [panel, setPanel] = useState<"ai" | "review">("ai");

  const savedRef = useRef<string>("");
  const docRef = useRef<CvDoc | null>(null);
  const reportRef = useRef<ParseReport | null>(null);
  docRef.current = doc;
  reportRef.current = report;
  const pageRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLDivElement | null>(null);

  // ---- load -------------------------------------------------------------
  const load = useCallback(
    async (regenerate: boolean) => {
      setLoading(true);
      setLoadError(null);
      try {
        const res = await apiFetch(draftUrl, { method: regenerate ? "POST" : "GET" }, onAuthLost);
        const j = (await res.json()) as {
          doc: CvDoc | null;
          report?: ParseReport | null;
          coverage?: Coverage | null;
          job?: { title: string; company: string; url: string | null };
        };
        setDoc(j.doc);
        savedRef.current = j.doc ? JSON.stringify(j.doc) : "";
        setPast([]);
        setFuture([]);
        setProposal(null);
        setReport(j.report ?? null);
        setCoverage(j.coverage ?? null);
        setJob(j.job ?? null);
        setSave("idle");
        if (j.report?.unplaced.length) setPanel("review");
      } catch (err) {
        setLoadError(await errorText(err, "Could not load the CV"));
      } finally {
        setLoading(false);
      }
    },
    [base, draftUrl, onAuthLost]
  );

  useEffect(() => {
    void load(isDraft && target.regenerate);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [base]);

  // ---- editing + history ---------------------------------------------------
  const commit = useCallback((next: CvDoc) => {
    const prev = docRef.current;
    if (prev) setPast((p) => [...p.slice(-60), prev]);
    setFuture([]);
    setDoc(next);
  }, []);

  const undo = useCallback(() => {
    setPast((p) => {
      if (!p.length || !docRef.current) return p;
      setFuture((f) => [docRef.current!, ...f]);
      setDoc(p[p.length - 1]);
      return p.slice(0, -1);
    });
  }, []);

  const redo = useCallback(() => {
    setFuture((f) => {
      if (!f.length || !docRef.current) return f;
      setPast((p) => [...p, docRef.current!]);
      setDoc(f[0]);
      return f.slice(1);
    });
  }, []);

  // ---- autosave -------------------------------------------------------------
  const saveNow = useCallback(
    async (unplaced?: string[]): Promise<boolean> => {
      const current = docRef.current;
      if (!current) return true;
      const body = JSON.stringify(current);
      if (body === savedRef.current && unplaced === undefined) return true;
      setSave("saving");
      try {
        const res = await apiFetch(
          base,
          {
            method: "PUT",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ doc: current, ...(unplaced ? { unplaced } : {}) }),
          },
          onAuthLost
        );
        const j = (await res.json()) as { coverage?: Coverage | null; report?: ParseReport | null };
        savedRef.current = body;
        if (j.coverage) setCoverage(j.coverage);
        if (j.report !== undefined) setReport(j.report ?? null);
        setSave(JSON.stringify(docRef.current) === body ? "saved" : "dirty");
        return true;
      } catch (err) {
        setSave("error");
        onToast(await errorText(err, "Could not save the CV"));
        return false;
      }
    },
    [base, onAuthLost, onToast]
  );

  useEffect(() => {
    if (!doc || loading) return;
    if (JSON.stringify(doc) === savedRef.current) return;
    setSave("dirty");
    const t = window.setTimeout(() => void saveNow(), 900);
    return () => window.clearTimeout(t);
  }, [doc, loading, saveNow]);

  const flush = useCallback(async () => {
    (document.activeElement as HTMLElement | null)?.blur?.();
    await new Promise((r) => setTimeout(r, 0)); // let the blur commit land
    return await saveNow();
  }, [saveNow]);

  const close = useCallback(async () => {
    if (docRef.current && JSON.stringify(docRef.current) !== savedRef.current) {
      const ok = await flush();
      if (!ok && !window.confirm("Your last changes could not be saved. Close anyway?")) return;
    }
    onClose();
  }, [flush, onClose]);

  // ---- keyboard ---------------------------------------------------------------
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const mod = e.metaKey || e.ctrlKey;
      if (!mod) return;
      const inText = (e.target as HTMLElement | null)?.isContentEditable || (e.target as HTMLElement | null)?.tagName === "TEXTAREA" || (e.target as HTMLElement | null)?.tagName === "INPUT";
      if (e.key.toLowerCase() === "s") {
        e.preventDefault();
        void flush();
      } else if (e.key.toLowerCase() === "z" && !inText && !proposal) {
        e.preventDefault();
        if (e.shiftKey) redo();
        else undo();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [flush, undo, redo, proposal]);

  // ---- page fit + page count --------------------------------------------------
  useLayoutEffect(() => {
    const el = canvasRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => {
      const w = el.clientWidth - 32;
      // Leave room for the margin controls only where there is a pointer to hover with.
      const gutter = w > 900 ? 80 : 0;
      setZoom(Math.min(1, Math.max(0.35, w / (210 * MM + gutter))));
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [loading]);

  useLayoutEffect(() => {
    const el = pageRef.current;
    if (!el) return;
    const measure = () => setPages(Math.max(1, Math.ceil((el.offsetHeight - 2) / PAGE_CONTENT_PX)));
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [doc, proposal, mode, loading]);

  // ---- AI ---------------------------------------------------------------------
  const askAi = useCallback(
    async (text: string) => {
      const t = text.trim();
      if (!t || aiBusy || !docRef.current) return;
      (document.activeElement as HTMLElement | null)?.blur?.();
      await new Promise((r) => setTimeout(r, 0));
      setAiBusy(true);
      try {
        const res = await apiFetch(
          `${base}/ai`,
          {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ instruction: t, scope: scope || null, doc: docRef.current }),
          },
          onAuthLost
        );
        const p = (await res.json()) as Proposal;
        if (!p.changes.length) {
          onToast(p.rejected.length ? `No change applied — ${p.rejected[0]}` : "The AI suggested no changes for that.");
          if (p.rejected.length) setProposal(p);
          return;
        }
        setProposal(p);
        setInstruction("");
      } catch (err) {
        onToast(await errorText(err, "AI help failed"));
      } finally {
        setAiBusy(false);
      }
    },
    [aiBusy, base, scope, onAuthLost, onToast]
  );

  const acceptProposal = useCallback(() => {
    if (!proposal) return;
    if (proposal.changes.length) commit(proposal.doc);
    if (proposal.coverage) setCoverage(proposal.coverage);
    setProposal(null);
    onToast(proposal.changes.length ? "AI edit applied — undo with ⌘Z" : "Dismissed");
  }, [proposal, commit, onToast]);

  const changeMap: ChangeMap | null = useMemo(() => {
    if (!proposal?.changes.length) return null;
    const m: ChangeMap = new Map();
    for (const c of proposal.changes) m.set(changeKey(c.sectionId, c.entryId, c.field), { before: c.before, after: c.after });
    return m;
  }, [proposal]);

  // ---- downloads / regenerate --------------------------------------------------
  const download = useCallback(async () => {
    if (!docRef.current) return;
    setDownloading(true);
    try {
      if (!(await flush())) return;
      const who = (docRef.current.name || "CV").trim().replace(/\s+/g, "_");
      const filename = `${who}_CV${job ? `_${job.company.replace(/[^a-zA-Z0-9_-]+/g, "_")}` : ""}.pdf`;
      await fetchDraftBlob(`${base}.pdf`, { method: "GET", downloadFilename: filename }, onAuthLost);
      onToast(`Downloaded ${filename}`);
    } catch (err) {
      onToast(await errorText(err, "Could not build the PDF"));
    } finally {
      setDownloading(false);
    }
  }, [base, flush, job, onAuthLost, onToast]);

  const regenerate = useCallback(async () => {
    if (!window.confirm("Rebuild this draft from your base CV? Edits made to this draft will be replaced.")) return;
    await load(true);
  }, [load]);

  // ---- parse review --------------------------------------------------------------
  const resolveLine = useCallback(
    async (line: string, add: boolean) => {
      const current = docRef.current;
      const rep = reportRef.current;
      if (!current || !rep) return;
      if (add) {
        const next = JSON.parse(JSON.stringify(current)) as CvDoc;
        let sec = next.sections.find((s) => s.kind === "other" && s.heading === "Additional");
        if (!sec) {
          sec = { id: newId("s"), kind: "other", heading: "Additional", entries: [], lines: [] };
          next.sections.push(sec);
        }
        sec.lines = [...(sec.lines ?? []), line.replace(/^[•\-*–]\s*/, "").replace(/\t+/g, " — ")];
        commit(next);
        docRef.current = next;
      }
      await saveNow(rep.unplaced.filter((l) => l !== line));
    },
    [commit, saveNow]
  );

  const addSection = (kind: CvSectionKind) => {
    if (!doc) return;
    const meta = SECTION_KINDS.find((k) => k.kind === kind)!;
    const id = newId("s");
    const next = JSON.parse(JSON.stringify(doc)) as CvDoc;
    const sec =
      kind === "summary"
        ? { id, kind, heading: meta.heading, text: "" }
        : kind === "skills"
          ? { id, kind, heading: meta.heading, groups: [{ group: "", items: [] }] }
          : kind === "other"
            ? { id, kind, heading: meta.heading, entries: [], lines: [""] }
            : { id, kind, heading: meta.heading, entries: [blankEntry(kind)] };
    if (kind === "summary") next.sections.unshift(sec);
    else next.sections.push(sec);
    requestFocus(kind === "summary" ? `${id}:text` : `${id}:h`);
    commit(next);
    setAddOpen(false);
    setMode("edit");
  };

  // ---- render ----------------------------------------------------------------------
  const shown = proposal?.changes.length ? proposal.doc : doc;
  const editable = mode === "edit" && !proposal?.changes.length;
  const saveLabel =
    save === "saving" ? "Saving…" : save === "dirty" ? "Unsaved" : save === "error" ? "Not saved" : save === "saved" ? "Saved" : "Up to date";
  const scopes = (doc?.sections ?? []).filter((s) => s.kind !== "other" || (s.entries?.length ?? 0) + (s.lines?.length ?? 0) > 0);
  const chips = isDraft
    ? ["Tailor the bullets to this job", "Lead each role with its most relevant bullet", "Make the summary punchier", "Cut to one page"]
    : ["Tighten every bullet", "Start bullets with strong verbs", "Cut to one page", "Fix grammar and consistency"];

  return (
    <div className="fixed inset-0 z-50 flex flex-col bg-[#F7F7F8] view-in" role="dialog" aria-modal="true" aria-label={isDraft ? "Tailored CV" : "Your CV"}>
      <style>{FONT_CSS}</style>
      <style>{CV_EDITOR_CSS}</style>

      {/* Top bar */}
      <header className="shrink-0 bg-white/85 backdrop-blur border-b border-[#11111A]/[0.06] px-3 sm:px-5 py-2.5">
        <div className="flex items-center gap-2 sm:gap-3">
          <button type="button" onClick={() => void close()} className="press px-3 py-1.5 rounded-full text-xs font-semibold text-[#0B0B0C] bg-[#F4F4F6] hover:bg-[#E7E7EC]">
            ← Back
          </button>
          <div className="flex items-center gap-2.5 min-w-0 flex-1">
            <div className="squircle w-8 h-8 shrink-0 hidden sm:flex items-center justify-center text-xs font-semibold">
              {isDraft ? (job?.company ?? "?").slice(0, 1).toUpperCase() : "CV"}
            </div>
            <div className="min-w-0">
              <div className="text-sm font-semibold tracking-[-0.015em] text-[#0B0B0C] truncate">
                {isDraft ? (job ? `${job.company} — ${job.title}` : "Tailored CV") : "Your CV"}
              </div>
              <div className="mono text-[10px] text-[#8A8A8E] flex items-center gap-1.5">
                <span className={["inline-block w-1.5 h-1.5 rounded-full", save === "error" ? "bg-[#DC2626]" : save === "dirty" || save === "saving" ? "bg-[#F59E0B]" : "bg-[#10B981]"].join(" ")} />
                {saveLabel}
                <span className="opacity-50">·</span>
                <span className={pages > 1 ? "text-[#B45309]" : ""}>{pages} page{pages === 1 ? "" : "s"}</span>
                {isDraft ? <><span className="opacity-50">·</span>tailored draft</> : <><span className="opacity-50 hidden sm:inline">·</span><span className="hidden sm:inline">base CV — drafts start from this</span></>}
              </div>
            </div>
          </div>
          <div className="hidden md:flex items-center gap-1">
            <button type="button" title="Undo (⌘Z)" aria-label="Undo" disabled={!past.length || Boolean(proposal)} onClick={undo} className="press w-8 h-8 rounded-full text-[#5C5C66] hover:bg-[#F2F2F4] disabled:opacity-30">↶</button>
            <button type="button" title="Redo (⇧⌘Z)" aria-label="Redo" disabled={!future.length || Boolean(proposal)} onClick={redo} className="press w-8 h-8 rounded-full text-[#5C5C66] hover:bg-[#F2F2F4] disabled:opacity-30">↷</button>
          </div>
          <div className="hidden sm:flex items-center rounded-full bg-[#F4F4F6] p-0.5">
            {(["edit", "preview"] as const).map((m) => (
              <button key={m} type="button" onClick={() => setMode(m)}
                className={["px-3 py-1 rounded-full text-xs font-semibold capitalize", mode === m ? "bg-white text-[#0B0B0C] shadow-[0_1px_2px_rgba(0,0,0,0.08)]" : "text-[#6A6A74]"].join(" ")}>
                {m}
              </button>
            ))}
          </div>
          {isDraft && job?.url && (
            <a href={job.url} target="_blank" rel="noopener noreferrer" className="press hidden lg:inline-flex px-3.5 py-2 rounded-full bg-[#F4F4F6] hover:bg-[#E7E7EC] text-xs font-semibold text-[#0B0B0C]">
              Apply ↗
            </a>
          )}
          <button type="button" disabled={!doc || downloading} onClick={() => void download()} className="cobalt-btn px-4 py-2 rounded-full text-xs font-semibold whitespace-nowrap">
            {downloading ? "Preparing…" : "Download PDF"}
          </button>
        </div>
      </header>

      <div className="flex-1 min-h-0 flex flex-col lg:flex-row">
        {/* Canvas */}
        <div ref={canvasRef} className="flex-1 min-h-0 overflow-auto relative" style={{ backgroundImage: "radial-gradient(rgba(11,11,12,0.075) 1px, transparent 1px)", backgroundSize: "22px 22px" }}>
          {loading ? (
            <div className="h-full flex flex-col items-center justify-center gap-3 p-8">
              <div className="w-[min(560px,80vw)] aspect-[210/297] lj-card !rounded-md animate-pulse" />
              <p className="mono text-xs text-[#6A6A74]">{isDraft ? "Tailoring your CV to this role…" : "Loading your CV…"}</p>
            </div>
          ) : loadError ? (
            <div className="h-full flex items-center justify-center p-6">
              <div className="lj-card p-8 max-w-md text-center space-y-3">
                <div className="text-base font-semibold">Could not open the CV</div>
                <p className="text-sm text-[#6A6A74]">{loadError}</p>
                <div className="flex justify-center gap-2">
                  <button type="button" onClick={() => void load(false)} className="cobalt-btn px-4 py-2 rounded-full text-xs font-semibold">Retry</button>
                  {/no CV on file/i.test(loadError) && onOpenSettings && (
                    <button type="button" onClick={onOpenSettings} className="press px-4 py-2 rounded-full bg-[#F4F4F6] text-xs font-semibold">Upload CV</button>
                  )}
                </div>
              </div>
            </div>
          ) : !shown ? (
            <div className="h-full flex items-center justify-center p-6">
              <div className="lj-card p-8 max-w-md text-center space-y-3">
                <div className="text-base font-semibold">No CV on file yet</div>
                <p className="text-sm text-[#6A6A74]">Upload your CV once in Settings. Jobber parses it into an editable document — every draft starts from it.</p>
                {onOpenSettings && (
                  <button type="button" onClick={onOpenSettings} className="cobalt-btn px-5 py-2.5 rounded-full text-xs font-semibold">Go to Settings</button>
                )}
              </div>
            </div>
          ) : (
            <div className="py-6 sm:py-10 px-4 flex flex-col items-center">
              <div style={{ zoom }} className="relative">
                <div className="cv-sheet">
                  <CvPage doc={shown} editable={editable} onChange={commit} changes={changeMap} pageRef={pageRef} />
                  {Array.from({ length: pages - 1 }, (_, i) => (
                    <div key={i} className="cv-break" style={{ top: `calc(12.7mm + ${(i + 1) * PAGE_CONTENT_PX}px)` }}>
                      <span>PAGE {i + 2}</span>
                    </div>
                  ))}
                </div>
                {editable && (
                  <div className="relative flex justify-center mt-5">
                    <button type="button" onClick={() => setAddOpen((o) => !o)} className="press px-4 py-2 rounded-full bg-white text-xs font-semibold text-[#0B0B0C] lj-card !rounded-full">
                      + Add section
                    </button>
                    {addOpen && (
                      <div className="absolute top-11 lj-card !rounded-2xl p-1.5 flex flex-wrap gap-1 w-[280px] z-10">
                        {SECTION_KINDS.filter((k) => k.kind !== "summary" || !doc?.sections.some((s) => s.kind === "summary")).map((k) => (
                          <button key={k.kind} type="button" onClick={() => addSection(k.kind)} className="press px-3 py-1.5 rounded-full text-xs font-medium bg-[#F4F4F6] hover:bg-[#E7E7EC]">
                            {k.label}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </div>
              {editable && (
                <p className="mono text-[10px] text-[#8A8A8E] mt-6 text-center max-w-md leading-relaxed">
                  Click any text to edit · Enter adds a bullet · Backspace on an empty bullet removes it · hover an entry for its controls
                </p>
              )}
            </div>
          )}
        </div>

        {/* Side panel */}
        {!loading && !loadError && doc && (
          <aside className="shrink-0 lg:w-[22rem] max-h-[46vh] lg:max-h-none border-t lg:border-t-0 lg:border-l border-[#11111A]/[0.06] bg-white flex flex-col min-h-0">
            {!isDraft && report && report.unplaced.length > 0 && (
              <div className="flex gap-1 px-3 pt-3">
                {(["ai", "review"] as const).map((p) => (
                  <button key={p} type="button" onClick={() => setPanel(p)}
                    className={["press px-3 py-1.5 rounded-full text-xs font-semibold", panel === p ? "bg-[#0B0B0C] text-white" : "text-[#5C5C66] hover:bg-[#F2F2F4]"].join(" ")}>
                    {p === "ai" ? "AI help" : `Review parse · ${report.unplaced.length}`}
                  </button>
                ))}
              </div>
            )}

            <div className="flex-1 min-h-0 overflow-auto p-4 space-y-4">
              {proposal ? (
                <div className="space-y-3">
                  <div>
                    <div className="mono text-[10px] text-[#8A8A8E]">AI PROPOSAL{proposal.provider ? ` · ${proposal.provider}` : ""}</div>
                    <div className="text-sm font-semibold text-[#0B0B0C] mt-0.5">
                      {proposal.changes.length ? `${proposal.changes.length} change${proposal.changes.length === 1 ? "" : "s"} — review on the page` : "Nothing could be applied"}
                    </div>
                    {proposal.note && <p className="text-xs text-[#6A6A74] mt-1">{proposal.note}</p>}
                  </div>
                  {proposal.changes.map((c, i) => (
                    <div key={i} className="rounded-2xl bg-[#F4F4F6] px-3 py-2">
                      <div className="text-[11px] font-semibold text-[#0B0B0C]">{c.label}</div>
                      <div className="text-[11px] text-[#6A6A74]">
                        {c.field === "skills" ? "Reordered skills" : `${c.before.length} → ${c.after.length} ${c.field === "text" ? "paragraph" : "lines"}`}
                      </div>
                    </div>
                  ))}
                  {proposal.rejected.length > 0 && (
                    <div className="rounded-2xl bg-[#FFF7ED] px-3 py-2 space-y-1">
                      <div className="text-[11px] font-semibold text-[#9A3412]">Blocked to keep your CV honest</div>
                      {proposal.rejected.map((r, i) => (
                        <div key={i} className="text-[11px] text-[#9A3412] leading-snug">· {r}</div>
                      ))}
                    </div>
                  )}
                  {proposal.coverage && (
                    <div className="mono text-[10px] text-[#6A6A74]">ATS coverage after this edit: {proposal.coverage.score}%</div>
                  )}
                  <div className="flex gap-2">
                    {proposal.changes.length > 0 && (
                      <button type="button" onClick={acceptProposal} className="cobalt-btn px-4 py-2 rounded-full text-xs font-semibold">Apply</button>
                    )}
                    <button type="button" onClick={() => setProposal(null)} className="press px-4 py-2 rounded-full bg-[#F4F4F6] hover:bg-[#E7E7EC] text-xs font-semibold">
                      {proposal.changes.length ? "Discard" : "OK"}
                    </button>
                  </div>
                </div>
              ) : panel === "review" && report && report.unplaced.length > 0 && !isDraft ? (
                <div className="space-y-3">
                  <div>
                    <div className="text-sm font-semibold text-[#0B0B0C]">Lines we could not place</div>
                    <p className="text-xs text-[#6A6A74] mt-1 leading-relaxed">
                      We checked all {report.lines} lines of your original CV{report.repaired ? ` and restored ${report.repaired} the parser had dropped` : ""}. These still need a home — add them, then move or edit them on the page.
                    </p>
                  </div>
                  {report.unplaced.map((l) => (
                    <div key={l} className="rounded-2xl bg-[#F4F4F6] px-3 py-2 space-y-1.5">
                      <div className="text-[12px] text-[#0B0B0C] leading-snug" style={{ fontFamily: '"CMU Serif", Georgia, serif' }}>{l.replace(/\t/g, " — ")}</div>
                      <div className="flex gap-1.5">
                        <button type="button" onClick={() => void resolveLine(l, true)} className="press px-2.5 py-1 rounded-full bg-white text-[11px] font-semibold">Add to CV</button>
                        <button type="button" onClick={() => void resolveLine(l, false)} className="press px-2.5 py-1 rounded-full text-[11px] font-medium text-[#6A6A74] hover:bg-white">Dismiss</button>
                      </div>
                    </div>
                  ))}
                </div>
              ) : (
                <>
                  <div>
                    <div className="text-sm font-semibold text-[#0B0B0C]">Edit with AI</div>
                    <p className="text-xs text-[#6A6A74] mt-1 leading-relaxed">
                      Ask for a change and review it on the page before it is applied. The AI only uses what is already in your CV: new numbers, tools or skills are blocked.
                    </p>
                  </div>
                  <select aria-label="What to edit" value={scope} onChange={(e) => setScope(e.target.value)} className="w-full bg-[#F4F4F6] rounded-xl px-3 py-2 text-xs font-medium outline-none">
                    <option value="">Whole CV</option>
                    {scopes.map((s) => (
                      <option key={s.id} value={s.id}>{s.heading || s.kind}</option>
                    ))}
                  </select>
                  <div className="flex flex-wrap gap-1.5">
                    {chips.map((c) => (
                      <button key={c} type="button" disabled={aiBusy} onClick={() => void askAi(c)}
                        className="press text-[11px] px-2.5 py-1 rounded-full bg-[#F4F4F6] hover:bg-[#E7E7EC] text-[#0B0B0C] disabled:opacity-40">
                        {c}
                      </button>
                    ))}
                  </div>
                  {isDraft && coverage && (
                    <div className="pt-1">
                      <div className="mono text-[10px] text-[#6A6A74] mb-1.5">
                        ATS KEYWORDS {coverage.covered.length}/{coverage.covered.length + coverage.missing.length} · {coverage.score}%
                      </div>
                      <div className="flex flex-wrap gap-1">
                        {coverage.covered.slice(0, 18).map((k) => (
                          <span key={k} className="text-[10px] px-2 py-0.5 rounded-full bg-[#E3F5E8] text-[#0A6E2F]">✓ {k}</span>
                        ))}
                        {coverage.missing.slice(0, 12).map((k) => (
                          <span key={k} className="text-[10px] px-2 py-0.5 rounded-full bg-[#F9E5E5] text-[#8A1C1C]">✗ {k}</span>
                        ))}
                      </div>
                      {coverage.missing.length > 0 && (
                        <p className="text-[10px] text-[#8A8A8E] mt-1.5 leading-snug">Missing keywords can only be added by you, and only if they are true.</p>
                      )}
                    </div>
                  )}
                  {isDraft && (
                    <button type="button" onClick={() => void regenerate()} className="press text-[11px] font-semibold text-[#5C5C66] hover:text-[#0B0B0C]">
                      ↻ Rebuild draft from base CV
                    </button>
                  )}
                </>
              )}
            </div>

            {!proposal && panel === "ai" && (
              <form
                className="border-t border-[#11111A]/[0.06] p-3 flex gap-2"
                onSubmit={(e) => {
                  e.preventDefault();
                  void askAi(instruction);
                }}
              >
                <input
                  value={instruction}
                  onChange={(e) => setInstruction(e.target.value)}
                  disabled={aiBusy}
                  placeholder={aiBusy ? "Thinking…" : isDraft ? "e.g. emphasise payments work" : "e.g. make the Feedzai bullets shorter"}
                  className="flex-1 min-w-0 bg-[#F4F4F6] focus:bg-white rounded-xl px-3 py-2 text-sm outline-none focus:shadow-[0_0_0_1.5px_#0B0B0C]"
                />
                <button type="submit" disabled={aiBusy || !instruction.trim()} className="cobalt-btn px-4 py-2 rounded-xl text-xs font-semibold">
                  {aiBusy ? "…" : "Ask"}
                </button>
              </form>
            )}
          </aside>
        )}
      </div>
    </div>
  );
};
