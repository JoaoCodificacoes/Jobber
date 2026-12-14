import React, { useCallback, useEffect, useState } from "react";
import { useJobberStore } from "../hooks/useJobberStore";
import { apiFetch, fetchDraftBlob } from "../lib/api";
import { SettingsProfileSkeleton, SettingsProvidersSkeleton } from "./Skeleton";
import type { AiProvidersResponse, FactsResponse, ProfileResponse } from "../types";

interface CvParseReport {
  lines: number;
  repaired: number;
  unplaced: string[];
}

function parsedStatus(report: CvParseReport | null | undefined): string {
  if (!report) return "Saved ✓ — drafts will use this CV.";
  const restored = report.repaired ? ` (${report.repaired} restored after the first pass)` : "";
  return report.unplaced.length
    ? `Saved — ${report.unplaced.length} of ${report.lines} lines need a home; review them in the CV editor.`
    : `Saved ✓ — all ${report.lines} lines of your CV captured${restored}.`;
}

interface SettingsViewProps {
  userLabel: string | null;
  onSignOut: () => void;
}

const PROFILE_FIELDS: { key: "roles" | "levels" | "exclude_levels" | "dealbreakers"; label: string }[] = [
  { key: "roles", label: "Roles / domains" },
  { key: "levels", label: "Target levels" },
  { key: "exclude_levels", label: "Excluded levels (not scored)" },
  { key: "dealbreakers", label: "Dealbreakers" },
];

