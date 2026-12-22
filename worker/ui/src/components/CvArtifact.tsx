// The Artifact CV (Phase 3, fixes D5): an embedded, A4-faithful, live-editable
// draft. Edits arrive as validated SSE ops; the AI cursor strikes old text
// red and typewrites new text green; Stop/Accept/Reject control persistence —
// only an explicit /draft/:uid/accept persists anything.
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { apiFetch } from "../lib/api";
import { applyOps, flatOrderFromOps, type EditOp } from "../lib/edit-ops";
import { draftAiQuery, useJobberStore } from "../hooks/useJobberStore";
import { ModelPicker } from "./ModelPicker";
import type { AiSelection } from "../types";

interface Coverage {
  score: number;
  covered: string[];
  missing: string[];
}

interface Props {
  uid: string;
  regenerate: boolean;
  ai?: AiSelection;
  onClose: () => void;
  onToast: (message: string) => void;
  onAuthLost: () => void;
}

interface Parsed {
  head: string;
  name: string;
  contactNodes: Node[];
  summary: string;
  bodyNodes: Node[];
  skillsHtml: string;
  note: string;
  unsupported: boolean;
}

// Parses the stored draft into safe React state. Section/contact markup is
// server-escaped (worker/src/draft.ts, covered by test/xss.test.ts) and is
// mounted imperatively via replaceChildren — never via raw HTML injection.
function parseDraftHtml(html: string): Parsed {
  const doc = new DOMParser().parseFromString(html, "text/html");
  const summaryP = doc.querySelector("section p");
  const sections = [...doc.querySelectorAll("section")];
  const skillsSection = sections.find((s) => s.querySelector("h2")?.textContent === "Technical Skills");
  const noteEl = doc.querySelector(".draft-note");
  const styleEl = doc.querySelector("style");
  const contactEl = doc.querySelector(".contact");
  const badge = doc.querySelector(".unsupported-badge");
  if (summaryP?.parentElement) summaryP.parentElement.remove();
  if (skillsSection) skillsSection.remove();
  if (noteEl) noteEl.remove();
  return {
    head: styleEl?.textContent ?? "",
    name: doc.querySelector("h1")?.textContent ?? "CV",
    contactNodes: contactEl ? [...contactEl.childNodes] : [],
    summary: summaryP?.textContent ?? "",
    bodyNodes: [...doc.querySelectorAll("section")].flatMap((s) => [...s.childNodes]),
    skillsHtml: skillsSection?.innerHTML ?? "",
    note: noteEl?.textContent ?? "",
    unsupported: Boolean(badge),
  };
}

const CHIPS = ["shorter", "lead with payments", "put Java first"];

