import React, { useEffect, useState } from "react";
import { useJobberStore } from "../hooks/useJobberStore";
import { apiFetch } from "../lib/api";
import { SettingsProvidersSkeleton } from "./Skeleton";

export const AiProvidersPanel: React.FC = () => {
  const { state, refreshAiProviders, setSelectedAi, onAuthLost, showToast } = useJobberStore();
  const providersData = state.aiProviders;
  const providers = providersData?.providers ?? [];

  const [selectedProvider, setSelectedProvider] = useState("");
  const [apiKeyInput, setApiKeyInput] = useState("");
  const [aiStatus, setAiStatus] = useState("");
  const [aiSaving, setAiSaving] = useState(false);

  useEffect(() => {
    void refreshAiProviders();
  }, [refreshAiProviders]);

  useEffect(() => {
    if (providers.length && !selectedProvider) {
      setSelectedProvider(providers[0].provider);
    }
  }, [providers, selectedProvider]);

  const freeIsDefault = !providers.some((p) => p.configured && p.isDefault);

  const handleSaveKey = async (e: React.FormEvent) => {
    e.preventDefault();
    const key = apiKeyInput.trim();
    if (!key) {
      setAiStatus("Paste an API key first.");
      return;
    }
    setAiSaving(true);
    setAiStatus("Saving…");
    try {
      await apiFetch(
        "/ai/providers",
        {
          method: "PUT",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            provider: selectedProvider,
            apiKey: key,
            // Models are picked directly in Chat / draft selectors; keep Free default until opted in.
            model: null,
            makeDefault: false,
          }),
        },
        onAuthLost
      );
      setApiKeyInput("");
      setAiStatus("Saved ✓ Choose a model directly in Chat or Drafts.");
      showToast("AI provider key saved");
      await refreshAiProviders();
    } catch {
      setAiStatus("Save failed — check the key and that BYOK_MASTER_KEY is set.");
    } finally {
      setAiSaving(false);
    }
  };

  const handleMakeDefault = async (provider: string) => {
    try {
      await apiFetch(
        `/ai/providers/${encodeURIComponent(provider)}/default`,
        { method: "POST" },
        onAuthLost
      );
      if (provider === "free") {
        setSelectedAi({ provider: "free", model: null });
      }
      showToast("Default AI provider updated");
      await refreshAiProviders();
    } catch {
      showToast("Could not update default provider.");
    }
  };

  const handleRemoveProvider = async (provider: string) => {
    if (!window.confirm("Remove this API key?")) return;
    try {
      await apiFetch(
        `/ai/providers/${encodeURIComponent(provider)}`,
        { method: "DELETE" },
        onAuthLost
      );
      showToast("API key removed");
      await refreshAiProviders();
    } catch {
      showToast("Could not remove API key.");
    }
  };

  return (
    <div className="space-y-5">
      <div>
        <h3 className="text-sm font-semibold text-ink">AI Providers (BYOK)</h3>
        <p className="text-xs text-ink-muted mt-0.5 leading-relaxed">
          Add your own API keys here (stored encrypted). Pick the exact model right inside Chat
          or draft actions. <strong className="text-ink">Free</strong> stays the default until you
          switch. Job scoring always runs on Free.
        </p>
        {providersData && !providersData.masterKeyConfigured && (
          <p className="mt-2 text-xs font-semibold text-danger">
            Worker secret BYOK_MASTER_KEY is not set — saving keys will fail until it is configured.
          </p>
        )}
      </div>

      {providers.length > 0 && (
        <form onSubmit={handleSaveKey} className="space-y-2.5 rounded-2xl border border-line/[0.08] bg-surface-subtle/70 p-3.5">
          <div className="text-xs font-semibold text-ink">Add or update API key</div>
          <div className="flex flex-wrap gap-2">
            <select
              aria-label="AI provider"
              value={selectedProvider}
              onChange={(e) => setSelectedProvider(e.target.value)}
              className="bg-well rounded-xl px-3 py-2 text-xs sm:text-sm font-medium outline-none"
            >
              {providers.map((p) => (
                <option key={p.provider} value={p.provider}>
                  {p.label}
                </option>
              ))}
            </select>
            <input
              type="password"
              value={apiKeyInput}
              onChange={(e) => setApiKeyInput(e.target.value)}
              placeholder="Paste API key"
              autoComplete="off"
              className="flex-1 min-w-[180px] bg-well focus:bg-surface border border-transparent focus:border-primary rounded-xl px-3 py-2 text-xs sm:text-sm text-ink placeholder:text-ink-faint outline-none"
            />
            <button
              type="submit"
              disabled={aiSaving}
              className="cobalt-btn px-4 py-2 rounded-xl text-xs font-semibold shrink-0"
            >
              {aiSaving ? "Saving…" : "Save key"}
            </button>
          </div>
          {aiStatus && <div className="text-xs text-ink-muted">{aiStatus}</div>}
        </form>
      )}

      {!state.aiProvidersLoaded && !providersData ? (
        <SettingsProvidersSkeleton />
      ) : providers.length === 0 ? (
        <div className="text-xs text-ink-muted">
          Could not load providers — try signing in again.
        </div>
      ) : (
        <div className="space-y-2">
          {/* Built-in Free server option */}
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl bg-well px-4 py-3">
            <div className="min-w-0">
              <div className="text-sm font-semibold text-ink">Free</div>
              <div className="text-xs text-ink-muted">
                Built-in server AI &middot; no API key required{" "}
                {freeIsDefault && (
                  <>
                    &middot; <strong className="text-ink">default</strong>
                  </>
                )}
              </div>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              {!freeIsDefault && (
                <button
                  type="button"
                  onClick={() => void handleMakeDefault("free")}
                  className="press px-3 py-1.5 rounded-full bg-surface text-xs font-semibold text-ink"
                >
                  Make default
                </button>
              )}
            </div>
          </div>

          {providers.map((p) => (
            <div
              key={p.provider}
              className="flex flex-wrap items-center justify-between gap-3 rounded-2xl bg-well px-4 py-3"
            >
              <div className="min-w-0">
                <div className="text-sm font-semibold text-ink">{p.label}</div>
                <div className="text-xs text-ink-muted">
                  {p.configured ? (
                    <>
                      Key saved ✓
                      {p.isDefault && (
                        <>
                          {" "}
                          &middot; <strong className="text-ink">default</strong>
                        </>
                      )}
                    </>
                  ) : (
                    "No key saved"
                  )}
                </div>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                {p.configured && !p.isDefault && (
                  <button
                    type="button"
                    onClick={() => void handleMakeDefault(p.provider)}
                    className="press px-3 py-1.5 rounded-full bg-surface text-xs font-semibold text-ink"
                  >
                    Make default
                  </button>
                )}
                <button
                  type="button"
                  disabled={!p.configured}
                  onClick={() => void handleRemoveProvider(p.provider)}
                  className="press px-3 py-1.5 rounded-full bg-surface text-xs font-medium text-danger disabled:opacity-40"
                >
                  Remove
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
};
