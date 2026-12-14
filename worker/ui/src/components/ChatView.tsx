import React, { useEffect, useRef, useState } from "react";
import { useJobberStore } from "../hooks/useJobberStore";
import { apiFetch } from "../lib/api";
import { companyInitial, daysAgo, firstCity, safeUrl } from "../lib/sanitize";
import { ChatThinkingSkeleton, Skeleton } from "./Skeleton";
import type { BackendStatus, ChatApiResponse, ChatCompanyCandidate, ChatMessage } from "../types";

/**
 * Safely renders minimal digest markdown (headers, bold, links, bullet lines)
 * as pure React nodes with zero raw HTML injection.
 */
function renderInlineMarkdown(text: string): React.ReactNode[] {
  const nodes: React.ReactNode[] = [];
  const tokenRe = /(\*\*[^*]+\*\*|\[[^\]]+\]\(https?:\/\/[^)\s]+\))/g;
  let lastIdx = 0;
  let match: RegExpExecArray | null;
  let key = 0;

  while ((match = tokenRe.exec(text)) !== null) {
    if (match.index > lastIdx) {
      nodes.push(text.slice(lastIdx, match.index));
    }
    const token = match[0];
    if (token.startsWith("**") && token.endsWith("**")) {
      nodes.push(
        <strong key={key++} className="font-semibold text-[#0B0B0C]">
          {token.slice(2, -2)}
        </strong>
      );
    } else {
      const linkMatch = token.match(/^\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)$/);
      if (linkMatch) {
        const href = safeUrl(linkMatch[2]);
        if (href !== "#") {
          nodes.push(
            <a
              key={key++}
              href={href}
              target="_blank"
              rel="noopener noreferrer"
              className="text-[#1E5BFF] hover:underline font-medium"
            >
              {linkMatch[1]}
            </a>
          );
        } else {
          nodes.push(token);
        }
      } else {
        nodes.push(token);
      }
    }
    lastIdx = match.index + token.length;
  }
  if (lastIdx < text.length) {
    nodes.push(text.slice(lastIdx));
  }
  return nodes;
}