export const CvArtifact: React.FC<Props> = ({ uid, regenerate, ai, onClose, onToast, onAuthLost }) => {
  const { state } = useJobberStore();
  const initialAiRef = useRef<AiSelection>(ai ?? state.selectedAi);
  const [, setHtml] = useState<string>("");
  const [parsed, setParsed] = useState<Parsed | null>(null);
  const [loading, setLoading] = useState(true);
  const [summary, setSummary] = useState("");
  const [ghost, setGhost] = useState<{ text: string; until: number } | null>(null);
  const [skillsOrder, setSkillsOrder] = useState<string[]>([]);
  const [streaming, setStreaming] = useState(false);
  const [coverage, setCoverage] = useState<Coverage | null>(null);
  const [factsRoot, setFactsRoot] = useState<string | null>(null);
  const [instruction, setInstruction] = useState("");
  const [appliedOps, setAppliedOps] = useState<EditOp[]>([]);
  const abortRef = useRef<AbortController | null>(null);
  const skillRefs = useRef<Map<string, HTMLElement>>(new Map());
  const baseOrderRef = useRef<string[]>([]);
  const contactRef = useRef<HTMLDivElement | null>(null);
  const bodyRef = useRef<HTMLDivElement | null>(null);

  // Mount the server-generated (already escaped) contact line and body
  // sections imperatively; React owns Summary + Skills (the editable surface).
  useEffect(() => {
    if (contactRef.current && parsed) contactRef.current.replaceChildren(...parsed.contactNodes);
    if (bodyRef.current && parsed) bodyRef.current.replaceChildren(...parsed.bodyNodes);
  }, [parsed]);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await apiFetch(
        `/draft/${encodeURIComponent(uid)}${draftAiQuery(initialAiRef.current)}`,
        { method: regenerate ? "POST" : "GET" },
        onAuthLost
      );
      const text = await res.text();
      setHtml(text);
      const p = parseDraftHtml(text);
      setParsed(p);
      setSummary(p.summary);
      setCoverage(null);
      setAppliedOps([]);
      setSkillsOrder([]);
      baseOrderRef.current = [];
      setGhost(null);
    } catch (err) {
      onToast(`Could not build the draft: ${err instanceof Error ? err.message : String(err)}`);
      onClose();
      return;
    } finally {
      setLoading(false);
    }
  }, [uid, regenerate, onAuthLost, onClose]);

  useEffect(() => {
    void load();
  }, [load]);

  // FLIP: capture positions before a skills reorder, then animate deltas.
  const flipBefore = useCallback(() => {
    const positions = new Map<string, DOMRect>();
    skillRefs.current.forEach((el, key) => positions.set(key, el.getBoundingClientRect()));
    return positions;
  }, []);
  const flipAfter = useCallback(
    (positions: Map<string, DOMRect>) => {
      requestAnimationFrame(() => {
        skillRefs.current.forEach((el, key) => {
          const before = positions.get(key);
          if (!before) return;
          const after = el.getBoundingClientRect();
          const dy = before.top - after.top;
          if (Math.abs(dy) < 1) return;
          el.style.transform = `translateY(${dy}px)`;
          el.style.transition = "none";
          requestAnimationFrame(() => {
            el.style.transition = "transform 300ms cubic-bezier(0.22,1,0.36,1)";
            el.style.transform = "";
          });
        });
      });
    },
    []
  );

  const skillsGroups = useMemo(() => {
    if (!parsed) return [] as { group: string; items: string[] }[];
    const doc = new DOMParser().parseFromString(`<div>${parsed.skillsHtml}</div>`, "text/html");
    const groups: { group: string; items: string[] }[] = [];
    doc.querySelectorAll("p").forEach((p) => {
      const strong = p.querySelector("strong");
      if (!strong) return;
      const group = strong.textContent?.replace(/:$/, "") ?? "";
      const items = (p.textContent ?? "").slice(strong.textContent?.length ?? 0).split(",").map((s) => s.trim()).filter(Boolean);
      groups.push({ group, items });
    });
    const rank = new Map(skillsOrder.map((s, i) => [s.toLowerCase(), i]));
    return groups.map(({ group, items }) => ({
      group,
      items: items
        .map((it, i) => ({ it, i, r: rank.get(it.toLowerCase()) ?? Number.MAX_SAFE_INTEGER }))
        .sort((a, b) => a.r - b.r || a.i - b.i)
        .map((x) => x.it),
    }));
  }, [parsed, skillsOrder]);

  const runEdit = useCallback(
    async (block: "summary" | "skills", text: string) => {
      if (streaming) return;
      setStreaming(true);
      setAppliedOps([]);
      const controller = new AbortController();
      abortRef.current = controller;
      try {
        const res = await apiFetch(
          `/draft/${encodeURIComponent(uid)}/edit`,
          {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              block,
              instruction: text,
              provider: state.selectedAi.provider,
              ...(state.selectedAi.provider !== "free" && state.selectedAi.model
                ? { model: state.selectedAi.model }
                : {}),
            }),
            signal: controller.signal,
          },
          onAuthLost
        );
        if (!res.body) throw new Error("no stream");
        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buffer = "";
        const pending: EditOp[] = [];
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const frames = buffer.split("\n\n");
          buffer = frames.pop() ?? "";
          for (const frame of frames) {
            const eventMatch = frame.match(/^event: (.+)$/m);
            const dataMatch = frame.match(/^data: (.+)$/m);
            if (!eventMatch || !dataMatch) continue;
            const event = eventMatch[1];
            const data = JSON.parse(dataMatch[1]) as Record<string, unknown>;
            if (event === "op") {
              const op = data as unknown as EditOp;
              pending.push(op);
              setAppliedOps((prev) => [...prev, op]);
              if (op.kind === "replace" || op.kind === "insert") {
                const before = summary;
                const after = applyOps(before, [op]);
                if (op.kind === "replace") {
                  setGhost({ text: before.slice(op.range[0], op.range[1]), until: Date.now() + 1600 });
                }
                // Typewriter: reveal the new text ~20ms/char on the leading edge.
                let i = before.length < after.length ? before.length : op.kind === "replace" ? op.range[0] : op.at;
                const step = () => {
                  i = Math.min(i + 1, after.length);
                  setSummary(after.slice(0, i) + after.slice(Math.max(i, after.length)));
                  if (i < after.length) setTimeout(step, 18);
                  else setSummary(after);
                };
                step();
              } else if (op.kind === "skills-reorder") {
                const before = flipBefore();
                setSkillsOrder(flatOrderFromOps([op]));
                flipAfter(before);
              }
            } else if (event === "rejected") {
              onToast(`Edit rejected: ${String(data.reason ?? "invalid op")}`);
            } else if (event === "done") {
              const cov = data.coverage as Coverage;
              if (cov) setCoverage(cov);
              if (typeof data.facts_root === "string") setFactsRoot(data.facts_root);
            }
          }
        }
      } catch (err) {
        if (!(err instanceof DOMException && err.name === "AbortError")) {
          onToast(`Edit failed: ${err instanceof Error ? err.message : String(err)}`);
        }
      } finally {
        setStreaming(false);
        abortRef.current = null;
      }
    },
    [uid, streaming, summary, state.selectedAi, onAuthLost, onToast, flipBefore, flipAfter]
  );

  const stop = useCallback(() => {
    abortRef.current?.abort();
    setStreaming(false);
    setSummary(parsed?.summary ?? "");
    setSkillsOrder(baseOrderRef.current);
    setGhost(null);
    setAppliedOps([]);
    onToast("Edit stopped — the stored draft is untouched.");
  }, [parsed, onToast]);

  const accept = useCallback(async () => {
    try {
      const res = await apiFetch(
        `/draft/${encodeURIComponent(uid)}/accept`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ ops: appliedOps }),
        },
        onAuthLost
      );
      const json = (await res.json()) as { ok: boolean; coverage?: Coverage };
      if (json.ok) {
        onToast("Edit accepted and saved.");
        setCoverage(json.coverage ?? coverage);
        await load();
      }
    } catch (err) {
      onToast(`Accept failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }, [uid, appliedOps, onAuthLost, onToast, load, coverage]);

  const reject = useCallback(() => {
    setSummary(parsed?.summary ?? "");
    setSkillsOrder(baseOrderRef.current);
    setGhost(null);
    setAppliedOps([]);
    onToast("Edit reverted — nothing was persisted.");
  }, [parsed, onToast]);

  const cursorVisible = streaming;

  return (
    <div className="fixed inset-0 z-50 bg-scrim/55 flex items-stretch justify-center" role="dialog" aria-label="CV artifact">
      <div className="w-full max-w-6xl h-full flex flex-col sm:flex-row bg-surface-subtle overflow-hidden">
        {/* A4 page */}
        <div className="flex-1 overflow-auto p-4 sm:p-8 flex justify-center">
          {loading ? (
            <p className="mono text-xs text-ink-muted self-center">Building your CV draft…</p>
          ) : (
            <div className="cv-page bg-white shadow-[0_2px_24px_rgba(0,0,0,0.14)] w-[210mm] min-h-[297mm] p-[12.7mm]">
              <style>{parsed?.head}</style>
              <style>{`
                .cv-page { font-family: "Latin Modern Roman", "CMU Serif", Georgia, "Times New Roman", serif; font-size: 10.5pt; color: #000; line-height: 1.35; text-align: left; }
                .cv-page h1 { font-size: 22pt; font-weight: 700; font-variant: small-caps; letter-spacing: 0.5pt; text-align: center; margin: 0 0 4pt; }
                .cv-page h2 { font-size: 13pt; font-weight: 700; font-variant: small-caps; letter-spacing: 1pt; margin: 10pt 0 4pt; border-bottom: 0.9pt solid #000; padding-bottom: 2pt; }
                .cv-page .contact { text-align: center; font-size: 9pt; margin: 0 0 8pt; }
                .cv-page .contact a { color: #000; text-decoration: none; }
                .cv-page .contact .sep { margin: 0 4pt; }
                .cv-page p { margin: 3pt 0; }
                .cv-page ul.items { margin: 0 0 3pt 0; padding-left: 18pt; }
                .cv-page li { margin: 1.5pt 0; font-size: 10pt; }
                .cv-page .hd-title { font-weight: 700; font-size: 10.5pt; }
                .cv-page .hd-right { font-size: 10.5pt; white-space: nowrap; }
                .cv-page .hd-sub { font-style: italic; font-size: 9.5pt; color: #111; margin-top: 1pt; }
                .cv-page .row { display: flex; justify-content: space-between; align-items: baseline; gap: 12pt; width: 100%; }
                .cv-page .subheading { margin: 2pt 0 3pt; }
                .cv-page .skills-item { display: inline-block; transition: transform 300ms cubic-bezier(0.22,1,0.36,1); }
                .ghost-out { color: #b00020; text-decoration: line-through; }
                .type-in { color: #0a7d32; }
                @keyframes cursorBlink { 0%, 70% { opacity: 1; } 71%, 100% { opacity: 0.15; } }
                .ai-cursor { display: inline-block; width: 2px; height: 1em; background: #0a7d32; box-shadow: 0 0 6px #0a7d32; vertical-align: -0.15em; margin-left: 1px; animation: cursorBlink 900ms infinite; }
              `}</style>
              <h1>{parsed?.name}</h1>
              <div className="contact" ref={contactRef} />
              <section>
                <h2>Summary</h2>
                <p>
                  {summary}
                  {ghost && <span className="ghost-out"> {ghost.text}</span>}
                  {cursorVisible && <span className="ai-cursor" aria-hidden />}
                </p>
              </section>
              <div ref={bodyRef} />
              {skillsGroups.length > 0 && (
                <section>
                  <h2>Technical Skills</h2>
                  {skillsGroups.map((g) => (
                    <p key={g.group}>
                      <strong>{g.group}:</strong>{" "}
                      {g.items.map((it, i) => (
                        <React.Fragment key={it}>
                          {i > 0 && ", "}
                          <span
                            className="skills-item"
                            ref={(el) => {
                              if (el) skillRefs.current.set(`${g.group}:${it}`, el);
                              else skillRefs.current.delete(`${g.group}:${it}`);
                            }}
                          >
                            {it}
                          </span>
                        </React.Fragment>
                      ))}
                    </p>
                  ))}
                </section>
              )}
              {parsed?.unsupported && (
                <p className="unsupported-badge">Some claims could not be sourced from your facts</p>
              )}
            </div>
          )}
        </div>

        {/* Sidecar: coverage chips, controls, instruction bar */}
        <aside className="w-full sm:w-[22rem] border-l border-line/10 bg-surface text-ink flex flex-col">
          <div className="flex items-center justify-between px-4 h-14 border-b border-line/10">
            <span className="mono text-xs text-ink-muted">CV ARTIFACT</span>
            <button type="button" className="mono text-xs text-accent hover:underline" onClick={onClose}>Close</button>
          </div>
          <div className="flex-1 overflow-auto p-4 space-y-4">
            <div className="flex gap-2">
              <button
                type="button"
                className="lj-pill text-xs px-3 py-1.5 rounded-full border border-line/15 text-ink disabled:opacity-40"
                disabled={!streaming}
                onClick={stop}
              >Stop</button>
              <button
                type="button"
                className="text-xs px-3 py-1.5 rounded-full bg-primary text-primary-ink disabled:opacity-40"
                disabled={streaming || appliedOps.length === 0}
                onClick={() => void accept()}
              >Accept</button>
              <button
                type="button"
                className="text-xs px-3 py-1.5 rounded-full border border-line/15 text-ink disabled:opacity-40"
                disabled={streaming || appliedOps.length === 0}
                onClick={reject}
              >Reject</button>
            </div>
            {coverage && (
              <div>
                <p className="mono text-xs-tight text-ink-muted mb-2">
                  ATS coverage {coverage.covered.length}/{coverage.covered.length + coverage.missing.length}
                </p>
                <div className="flex flex-wrap gap-1.5">
                  {coverage.covered.map((k) => (
                    <span key={k} className="text-xs-tight px-2 py-0.5 rounded-full bg-success-soft text-success-ink">✓ {k}</span>
                  ))}
                  {coverage.missing.map((k) => (
                    <span key={k} className="text-xs-tight px-2 py-0.5 rounded-full bg-danger-soft text-danger-strong">✗ {k}</span>
                  ))}
                </div>
              </div>
            )}
            {factsRoot && (
              <p className="mono text-2xs text-ink-faint break-all">facts_root {factsRoot.slice(0, 16)}…</p>
            )}
            <div>
              <p className="mono text-xs-tight text-ink-muted mb-2">TRY</p>
              <div className="flex flex-wrap gap-1.5">
                {CHIPS.map((c) => (
                  <button
                    key={c}
                    type="button"
                    className="text-xs-tight px-2 py-1 rounded-full border border-line/15 text-ink-2 hover:border-accent"
                    disabled={streaming}
                    onClick={() => void runEdit(c.includes("java") || c.includes("first") ? "skills" : "summary", c)}
                  >{c}</button>
                ))}
              </div>
            </div>
          </div>
          <form
            className="border-t border-line/10 p-3 space-y-2"
            onSubmit={(e) => {
              e.preventDefault();
              const t = instruction.trim();
              if (!t) return;
              setInstruction("");
              void runEdit(t.includes("skill") || /put .* first/i.test(t) ? "skills" : "summary", t);
            }}
          >
            <div className="flex items-center justify-between gap-2">
              <span className="text-2xs text-ink-muted">Edit model</span>
              <ModelPicker size="xs" align="right" dropUp title="Model used for AI edits" />
            </div>
            <div className="flex gap-2">
              <input
                className="flex-1 min-w-0 text-sm px-3 py-2 rounded-xl bg-well text-ink placeholder:text-ink-faint border border-transparent focus:bg-surface focus:outline-none focus:border-primary"
                placeholder="e.g. lead with payments…"
                value={instruction}
                disabled={streaming}
                onChange={(e) => setInstruction(e.target.value)}
              />
              <button
                className="px-4 py-2 rounded-xl bg-primary text-primary-ink text-sm font-medium disabled:opacity-40"
                disabled={streaming || !instruction.trim()}
                type="submit"
              >Send</button>
            </div>
          </form>
        </aside>
      </div>
    </div>
  );
};
