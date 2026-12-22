import React, { useEffect, useRef, useState } from "react";
import { useJobberStore } from "../hooks/useJobberStore";
import { apiFetch } from "../lib/api";
import { loadCustomModels, saveCustomModels } from "../lib/storage";
import type { AiModelOption, AiProvider } from "../types";

const MODEL_ID_RE = /^[A-Za-z0-9._:/-]{1,80}$/;

interface ModelPickerProps {
  size?: "xs" | "sm";
  align?: "left" | "right";
  dropUp?: boolean;
  title?: string;
  className?: string;
}

interface CustomCheckState {
  status: "idle" | "checking" | "error";
  message?: string;
  transient?: boolean;
}

function providerModels(p: AiProvider): AiModelOption[] {
  if (p.models && p.models.length > 0) return p.models;
  return [{ id: p.defaultModel, label: p.defaultModel }];
}

function activeModelId(p: AiProvider, selectedModel: string | null): string {
  return selectedModel || p.model || p.defaultModel;
}

export const ModelPicker: React.FC<ModelPickerProps> = ({
  size = "xs",
  align = "left",
  dropUp = false,
  title = "Choose AI model",
  className = "",
}) => {
  const { state, setSelectedAi, openSettings, showToast, onAuthLost } = useJobberStore();
  const [open, setOpen] = useState(false);
  const [expanded, setExpanded] = useState<string | null>(null);
  const [customModels, setCustomModels] = useState<Record<string, string[]>>(() => loadCustomModels());
  const [customDraft, setCustomDraft] = useState<Record<string, string>>({});
  const [checkState, setCheckState] = useState<Record<string, CustomCheckState>>({});
  const wrapRef = useRef<HTMLDivElement | null>(null);

  const providers = state.aiProviders?.providers ?? [];
  const configured = providers.filter((p) => p.configured);
  const freeIsDefault = !configured.some((p) => p.isDefault);
  const sel = state.selectedAi;
  const activeByok =
    sel.provider !== "free" ? configured.find((p) => p.provider === sel.provider) : undefined;

  useEffect(() => {
    if (!open) return;
    setExpanded(activeByok?.provider ?? null);
    const onPointerDown = (e: PointerEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        setOpen(false);
      }
    };
    window.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown, true);
    };
  }, [open, activeByok?.provider]);

  let triggerLabel = "Free";
  if (activeByok) {
    const id = activeModelId(activeByok, sel.model);
    const match = providerModels(activeByok).find((m) => m.id === id);
    triggerLabel = match ? match.label : id;
  }

  const pickModel = (providerId: string, modelId: string) => {
    setSelectedAi({ provider: providerId, model: modelId });
    setOpen(false);
  };

  const rememberAndPickCustom = (p: AiProvider, modelId: string, toastNote?: string) => {
    const curatedIds = new Set(providerModels(p).map((m) => m.id));
    if (!curatedIds.has(modelId)) {
      const existing = customModels[p.provider] ?? [];
      if (!existing.includes(modelId)) {
        const next = { ...customModels, [p.provider]: [...existing, modelId] };
        setCustomModels(next);
        saveCustomModels(next);
      }
    }
    setCustomDraft((prev) => ({ ...prev, [p.provider]: "" }));
    setCheckState((prev) => ({ ...prev, [p.provider]: { status: "idle" } }));
    setSelectedAi({ provider: p.provider, model: modelId });
    setOpen(false);
    if (toastNote) showToast(toastNote);
  };

  const removeCustomModel = (providerId: string, modelId: string) => {
    const nextList = (customModels[providerId] ?? []).filter((m) => m !== modelId);
    const next = { ...customModels };
    if (nextList.length) next[providerId] = nextList;
    else delete next[providerId];
    setCustomModels(next);
    saveCustomModels(next);
    if (sel.provider === providerId && sel.model === modelId) {
      setSelectedAi({ provider: "free", model: null });
    }
  };

  const verifyCustomModel = async (p: AiProvider) => {
    const raw = (customDraft[p.provider] ?? "").trim();
    if (!raw) {
      setCheckState((prev) => ({
        ...prev,
        [p.provider]: { status: "error", message: "Enter a model ID first." },
      }));
      return;
    }
    if (!MODEL_ID_RE.test(raw)) {
      setCheckState((prev) => ({
        ...prev,
        [p.provider]: {
          status: "error",
          message: "Invalid format — use letters, numbers, . _ - / :",
        },
      }));
      return;
    }

    setCheckState((prev) => ({ ...prev, [p.provider]: { status: "checking" } }));
    try {
      const res = await apiFetch(
        `/ai/providers/${encodeURIComponent(p.provider)}/check-model`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ model: raw }),
        },
        onAuthLost
      );
      const data = (await res.json()) as { valid?: boolean; reason?: string; transient?: boolean };
      if (data.valid) {
        rememberAndPickCustom(p, raw, `Verified & selected ${raw}`);
        return;
      }
      setCheckState((prev) => ({
        ...prev,
        [p.provider]: {
          status: "error",
          message: data.reason || `Model "${raw}" could not be verified.`,
          transient: Boolean(data.transient),
        },
      }));
    } catch {
      setCheckState((prev) => ({
        ...prev,
        [p.provider]: {
          status: "error",
          message: "Could not verify right now — check your connection.",
          transient: true,
        },
      }));
    }
  };

  return (
    <div ref={wrapRef} className={["relative inline-block", className].join(" ").trim()}>
      <button
        type="button"
        title={title}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={`AI model: ${triggerLabel}`}
        onClick={() => setOpen((v) => !v)}
        className={[
          "press inline-flex items-center gap-1.5 rounded-full bg-well hover:bg-well-hover text-ink font-medium max-w-[14rem]",
          size === "sm" ? "px-3 py-1.5 text-xs" : "px-2.5 py-1 text-xs-tight",
        ].join(" ")}
      >
        <svg
          aria-hidden="true"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth={1.9}
          strokeLinecap="round"
          strokeLinejoin="round"
          className="ui-icon-xs text-ink-3 shrink-0"
        >
          <path d="M12 3l1.9 4.9L19 10l-5.1 2.1L12 17l-1.9-4.9L5 10l5.1-2.1L12 3Z" />
        </svg>
        <span className="truncate">{triggerLabel}</span>
        <svg
          aria-hidden="true"
          viewBox="0 0 12 8"
          fill="none"
          stroke="currentColor"
          strokeWidth={1.8}
          strokeLinecap="round"
          strokeLinejoin="round"
          className={[
            "ui-icon-xs text-ink-faint shrink-0 transition-transform duration-150",
            open ? "rotate-180" : "",
          ].join(" ")}
        >
          <path d="M1.5 1.75 6 6.25l4.5-4.5" />
        </svg>
      </button>

      {open && (
        <div
          role="menu"
          aria-label="Select AI model"
          className={[
            "view-in absolute z-30 w-72 max-w-[calc(100vw-2rem)] max-h-[26rem] overflow-y-auto lj-card !rounded-2xl p-1.5 space-y-0.5",
            align === "right" ? "right-0" : "left-0",
            dropUp ? "bottom-full mb-2" : "top-full mt-2",
          ].join(" ")}
        >
          {/* Built-in Free option */}
          <button
            type="button"
            role="menuitemradio"
            aria-checked={!activeByok}
            onClick={() => {
              setSelectedAi({ provider: "free", model: null });
              setOpen(false);
            }}
            className={[
              "press w-full flex items-center justify-between gap-2 px-3 py-2 rounded-xl text-left",
              !activeByok ? "bg-well" : "hover:bg-well/70",
            ].join(" ")}
          >
            <span className="min-w-0">
              <span className="flex items-center gap-1.5 text-xs font-semibold text-ink">
                Free
                {freeIsDefault && (
                  <span className="text-2xs font-medium px-1.5 py-0.5 rounded-full bg-surface text-ink-muted">
                    default
                  </span>
                )}
              </span>
              <span className="block text-xs-tight text-ink-muted truncate">
                Built-in server AI
              </span>
            </span>
            {!activeByok && (
              <span aria-hidden="true" className="text-xs font-bold text-ink shrink-0">
                ✓
              </span>
            )}
          </button>

          {/* Configured BYOK providers with expandable model sub-menus */}
          {configured.map((p) => {
            const isProviderActive = activeByok?.provider === p.provider;
            const isExpanded = expanded === p.provider;
            const currentId = isProviderActive ? activeModelId(p, sel.model) : null;
            const curated = providerModels(p);
            const savedCustom = (customModels[p.provider] ?? []).filter(
              (id) => !curated.some((m) => m.id === id)
            );
            const draftVal = customDraft[p.provider] ?? "";
            const st = checkState[p.provider] ?? { status: "idle" };

            return (
              <div key={p.provider} className="space-y-0.5">
                <button
                  type="button"
                  aria-expanded={isExpanded}
                  onClick={() => setExpanded(isExpanded ? null : p.provider)}
                  className={[
                    "press w-full flex items-center justify-between gap-2 px-3 py-2 rounded-xl text-left",
                    isProviderActive && !isExpanded ? "bg-well" : "hover:bg-well/70",
                  ].join(" ")}
                >
                  <span className="min-w-0 flex-1">
                    <span className="flex items-center gap-1.5 text-xs font-semibold text-ink">
                      <span className="truncate">{p.label}</span>
                      {p.isDefault && (
                        <span className="text-2xs font-medium px-1.5 py-0.5 rounded-full bg-surface text-ink-muted shrink-0">
                          default
                        </span>
                      )}
                      {isProviderActive && (
                        <span
                          aria-hidden="true"
                          className="w-1.5 h-1.5 rounded-full bg-accent shrink-0"
                        />
                      )}
                    </span>
                    {isProviderActive && currentId && (
                      <span className="mono block text-2xs text-ink-muted truncate">
                        {currentId}
                      </span>
                    )}
                  </span>
                  <svg
                    aria-hidden="true"
                    viewBox="0 0 8 12"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth={1.8}
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    className={[
                      "ui-icon-xs text-ink-faint shrink-0 transition-transform duration-150",
                      isExpanded ? "rotate-90 text-ink" : "",
                    ].join(" ")}
                  >
                    <path d="M1.75 1.5 6.25 6l-4.5 4.5" />
                  </svg>
                </button>

                {isExpanded && (
                  <div
                    role="group"
                    aria-label={`${p.label} models`}
                    className="ml-3 pl-2.5 border-l border-line/10 py-1 space-y-0.5"
                  >
                    {curated.map((m) => {
                      const checked = currentId === m.id;
                      return (
                        <button
                          key={m.id}
                          type="button"
                          role="menuitemradio"
                          aria-checked={checked}
                          onClick={() => pickModel(p.provider, m.id)}
                          className={[
                            "press w-full flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-xl text-left",
                            checked ? "bg-well" : "hover:bg-well/70",
                          ].join(" ")}
                        >
                          <span className="min-w-0">
                            <span className="flex items-center gap-1.5 text-xs-tight font-semibold text-ink">
                              <span className="truncate">{m.label}</span>
                              {m.tier && (
                                <span className="text-2xs font-normal text-ink-faint shrink-0">
                                  {m.tier}
                                </span>
                              )}
                            </span>
                            <span className="mono block text-2xs text-ink-muted truncate">
                              {m.id}
                            </span>
                          </span>
                          {checked && (
                            <span aria-hidden="true" className="text-xs font-bold text-ink shrink-0">
                              ✓
                            </span>
                          )}
                        </button>
                      );
                    })}

                    {savedCustom.map((id) => {
                      const checked = currentId === id;
                      return (
                        <div
                          key={id}
                          className={[
                            "flex items-center justify-between gap-1 rounded-xl pr-1",
                            checked ? "bg-well" : "hover:bg-well/70",
                          ].join(" ")}
                        >
                          <button
                            type="button"
                            role="menuitemradio"
                            aria-checked={checked}
                            onClick={() => pickModel(p.provider, id)}
                            className="flex-1 min-w-0 flex items-center justify-between gap-2 px-2.5 py-1.5 text-left"
                          >
                            <span className="min-w-0">
                              <span className="mono block text-xs-tight font-medium text-ink truncate">
                                {id}
                              </span>
                              <span className="block text-2xs text-ink-faint">custom</span>
                            </span>
                            {checked && (
                              <span aria-hidden="true" className="text-xs font-bold text-ink shrink-0">
                                ✓
                              </span>
                            )}
                          </button>
                          <button
                            type="button"
                            aria-label={`Remove custom model ${id}`}
                            onClick={() => removeCustomModel(p.provider, id)}
                            className="px-1.5 py-1 text-xs-tight text-ink-faint hover:text-danger shrink-0"
                          >
                            &times;
                          </button>
                        </div>
                      );
                    })}

                    {/* Custom model entry with live verification */}
                    <div className="pt-1.5 mt-1 border-t border-line/[0.08] px-1 space-y-1.5">
                      <div className="flex items-center gap-1.5">
                        <input
                          type="text"
                          value={draftVal}
                          disabled={st.status === "checking"}
                          onChange={(e) => {
                            setCustomDraft((prev) => ({ ...prev, [p.provider]: e.target.value }));
                            if (st.status === "error") {
                              setCheckState((prev) => ({ ...prev, [p.provider]: { status: "idle" } }));
                            }
                          }}
                          onKeyDown={(e) => {
                            if (e.key === "Enter") {
                              e.preventDefault();
                              e.stopPropagation();
                              void verifyCustomModel(p);
                            }
                          }}
                          placeholder="Custom model ID…"
                          aria-label={`Custom model ID for ${p.label}`}
                          className="mono flex-1 min-w-0 bg-well focus:bg-surface border border-transparent focus:border-primary rounded-lg px-2 py-1 text-2xs text-ink outline-none"
                        />
                        <button
                          type="button"
                          disabled={st.status === "checking" || !draftVal.trim()}
                          onClick={() => void verifyCustomModel(p)}
                          className="press px-2.5 py-1 rounded-lg bg-primary text-primary-ink text-2xs font-semibold disabled:opacity-40 shrink-0"
                        >
                          {st.status === "checking" ? "…" : "Check"}
                        </button>
                      </div>
                      {st.status === "error" && st.message && (
                        <div className="text-2xs text-danger leading-snug space-y-1">
                          <div>{st.message}</div>
                          {st.transient && MODEL_ID_RE.test(draftVal.trim()) && (
                            <button
                              type="button"
                              onClick={() =>
                                rememberAndPickCustom(
                                  p,
                                  draftVal.trim(),
                                  `Selected ${draftVal.trim()} (unverified)`
                                )
                              }
                              className="font-semibold text-accent hover:underline"
                            >
                              Use anyway
                            </button>
                          )}
                        </div>
                      )}
                    </div>
                  </div>
                )}
              </div>
            );
          })}

          <div className="pt-1 mt-1 border-t border-line/[0.08]">
            <button
              type="button"
              onClick={() => {
                setOpen(false);
                openSettings("ai");
              }}
              className="press w-full px-3 py-1.5 rounded-xl text-left text-xs-tight font-semibold text-accent hover:bg-well"
            >
              Manage API keys&hellip;
            </button>
          </div>
        </div>
      )}
    </div>
  );
};