const SafeDigest: React.FC<{ markdown: string }> = ({ markdown }) => {
  const lines = markdown.split(/\r?\n/);
  return (
    <div className="mt-2.5 bg-white/80 rounded-2xl p-3.5 space-y-1.5 text-xs sm:text-sm text-[#3A3A40] leading-relaxed border border-[#11111A]/[0.05]">
      {lines.map((line, i) => {
        if (line.startsWith("### ") || line.startsWith("## ")) {
          return (
            <h3 key={i} className="text-sm font-semibold text-[#0B0B0C] pt-1">
              {line.replace(/^#{2,3}\s+/, "")}
            </h3>
          );
        }
        if (line.startsWith("# ")) {
          return (
            <h2 key={i} className="text-base font-semibold text-[#0B0B0C] pt-1">
              {line.slice(2)}
            </h2>
          );
        }
        if (line.startsWith("- ")) {
          return (
            <div key={i} className="flex gap-2">
              <span className="text-[#8A8A8E]">&bull;</span>
              <span>{renderInlineMarkdown(line.slice(2))}</span>
            </div>
          );
        }
        if (!line.trim()) {
          return <div key={i} className="h-1" />;
        }
        return <p key={i}>{renderInlineMarkdown(line)}</p>;
      })}
    </div>
  );
};

const QUICK_CHIPS = [
  "What's new today?",
  "Payments roles in Dublin",
  "Show my pipeline",
  "Draft a CV for Stripe",
];

export const ChatView: React.FC = () => {
  const {
    state,
    discoverRoles,
    pipelineRoles,
    openRoleSheet,
    openDiscoverSheet,
    reloadAll,
    downloadCvPdf,
    openDraftHtml,
    consumeChatPrompt,
    showToast,
    onAuthLost,
  } = useJobberStore();

  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [input, setInput] = useState("");
  const [sending, setSending] = useState(false);
  const [trackedMap, setTrackedMap] = useState<Record<string, string>>({});
  const [addCompanyMap, setAddCompanyMap] = useState<
    Record<string, { state: "adding" | "done" | "error"; note?: string }>
  >({});

  const inputRef = useRef<HTMLInputElement | null>(null);
  const logRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (state.chatDraftPrompt) {
      setInput(state.chatDraftPrompt);
      consumeChatPrompt();
      window.setTimeout(() => {
        inputRef.current?.focus();
        inputRef.current?.select();
      }, 40);
    }
  }, [state.chatDraftPrompt, consumeChatPrompt]);

  useEffect(() => {
    if (logRef.current) {
      logRef.current.scrollTop = logRef.current.scrollHeight;
    }
  }, [messages, sending]);

  const sendMessage = async (rawText: string) => {
    const text = rawText.trim();
    if (!text || sending) return;
    setInput("");
    const userMsg: ChatMessage = {
      id: `u_${Date.now()}`,
      role: "user",
      text,
    };
    setMessages((prev) => [...prev, userMsg]);
    setSending(true);

    try {
      const res = await apiFetch(
        "/chat",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ message: text }),
        },
        onAuthLost
      );
      const data = (await res.json()) as ChatApiResponse;
      setMessages((prev) => [
        ...prev,
        { id: `a_${Date.now()}`, role: "assistant", response: data },
      ]);
    } catch {
      setMessages((prev) => [
        ...prev,
        {
          id: `e_${Date.now()}`,
          role: "assistant",
          error: "That didn’t go through — check your connection and try again.",
        },
      ]);
    } finally {
      setSending(false);
    }
  };

  const handleConfirmTrack = async (uid: string, status: BackendStatus) => {
    setTrackedMap((prev) => ({ ...prev, [uid]: "saving" }));
    try {
      await apiFetch(
        "/applications",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ job_uid: uid, status }),
        },
        onAuthLost
      );
      setTrackedMap((prev) => ({ ...prev, [uid]: status }));
      showToast(`Tracked as ${status}`);
      void reloadAll();
    } catch {
      setTrackedMap((prev) => {
        const next = { ...prev };
        delete next[uid];
        return next;
      });
      showToast("Could not track role — please retry.");
    }
  };

  const handleConfirmAddCompany = async (msgId: string, c: ChatCompanyCandidate) => {
    setAddCompanyMap((prev) => ({ ...prev, [msgId]: { state: "adding" } }));
    try {
      const res = await apiFetch(
        "/companies/add",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ url: c.url, name: c.name }),
        },
        onAuthLost
      );
      const data = (await res.json()) as { ok?: boolean; note?: string; error?: string };
      if (!res.ok || !data.ok) throw new Error(data.error || `HTTP ${res.status}`);
      setAddCompanyMap((prev) => ({ ...prev, [msgId]: { state: "done", note: data.note } }));
      showToast(`Added ${c.name} — scraped`);
      void reloadAll();
    } catch (err) {
      setAddCompanyMap((prev) => ({
        ...prev,
        [msgId]: { state: "error", note: err instanceof Error ? err.message : "failed" },
      }));
      showToast("Could not add company — please retry.");
    }
  };

  const handleOpenJob = (uid: string) => {
    if (pipelineRoles.some((r) => r.uid === uid)) {
      openRoleSheet(uid);
    } else {
      openDiscoverSheet(uid);
    }
  };

  return (
    <section className="view-in flex-1 max-w-3xl w-full mx-auto px-4 sm:px-7 py-7 space-y-5">
      <h1 className="text-2xl sm:text-3xl font-semibold tracking-[-0.035em]">
        <span className="text-[#8A8A8E]">Ask Jobber</span>{" "}
        <span className="text-[#0B0B0C]">about your hunt.</span>
      </h1>

      <div className="lj-card p-5 sm:p-6 flex flex-col gap-4">
        <div
          ref={logRef}
          aria-live="polite"
          className="space-y-3 min-h-[260px] max-h-[54vh] overflow-y-auto pr-1"
        >
          {/* Welcome message */}
          {state.loading &&
          discoverRoles.length === 0 &&
          pipelineRoles.length === 0 ? (
            <div
              className="bg-[#F4F4F6] rounded-2xl p-4 space-y-2"
              aria-hidden="true"
            >
              <Skeleton className="h-2.5 w-12" />
              <Skeleton className="h-3 w-11/12" />
              <Skeleton className="h-3 w-3/4" />
            </div>
          ) : (
            <div className="bg-[#F4F4F6] rounded-2xl p-4 text-sm text-[#3A3A40] leading-relaxed">
              <div className="text-xs font-semibold text-[#0B0B0C] mb-1">Jobber</div>
              You have{" "}
              <strong className="text-[#0B0B0C]">
                {discoverRoles.length} fresh SWE roles
              </strong>{" "}
              in Discover and{" "}
              <strong className="text-[#0B0B0C]">
                {pipelineRoles.length} active
              </strong>{" "}
              in your Pipeline. Ask what&rsquo;s new, search roles, track applications,
              or draft a tailored CV PDF.
            </div>
          )}

          {messages.map((m) => {
            if (m.role === "user") {
              return (
                <div
                  key={m.id}
                  className="cobalt-grad rounded-2xl px-4 py-2.5 text-sm ml-10"
                >
                  {m.text}
                </div>
              );
            }

            if (m.error) {
              return (
                <div
                  key={m.id}
                  className="bg-[#FEF2F2] text-[#B91C1C] rounded-2xl p-4 text-sm mr-6"
                >
                  {m.error}
                </div>
              );
            }

            const data = m.response;
            if (!data) return null;

            return (
              <div
                key={m.id}
                className="bg-[#F4F4F6] rounded-2xl p-4 text-sm text-[#3A3A40] mr-4 space-y-3 leading-relaxed"
              >
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-xs font-semibold text-[#0B0B0C] mr-1">
                    Jobber
                  </span>
                  <span className="mono text-[11px] px-2 py-0.5 rounded-full bg-white text-[#5C5C66]">
                    {data.parsed?.intent ?? data.intent}
                  </span>
                  {data.parsed?.terms && data.parsed.terms.length > 0 && (
                    <span className="mono text-[11px] px-2 py-0.5 rounded-full bg-white text-[#5C5C66]">
                      {data.parsed.terms.join(", ")}
                    </span>
                  )}
                  {data.parsed?.tier && (
                    <span className="mono text-[11px] px-2 py-0.5 rounded-full bg-white text-[#5C5C66]">
                      Tier {data.parsed.tier}
                    </span>
                  )}
                </div>

                {data.reply && <div>{data.reply}</div>}

                {/* Add-company intent: confirm card, one-off scrape on accept */}
                {data.intent === "add_company" &&
                  data.company &&
                  (() => {
                    const c = data.company!;
                    const st = addCompanyMap[m.id];
                    return (
                      <div
                        className="bg-white rounded-2xl p-3.5 space-y-2.5"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <div className="flex items-center gap-2.5 min-w-0">
                          <div className="squircle w-8 h-8 shrink-0 flex items-center justify-center text-xs font-semibold">
                            {companyInitial(c.name)}
                          </div>
                          <div className="min-w-0">
                            <div className="text-sm font-semibold text-[#0B0B0C] truncate">
                              {c.name}
                            </div>
                            <div className="text-xs text-[#6A6A74] truncate">
                              {c.boardType}:{c.slug}
                            </div>
                          </div>
                        </div>
                        {!st ? (
                          <button
                            type="button"
                            onClick={() => void handleConfirmAddCompany(m.id, c)}
                            className="cobalt-btn px-3.5 py-1.5 rounded-full text-xs font-semibold"
                          >
                            Add &amp; scrape now
                          </button>
                        ) : st.state === "adding" ? (
                          <div className="text-xs text-[#6A6A74]">Scraping…</div>
                        ) : st.state === "done" ? (
                          <div className="text-xs font-semibold text-[#059669]">
                            Added ✓ — {st.note}
                          </div>
                        ) : (
                          <div className="text-xs text-[#B91C1C]">
                            Failed — {st.note}
                          </div>
                        )}
                      </div>
                    );
                  })()}

                {/* Digest intent */}
                {data.intent === "digest" &&
                  (data.digest ? (
                    <SafeDigest markdown={data.digest} />
                  ) : (
                    <div className="text-xs text-[#6A6A74]">
                      No digest yet — the nightly run is at 04:00 UTC.
                    </div>
                  ))}

                {/* Pipeline intent */}
                {data.intent === "pipeline" && (
                  <div className="space-y-2">
                    {(data.applications ?? []).length === 0 ? (
                      <div className="text-xs text-[#6A6A74]">
                        Nothing tracked yet — mark a role Interested in Discover or ask
                        me to track one.
                      </div>
                    ) : (
                      (data.applications ?? []).map((a) => (
                        <div
                          key={a.id}
                          onClick={() => openRoleSheet(a.job_uid)}
                          className="bg-white rounded-xl p-3 flex items-center justify-between gap-3 cursor-pointer hover:bg-[#FAFAFC]"
                        >
                          <div className="min-w-0">
                            <div className="text-sm font-medium text-[#0B0B0C] truncate">
                              {a.title}
                            </div>
                            <div className="text-xs text-[#6A6A74] truncate">
                              {a.company} &middot; {daysAgo(a.updated_at)}
                            </div>
                          </div>
                          <span className="mono text-[11px] px-2.5 py-0.5 rounded-full bg-[#F4F4F6] text-[#0B0B0C] shrink-0">
                            {a.status}
                          </span>
                        </div>
                      ))
                    )}
                  </div>
                )}

                {/* Search / Track / Draft intents */}
                {data.intent !== "digest" &&
                  data.intent !== "pipeline" &&
                  data.intent !== "add_company" && (
                  <div className="space-y-2">
                    {(data.jobs ?? []).length === 0 ? (
                      <div className="text-xs text-[#6A6A74]">
                        No matches in the last 30 days — try different terms.
                      </div>
                    ) : (
                      (data.jobs ?? []).map((j) => {
                        const trackState = trackedMap[j.uid];
                        const targetStatus: BackendStatus =
                          data.parsed?.status ?? "interested";
                        const href = safeUrl(j.url);
                        return (
                          <div
                            key={j.uid}
                            onClick={() => handleOpenJob(j.uid)}
                            className="bg-white rounded-2xl p-3.5 space-y-2.5 cursor-pointer hover:shadow-sm transition-shadow"
                          >
                            <div className="flex items-start justify-between gap-2">
                              <div className="flex items-center gap-2.5 min-w-0">
                                <div className="squircle w-8 h-8 shrink-0 flex items-center justify-center text-xs font-semibold">
                                  {companyInitial(j.company)}
                                </div>
                                <div className="min-w-0">
                                  <div className="text-sm font-semibold text-[#0B0B0C] truncate">
                                    {j.title}
                                  </div>
                                  <div className="text-xs text-[#6A6A74] truncate">
                                    {j.company} &middot; {firstCity(j.city, j.country)}
                                  </div>
                                </div>
                              </div>
                              {j.fit != null && (
                                <span className="mono text-xs font-semibold px-2 py-0.5 rounded-full bg-[#F4F4F6] text-[#0B0B0C] shrink-0">
                                  Fit {j.fit}
                                </span>
                              )}
                            </div>

                            {data.intent === "track" && (
                              <div
                                className="flex items-center gap-2 pt-1"
                                onClick={(e) => e.stopPropagation()}
                              >
                                {trackState && trackState !== "saving" ? (
                                  <span className="text-xs font-semibold text-[#059669]">
                                    Tracked as {trackState} ✓
                                  </span>
                                ) : (
                                  <button
                                    type="button"
                                    disabled={trackState === "saving"}
                                    onClick={() =>
                                      void handleConfirmTrack(j.uid, targetStatus)
                                    }
                                    className="cobalt-btn px-3.5 py-1.5 rounded-full text-xs font-semibold"
                                  >
                                    {trackState === "saving"
                                      ? "Tracking…"
                                      : `Track — ${targetStatus}`}
                                  </button>
                                )}
                              </div>
                            )}

                            {data.intent === "draft" && (
                              <div
                                className="flex flex-wrap items-center gap-2 pt-1"
                                onClick={(e) => e.stopPropagation()}
                              >
                                <button
                                  type="button"
                                  onClick={() => void downloadCvPdf(j.uid, j.company)}
                                  className="cobalt-btn px-3.5 py-1.5 rounded-full text-xs font-semibold"
                                >
                                  Download CV PDF
                                </button>
                                <button
                                  type="button"
                                  onClick={() => void openDraftHtml(j.uid)}
                                  className="press px-3.5 py-1.5 rounded-full bg-[#F4F4F6] hover:bg-[#E7E7EC] text-xs font-semibold text-[#0B0B0C]"
                                >
                                  Open &amp; edit CV
                                </button>
                                {href !== "#" && (
                                  <a
                                    href={href}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    className="press px-3.5 py-1.5 rounded-full bg-[#F4F4F6] hover:bg-[#E7E7EC] text-xs font-semibold text-[#0B0B0C]"
                                  >
                                    Apply ↗
                                  </a>
                                )}
                              </div>
                            )}
                          </div>
                        );
                      })
                    )}
                  </div>
                )}
              </div>
            );
          })}

          {sending && <ChatThinkingSkeleton />}
        </div>

        {/* Quick Chips */}
        <div className="flex flex-wrap gap-2">
          {QUICK_CHIPS.map((chip) => (
            <button
              key={chip}
              type="button"
              onClick={() => void sendMessage(chip)}
              className="press text-xs px-3.5 py-1.5 rounded-full bg-[#F4F4F6] hover:bg-[#E9E9EE] text-[#0B0B0C] font-medium"
            >
              {chip}
            </button>
          ))}
        </div>

        {/* Composer */}
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void sendMessage(input);
          }}
          className="flex gap-2"
        >
          <input
            ref={inputRef}
            type="text"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            placeholder="Ask about roles, pipeline, or draft a CV PDF…"
            className="flex-1 min-w-0 bg-[#F4F4F6] focus:bg-white border border-transparent focus:border-[#0B0B0C] rounded-full px-4 py-2.5 text-sm outline-none transition-colors"
          />
          <button
            type="submit"
            disabled={sending || !input.trim()}
            className="cobalt-btn px-5 py-2.5 rounded-full text-sm font-semibold"
          >
            Send
          </button>
        </form>
      </div>
    </section>
  );
};