export const SettingsView: React.FC<SettingsViewProps> = ({ userLabel, onSignOut }) => {
  const { onAuthLost, showToast, openBaseCv } = useJobberStore();

  const [providersData, setProvidersData] = useState<AiProvidersResponse | null>(null);
  const [profileData, setProfileData] = useState<ProfileResponse | null>(null);
  const [loading, setLoading] = useState(true);

  // BYOK form state
  const [selectedProvider, setSelectedProvider] = useState("");
  const [modelInput, setModelInput] = useState("");
  const [apiKeyInput, setApiKeyInput] = useState("");
  const [aiStatus, setAiStatus] = useState("");
  const [aiSaving, setAiSaving] = useState(false);

  // Search profile form state
  const [spQuery, setSpQuery] = useState("");
  const [spLists, setSpLists] = useState<Record<string, string>>({
    roles: "",
    levels: "",
    exclude_levels: "",
    dealbreakers: "",
  });
  const [spTiers, setSpTiers] = useState<string[]>([]);
  const [spStatus, setSpStatus] = useState("");
  const [spSaving, setSpSaving] = useState(false);

  // CV upload state
  const [cvText, setCvText] = useState("");
  const [cvStatus, setCvStatus] = useState("");
  const [cvSaving, setCvSaving] = useState(false);
  const [cvKeywords, setCvKeywords] = useState<string[] | null>(null);
  const [cvFacts, setCvFacts] = useState<Record<string, unknown> | null>(null);
  const [cvReport, setCvReport] = useState<CvParseReport | null>(null);

  const loadSettings = useCallback(async () => {
    setLoading(true);
    const [prov, prof, facts] = await Promise.all([
      apiFetch("/ai/providers", {}, onAuthLost)
        .then((r) => r.json() as Promise<AiProvidersResponse>)
        .catch(() => null),
      apiFetch("/profile", {}, onAuthLost)
        .then((r) => r.json() as Promise<ProfileResponse>)
        .catch(() => null),
      apiFetch("/facts", {}, onAuthLost)
        .then((r) => r.json() as Promise<FactsResponse>)
        .catch(() => null),
    ]);
    setCvKeywords(facts?.keywords ?? []);
    setCvFacts(facts?.facts ?? null);
    apiFetch("/cv", {}, onAuthLost)
      .then((r) => r.json() as Promise<{ report?: CvParseReport | null }>)
      .then((j) => setCvReport(j.report ?? null))
      .catch(() => setCvReport(null));

    setProvidersData(prov);
    if (prov?.providers?.length) {
      setSelectedProvider((prev) => prev || prov.providers[0].provider);
    }

    setProfileData(prof);
    if (prof?.config) {
      setSpQuery(prof.config.query ?? "");
      setSpLists({
        roles: (prof.config.roles ?? []).join(", "),
        levels: (prof.config.levels ?? []).join(", "),
        exclude_levels: (prof.config.exclude_levels ?? []).join(", "),
        dealbreakers: (prof.config.dealbreakers ?? []).join(", "),
      });
      setSpTiers(prof.config.tiers ?? []);
    }
    setLoading(false);
  }, [onAuthLost]);

  useEffect(() => {
    void loadSettings();
  }, [loadSettings]);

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
      const providers = providersData?.providers ?? [];
      await apiFetch(
        "/ai/providers",
        {
          method: "PUT",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            provider: selectedProvider,
            apiKey: key,
            model: modelInput.trim() || null,
            makeDefault: !providers.some((p) => p.isDefault),
          }),
        },
        onAuthLost
      );
      setApiKeyInput("");
      setModelInput("");
      setAiStatus("Saved ✓");
      showToast("AI provider key saved");
      await loadSettings();
    } catch {
      setAiStatus("Save failed — check the key and that BYOK_MASTER_KEY is set.");
    } finally {
      setAiSaving(false);
    }
  };

  const handleMakeDefault = async (provider: string) => {
    try {
      await apiFetch(`/ai/providers/${encodeURIComponent(provider)}/default`, { method: "POST" }, onAuthLost);
      showToast("Default draft provider updated");
      await loadSettings();
    } catch {
      showToast("Could not update default provider.");
    }
  };

  const handleRemoveProvider = async (provider: string) => {
    if (!window.confirm("Remove this API key?")) return;
    try {
      await apiFetch(`/ai/providers/${encodeURIComponent(provider)}`, { method: "DELETE" }, onAuthLost);
      showToast("API key removed");
      await loadSettings();
    } catch {
      showToast("Could not remove API key.");
    }
  };

  const toggleTier = (tier: string) => {
    setSpTiers((prev) =>
      prev.includes(tier) ? prev.filter((t) => t !== tier) : [...prev, tier]
    );
  };

  const handleSaveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    const split = (v: string) =>
      v
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);

    const body = {
      query: spQuery.trim(),
      roles: split(spLists.roles),
      levels: split(spLists.levels),
      exclude_levels: split(spLists.exclude_levels),
      dealbreakers: split(spLists.dealbreakers),
      tiers: spTiers,
    };

    if (!body.query) {
      setSpStatus("Search query is required.");
      return;
    }
    if (!body.tiers.length) {
      setSpStatus("Pick at least one tier.");
      return;
    }

    setSpSaving(true);
    setSpStatus("Saving…");
    try {
      await apiFetch(
        "/profile",
        {
          method: "PUT",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
        },
        onAuthLost
      );
      setSpStatus("Saved ✓ (applies to jobs scored from now on)");
      showToast("Search profile saved");
    } catch (err) {
      let msg = "Save failed";
      if (err instanceof Response) {
        try {
          const j = (await err.json()) as { details?: string[]; error?: string };
          msg += ": " + (j.details ? j.details.join("; ") : j.error ?? err.status);
        } catch {
          // ignore
        }
      }
      setSpStatus(msg);
    } finally {
      setSpSaving(false);
    }
  };

  const handleSaveCv = async (e: React.FormEvent) => {
    e.preventDefault();
    const text = cvText.trim();
    if (text.length < 40) {
      setCvStatus("Paste at least a few lines of your CV (or load a text file) first.");
      return;
    }
    setCvSaving(true);
    setCvStatus("Parsing your CV with AI…");
    try {
      const res = await apiFetch(
        "/facts",
        {
          method: "PUT",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ text }),
        },
        onAuthLost
      );
      const j = (await res.json()) as FactsResponse & { report?: CvParseReport | null };
      setCvKeywords(j.keywords ?? []);
      setCvFacts(j.facts ?? null);
      setCvReport(j.report ?? null);
      setCvText("");
      setCvStatus(parsedStatus(j.report));
      showToast("CV saved — open it to review and edit");
    } catch (err) {
      let msg = "Could not parse the CV — paste plain text and retry.";
      if (err instanceof Response) {
        try {
          msg = ((await err.json()) as { error?: string }).error ?? msg;
        } catch {
          // ignore
        }
      }
      setCvStatus(msg);
    } finally {
      setCvSaving(false);
    }
  };

  const handleCvFile = async (file: File | undefined) => {
    if (!file) return;
    if (file.name.toLowerCase().endsWith(".pdf") || file.type === "application/pdf") {
      if (file.size > 4_000_000) {
        setCvStatus("PDF too large (max 4 MB) — paste the text instead.");
        return;
      }
      setCvSaving(true);
      setCvStatus("Extracting text from your PDF…");
      try {
        const res = await apiFetch(
          "/facts",
          {
            method: "PUT",
            headers: { "content-type": "application/pdf" },
            body: file,
          },
          onAuthLost
        );
        const j = (await res.json()) as FactsResponse & { report?: CvParseReport | null };
        setCvKeywords(j.keywords ?? []);
        setCvFacts(j.facts ?? null);
        setCvReport(j.report ?? null);
        setCvStatus(parsedStatus(j.report));
        showToast("CV saved — open it to review and edit");
      } catch (err) {
        let msg = "Could not read the PDF — paste the plain text instead.";
        if (err instanceof Response) {
          try {
            msg = ((await err.json()) as { error?: string }).error ?? msg;
          } catch {
            // ignore
          }
        }
        setCvStatus(msg);
      } finally {
        setCvSaving(false);
      }
      return;
    }
    if (file.size > 500_000) {
      setCvStatus("File too large (max 500 KB) — paste the text instead.");
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      setCvText(String(reader.result ?? ""));
      setCvStatus(`Loaded ${file.name} — review and press Parse & Save.`);
    };
    reader.onerror = () => setCvStatus("Could not read that file.");
    reader.readAsText(file);
  };

  const handleDownloadCvPdf = async () => {
    setCvSaving(true);
    setCvStatus("Building your CV PDF\u2026");
    try {
      await fetchDraftBlob(
        "/cv.pdf",
        { method: "GET", downloadFilename: "CV.pdf" },
        onAuthLost
      );
      setCvStatus("Downloaded CV.pdf");
    } catch (err) {
      let msg = "Could not build the CV PDF \u2014 try again.";
      if (err instanceof Response) {
        try {
          msg = ((await err.json()) as { error?: string }).error ?? msg;
        } catch {
          msg = (await err.text().catch(() => "")).trim().slice(0, 160) || msg;
        }
      } else if (err instanceof Error) {
        msg = err.message;
      }
      setCvStatus(msg);
    } finally {
      setCvSaving(false);
    }
  };

  const providers = providersData?.providers ?? [];

  return (
    <section className="view-in flex-1 max-w-4xl w-full mx-auto px-4 sm:px-7 py-7 space-y-6">
      <h1 className="text-2xl sm:text-3xl font-semibold tracking-[-0.035em]">
        <span className="text-[#8A8A8E]">Settings</span>{" "}
        <span className="text-[#0B0B0C]">AI keys &amp; search profile.</span>
      </h1>

      {/* BYOK AI Providers Card */}
      <div className="lj-card p-5 sm:p-6 space-y-5">
        <div>
          <h2 className="text-base font-semibold tracking-[-0.015em] text-[#0B0B0C]">
            BYOK AI Providers
          </h2>
          <p className="text-xs text-[#6A6A74] mt-1 leading-relaxed">
            Paste your own API key once; CV drafts use it (billed to your provider account).
            Keys are stored encrypted. Without a key, drafts use the free built-in model.
            Scoring always stays on the free default.
          </p>
          {providersData && !providersData.masterKeyConfigured && (
            <p className="mt-2 text-xs font-semibold text-[#DC2626]">
              Worker secret BYOK_MASTER_KEY is not set — saving keys will fail until it is configured.
            </p>
          )}
        </div>

        {loading && !providersData ? (
          <SettingsProvidersSkeleton />
        ) : providers.length === 0 ? (
          <div className="text-xs text-[#6A6A74]">
            Could not load providers — try signing in again.
          </div>
        ) : (
          <div className="space-y-2.5">
            {providers.map((p) => (
              <div
                key={p.provider}
                className="flex flex-wrap items-center justify-between gap-3 rounded-2xl bg-[#F4F4F6] px-4 py-3"
              >
                <div className="min-w-0">
                  <div className="text-sm font-semibold text-[#0B0B0C]">{p.label}</div>
                  <div className="text-xs text-[#6A6A74]">
                    {p.configured ? (
                      <>
                        Key saved ✓{" "}
                        {p.isDefault && (
                          <strong className="text-[#0B0B0C]">default</strong>
                        )}{" "}
                        &middot; model <span className="mono">{p.model || p.defaultModel}</span>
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
                      className="press px-3 py-1.5 rounded-full bg-white text-xs font-semibold text-[#0B0B0C]"
                    >
                      Make default
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={!p.configured}
                    onClick={() => void handleRemoveProvider(p.provider)}
                    className="press px-3 py-1.5 rounded-full bg-white text-xs font-medium text-[#DC2626] disabled:opacity-40"
                  >
                    Remove
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}

        {providers.length > 0 && (
          <form onSubmit={handleSaveKey} className="space-y-3 pt-2 border-t border-[#11111A]/[0.06]">
            <div className="flex flex-wrap gap-2.5">
              <select
                aria-label="AI provider"
                value={selectedProvider}
                onChange={(e) => setSelectedProvider(e.target.value)}
                className="bg-[#F4F4F6] rounded-xl px-3 py-2 text-xs sm:text-sm font-medium outline-none"
              >
                {providers.map((p) => (
                  <option key={p.provider} value={p.provider}>
                    {p.label}
                  </option>
                ))}
              </select>
              <input
                type="text"
                value={modelInput}
                onChange={(e) => setModelInput(e.target.value)}
                placeholder="Model (optional)"
                autoComplete="off"
                className="bg-[#F4F4F6] focus:bg-white border border-transparent focus:border-[#0B0B0C] rounded-xl px-3 py-2 text-xs sm:text-sm outline-none min-w-[150px]"
              />
              <input
                type="password"
                value={apiKeyInput}
                onChange={(e) => setApiKeyInput(e.target.value)}
                placeholder="Paste API key"
                autoComplete="off"
                className="flex-1 min-w-[200px] bg-[#F4F4F6] focus:bg-white border border-transparent focus:border-[#0B0B0C] rounded-xl px-3 py-2 text-xs sm:text-sm outline-none"
              />
              <button
                type="submit"
                disabled={aiSaving}
                className="cobalt-btn px-4 py-2 rounded-xl text-xs font-semibold"
              >
                {aiSaving ? "Saving…" : "Save key"}
              </button>
            </div>
            {aiStatus && <div className="text-xs text-[#6A6A74]">{aiStatus}</div>}
          </form>
        )}
      </div>

      {/* Your CV Card */}
      <div className="lj-card p-5 sm:p-6 space-y-5">
        <div>
          <h2 className="text-base font-semibold tracking-[-0.015em] text-[#0B0B0C]">
            Your CV
          </h2>
          <p className="text-xs text-[#6A6A74] mt-1 leading-relaxed">
            Upload your CV once (PDF or text). Jobber parses it a single time into an
            editable document in the Jake&rsquo;s Resume layout, checks every line made it
            across, and tailors each draft from it. Edit it any time in the CV editor.
          </p>
        </div>

        {cvKeywords ? (
          <div className="rounded-2xl bg-[#F4F4F6] px-4 py-3">
            <div className="text-xs font-semibold text-[#0B0B0C]">
              CV on file ✓ {cvKeywords.length} keywords
            </div>
            {cvKeywords.length > 0 && (
              <div className="mt-1.5 flex flex-wrap gap-1.5">
                {cvKeywords.slice(0, 25).map((k) => (
                  <span
                    key={k}
                    className="mono text-[10px] px-2 py-0.5 rounded-full bg-white text-[#5C5C66]"
                  >
                    {k}
                  </span>
                ))}
              </div>
            )}
          </div>
        ) : (
          <div className="text-xs font-medium text-[#5C5C66]">
            No CV on file yet — CV drafting needs this.
          </div>
        )}

        {cvFacts && <CvFactsPreview facts={cvFacts} />}

        {cvKeywords && cvKeywords.length > 0 && (
          <div className="flex flex-wrap items-center gap-2.5">
            <button
              type="button"
              onClick={openBaseCv}
              className="cobalt-btn px-5 py-2.5 rounded-full text-xs font-semibold"
            >
              Open CV editor
            </button>
            {cvReport && (
              <span className={["text-xs", cvReport.unplaced.length ? "text-[#B45309]" : "text-[#6A6A74]"].join(" ")}>
                {parsedStatus(cvReport)}
              </span>
            )}
          </div>
        )}

        <form onSubmit={handleSaveCv} className="space-y-3">
          <div className="flex flex-wrap items-center gap-2.5">
            <label className="press px-4 py-2 rounded-xl bg-[#F4F4F6] hover:bg-[#E7E7EC] text-xs font-semibold text-[#0B0B0C] cursor-pointer">
              Load CV file (.pdf / .txt / .md / .tex / .json / .html)
              <input
                type="file"
                accept=".pdf,.txt,.md,.markdown,.tex,.json,.html,.htm,application/pdf,text/plain"
                className="hidden"
                onChange={(e) => handleCvFile(e.target.files?.[0])}
              />
            </label>
            {cvKeywords && cvKeywords.length > 0 && (
              <button
                type="button"
                onClick={handleDownloadCvPdf}
                disabled={cvSaving}
                className="press px-4 py-2 rounded-xl bg-[#F4F4F6] hover:bg-[#E7E7EC] text-xs font-semibold text-[#0B0B0C] disabled:opacity-40"
              >
                Download CV (PDF)
              </button>
            )}
          </div>
          <textarea
            rows={6}
            value={cvText}
            onChange={(e) => setCvText(e.target.value)}
            placeholder="Or paste your CV text here…"
            className="w-full bg-[#F4F4F6] focus:bg-white border border-transparent focus:border-[#0B0B0C] rounded-2xl p-3 text-sm leading-relaxed outline-none"
          />
          <div className="flex items-center gap-3">
            <button
              type="submit"
              disabled={cvSaving}
              className="cobalt-btn px-5 py-2.5 rounded-full text-xs font-semibold"
            >
              {cvSaving ? "Parsing…" : "Parse & Save"}
            </button>
            {cvStatus && <span className="text-xs text-[#6A6A74]">{cvStatus}</span>}
          </div>
        </form>
      </div>

      {/* Search Profile Card */}
      <div className="lj-card p-5 sm:p-6 space-y-5">
        <div>
          <h2 className="text-base font-semibold tracking-[-0.015em] text-[#0B0B0C]">
            Search Profile
          </h2>
          <p className="text-xs text-[#6A6A74] mt-1 leading-relaxed">
            Used by AI scoring for new SWE jobs and the nightly catch-up. Comma-separated lists.
            {profileData && !profileData.stored && " Showing built-in defaults (no saved profile yet)."}
          </p>
        </div>

        {loading && !profileData ? (
          <SettingsProfileSkeleton />
        ) : !profileData?.config ? (
          <div className="text-xs text-[#6A6A74]">
            Could not load the search profile — try signing in again.
          </div>
        ) : (
          <form onSubmit={handleSaveProfile} className="space-y-4">
            <div>
              <label className="text-xs font-medium text-[#6A6A74] block mb-1">
                Search query
              </label>
              <textarea
                rows={3}
                maxLength={500}
                value={spQuery}
                onChange={(e) => setSpQuery(e.target.value)}
                className="w-full bg-[#F4F4F6] focus:bg-white border border-transparent focus:border-[#0B0B0C] rounded-2xl p-3 text-sm outline-none"
              />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
              {PROFILE_FIELDS.map(({ key, label }) => (
                <div key={key}>
                  <label className="text-xs font-medium text-[#6A6A74] block mb-1">
                    {label}
                  </label>
                  <input
                    type="text"
                    value={spLists[key] ?? ""}
                    onChange={(e) =>
                      setSpLists((prev) => ({ ...prev, [key]: e.target.value }))
                    }
                    className="w-full bg-[#F4F4F6] focus:bg-white border border-transparent focus:border-[#0B0B0C] rounded-xl px-3.5 py-2 text-sm outline-none"
                  />
                </div>
              ))}
            </div>

            <div>
              <span className="text-xs font-medium text-[#6A6A74] block mb-2">
                Tiers to score
              </span>
              <div className="flex items-center gap-3">
                {["A", "B", "C"].map((tier) => (
                  <label
                    key={tier}
                    className="inline-flex items-center gap-2 px-3.5 py-1.5 rounded-full bg-[#F4F4F6] text-xs font-semibold text-[#0B0B0C] cursor-pointer"
                  >
                    <input
                      type="checkbox"
                      checked={spTiers.includes(tier)}
                      onChange={() => toggleTier(tier)}
                      className="accent-[#0B0B0C]"
                    />
                    Tier {tier}
                  </label>
                ))}
              </div>
            </div>

            <div className="flex items-center gap-3 pt-1">
              <button
                type="submit"
                disabled={spSaving}
                className="cobalt-btn px-5 py-2.5 rounded-full text-xs font-semibold"
              >
                {spSaving ? "Saving…" : "Save profile"}
              </button>
              {spStatus && <span className="text-xs text-[#6A6A74]">{spStatus}</span>}
            </div>
          </form>
        )}
      </div>

      {/* Session Card */}
      <div className="lj-card p-5 sm:p-6 flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-base font-semibold tracking-[-0.015em] text-[#0B0B0C]">
            Session
          </h2>
          <p className="text-xs text-[#6A6A74] mt-0.5">
            {userLabel ? `Signed in as ${userLabel}` : "Authenticated with Clerk"}
          </p>
        </div>
        <button
          type="button"
          onClick={onSignOut}
          className="press px-4 py-2 rounded-full bg-[#FEF2F2] hover:bg-[#FEE2E2] text-[#DC2626] text-xs font-semibold"
        >
          Sign out
        </button>
      </div>
    </section>
  );
};

type FactEntry = {
  role?: string;
  title?: string;
  name?: string;
  degree?: string;
  company?: string;
  school?: string;
  dates?: string;
  bullets?: unknown[];
};

function factEntries(v: unknown): { title: string; sub: string; bullets: number }[] {
  if (!Array.isArray(v)) return [];
  return v
    .map((e) => {
      const o = (e ?? {}) as FactEntry;
      const title =
        [o.role, o.title, o.degree, o.name].find((x) => typeof x === "string" && x.trim()) ?? "";
      const sub =
        [o.company, o.school].find((x) => typeof x === "string" && x.trim()) ?? "";
      return {
        title,
        sub,
        bullets: Array.isArray(o.bullets) ? o.bullets.length : 0,
      };
    })
    .filter((e) => e.title || e.sub);
}

function CvFactsPreview({ facts }: { facts: Record<string, unknown> }) {
  const name = typeof facts.name === "string" && facts.name ? facts.name : null;
  const experience = factEntries(facts.experience);
  const projects = factEntries(facts.projects);
  const education = factEntries(facts.education);
  const totalBullets =
    experience.reduce((n, e) => n + e.bullets, 0) + projects.reduce((n, e) => n + e.bullets, 0);
  if (!name && !experience.length && !projects.length && !education.length) return null;
  const rows = [
    { heading: "Experience", entries: experience },
    { heading: "Projects", entries: projects },
    { heading: "Education", entries: education },
  ].filter((s) => s.entries.length > 0);
  return (
    <div className="rounded-2xl bg-[#F4F4F6] px-4 py-3 mt-2">
      <div className="text-xs font-semibold text-[#0B0B0C]">
        Captured facts{name ? ` — ${name}` : ""}
        {totalBullets > 0 && (
          <span className="font-normal text-[#6A6A74]">
            {" "}
            · {totalBullets} bullet{totalBullets === 1 ? "" : "s"} kept verbatim
          </span>
        )}
      </div>
      <div className="mt-1.5 space-y-1.5">
        {rows.map((s) => (
          <div key={s.heading}>
            <div className="text-[10px] font-semibold uppercase tracking-wide text-[#5C5C66]">
              {s.heading}
            </div>
            {s.entries.slice(0, 6).map((e, i) => (
              <div key={i} className="text-[11px] text-[#5C5C66] leading-snug">
                {e.title}
                {e.sub && <span className="text-[#8A8A94]"> @ {e.sub}</span>}
                <span className="text-[#8A8A94]">
                  {" "}
                  · {e.bullets} bullet{e.bullets === 1 ? "" : "s"}
                </span>
              </div>
            ))}
          </div>
        ))}
      </div>
      <p className="text-[10px] text-[#8A8A94] mt-1.5">
        Experience bullets, metrics and projects are stored as-is; skills are flattened to keywords
        only for matching.
      </p>
    </div>
  );
}
