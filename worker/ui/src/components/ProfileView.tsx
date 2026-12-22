import React, { useCallback, useEffect, useState } from "react";
import { useJobberStore } from "../hooks/useJobberStore";
import { apiFetch, fetchDraftBlob } from "../lib/api";
import { SettingsProfileSkeleton } from "./Skeleton";
import { hasSavedFacts, ProfileDataForm, ProfileDataSummary } from "./ProfileDataForm";
import type { FactsResponse, ProfileResponse, SearchProfileConfig } from "../types";

type DataMode = "manual" | "upload" | "linkedin";

const PROFILE_FIELDS: { key: "roles" | "levels" | "exclude_levels" | "dealbreakers"; label: string }[] = [
  { key: "roles", label: "Roles / domains" },
  { key: "levels", label: "Target levels" },
  { key: "exclude_levels", label: "Excluded levels (not scored)" },
  { key: "dealbreakers", label: "Dealbreakers" },
];

export const ProfileView: React.FC = () => {
  const { onAuthLost, showToast } = useJobberStore();

  const [profileData, setProfileData] = useState<ProfileResponse | null>(null);
  const [loading, setLoading] = useState(true);

  // Search profile state
  const [editingSearch, setEditingSearch] = useState(false);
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

  // Personal data / facts state
  const [editingData, setEditingData] = useState(false);
  const [dataMode, setDataMode] = useState<DataMode>("manual");
  const [cvText, setCvText] = useState("");
  const [cvStatus, setCvStatus] = useState("");
  const [cvSaving, setCvSaving] = useState(false);
  const [cvKeywords, setCvKeywords] = useState<string[] | null>(null);
  const [cvFacts, setCvFacts] = useState<Record<string, unknown> | null>(null);
  const [factsVersion, setFactsVersion] = useState(0);
  const [factsError, setFactsError] = useState(false);

  const syncSearchForm = (cfg: SearchProfileConfig) => {
    setSpQuery(cfg.query ?? "");
    setSpLists({
      roles: (cfg.roles ?? []).join(", "),
      levels: (cfg.levels ?? []).join(", "),
      exclude_levels: (cfg.exclude_levels ?? []).join(", "),
      dealbreakers: (cfg.dealbreakers ?? []).join(", "),
    });
    setSpTiers(cfg.tiers ?? []);
  };

  const loadProfile = useCallback(async () => {
    setLoading(true);
    setFactsError(false);
    const [prof, facts] = await Promise.all([
      apiFetch("/profile", {}, onAuthLost)
        .then((r) => r.json() as Promise<ProfileResponse>)
        .catch(() => null),
      apiFetch("/facts", {}, onAuthLost)
        .then((r) => r.json() as Promise<FactsResponse>)
        .catch(() => {
          setFactsError(true);
          return null;
        }),
    ]);

    const loadedFacts = facts?.facts ?? null;
    setCvFacts(loadedFacts);
    setCvKeywords(loadedFacts ? (facts?.keywords ?? []) : null);
    setFactsVersion((v) => v + 1);
    setEditingData(!hasSavedFacts(loadedFacts));

    setProfileData(prof);
    if (prof?.config) {
      syncSearchForm(prof.config);
      setEditingSearch(!prof.stored);
    }
    setLoading(false);
  }, [onAuthLost]);

  useEffect(() => {
    void loadProfile();
  }, [loadProfile]);

  const handleSaveManualFacts = async (facts: Record<string, unknown>) => {
    setCvSaving(true);
    setCvStatus("Saving your details…");
    try {
      const res = await apiFetch(
        "/facts",
        {
          method: "PUT",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ facts }),
        },
        onAuthLost
      );
      const j = (await res.json()) as FactsResponse;
      const saved = j.facts ?? facts;
      setCvFacts(saved);
      setCvKeywords(j.keywords ?? []);
      setFactsVersion((v) => v + 1);
      setEditingData(false);
      setCvStatus("Saved ✓");
      showToast("Profile data saved");
    } catch {
      setCvStatus("Could not save profile data — please retry.");
      showToast("Could not save profile data.");
    } finally {
      setCvSaving(false);
    }
  };

  const handleSaveCvText = async (e: React.FormEvent) => {
    e.preventDefault();
    const text = cvText.trim();
    if (text.length < 40) {
      setCvStatus("Paste at least a few lines of text (or load a file) first.");
      return;
    }
    setCvSaving(true);
    setCvStatus("Extracting your details with AI…");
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
      const j = (await res.json()) as FactsResponse;
      setCvFacts(j.facts ?? null);
      setCvKeywords(j.facts ? (j.keywords ?? []) : null);
      setFactsVersion((v) => v + 1);
      setCvText("");
      setCvStatus("Imported ✓ Review fields below or save.");
      showToast("Data imported — ready to review");
      setDataMode("manual");
      setEditingData(true);
    } catch (err) {
      let msg = "Could not parse the text — retry or fill in Manual entry.";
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

  const handleCvFile = async (file: File | undefined, sourceLabel = "CV") => {
    if (!file) return;
    if (file.name.toLowerCase().endsWith(".pdf") || file.type === "application/pdf") {
      if (file.size > 4_000_000) {
        setCvStatus("PDF too large (max 4 MB) — paste the text instead.");
        return;
      }
      setCvSaving(true);
      setCvStatus(`Extracting text from your ${sourceLabel} PDF…`);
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
        const j = (await res.json()) as FactsResponse;
        setCvFacts(j.facts ?? null);
        setCvKeywords(j.facts ? (j.keywords ?? []) : null);
        setFactsVersion((v) => v + 1);
        setCvStatus(`Imported ${sourceLabel} ✓ Review fields below or save.`);
        showToast(`${sourceLabel} imported — ready to review`);
        setDataMode("manual");
        setEditingData(true);
      } catch (err) {
        let msg = "Could not read the PDF — paste the plain text or use Manual entry.";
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
      setCvStatus(`Loaded ${file.name} — review and press Import & Save.`);
    };
    reader.onerror = () => setCvStatus("Could not read that file.");
    reader.readAsText(file);
  };

  const handleDownloadStoredPdf = async () => {
    setCvSaving(true);
    setCvStatus("Downloading stored PDF…");
    try {
      await fetchDraftBlob(
        "/facts.pdf",
        { method: "GET", downloadFilename: "CV.pdf" },
        onAuthLost
      );
      setCvStatus("Downloaded CV.pdf");
    } catch (err) {
      let msg = "Could not export the PDF — try again.";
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

    const body: SearchProfileConfig = {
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
      setProfileData({ stored: true, config: body });
      setEditingSearch(false);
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

  const modes: { id: DataMode; label: string }[] = [
    { id: "manual", label: "Manual entry" },
    { id: "upload", label: "Import CV / text" },
    { id: "linkedin", label: "LinkedIn PDF" },
  ];

  const hasData = hasSavedFacts(cvFacts);
  const showDataEditor = !hasData || editingData;
  const showSearchEditor = !profileData?.stored || editingSearch;

  return (
    <section className="view-in max-w-4xl w-full mx-auto px-4 sm:px-7 py-7 space-y-6">
      <h1 className="text-2xl sm:text-3xl font-semibold tracking-[-0.035em]">
        <span className="text-ink-faint">Profile</span>{" "}
        <span className="text-ink">your data &amp; search criteria.</span>
      </h1>

      {/* Your Data & Background (read-only once set up, with Edit button) */}
      <div className="lj-card p-5 sm:p-6 space-y-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex-1 min-w-[220px]">
            <h2 className="text-base font-semibold tracking-[-0.015em] text-ink">
              Your Data &amp; Background
            </h2>
            <p className="text-xs text-ink-muted mt-1 leading-relaxed">
              {showDataEditor
                ? "Enter your details directly or import from a CV / LinkedIn PDF to pre-fill your private profile facts."
                : "Your saved private details (education, experience, projects, and skills)."}
            </p>
          </div>
          {!loading && hasData && (
            <div className="flex items-center gap-2 shrink-0">
              {!editingData && (
                <>
                  <button
                    type="button"
                    onClick={() => void handleDownloadStoredPdf()}
                    disabled={cvSaving}
                    className="press px-3.5 py-1.5 rounded-full bg-well hover:bg-well-hover text-xs font-semibold text-ink disabled:opacity-40"
                  >
                    Download PDF
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setCvStatus("");
                      setDataMode("manual");
                      setEditingData(true);
                    }}
                    className="cobalt-btn px-4 py-1.5 rounded-full text-xs font-semibold"
                  >
                    Edit
                  </button>
                </>
              )}
              {editingData && (
                <button
                  type="button"
                  disabled={cvSaving}
                  onClick={() => {
                    setCvStatus("");
                    setEditingData(false);
                  }}
                  className="press px-3.5 py-1.5 rounded-full bg-well hover:bg-well-hover text-xs font-semibold text-ink-3 hover:text-ink disabled:opacity-40"
                >
                  Done
                </button>
              )}
            </div>
          )}
        </div>

        {loading && !cvFacts && !factsError ? (
          <div className="rounded-2xl bg-well px-4 py-3 text-xs text-ink-muted">
            Loading saved data…
          </div>
        ) : factsError ? (
          <div className="rounded-2xl bg-danger-soft px-4 py-3 text-xs text-danger-strong">
            Could not load your saved profile data — try refreshing or signing in again.
          </div>
        ) : !showDataEditor && cvFacts ? (
          <>
            {cvStatus && <div className="text-xs text-ink-muted">{cvStatus}</div>}
            <ProfileDataSummary facts={cvFacts} />
          </>
        ) : (
          <>
            {!hasData ? (
              <div className="rounded-2xl bg-well px-4 py-3 text-xs font-medium text-ink-3">
                No profile data on file yet — fill in your details below, or import a CV / LinkedIn PDF.
              </div>
            ) : (
              cvKeywords !== null && (
                <div className="rounded-2xl bg-well px-4 py-2.5 text-xs font-semibold text-ink">
                  Editing saved profile &middot; {cvKeywords.length} skill keyword
                  {cvKeywords.length === 1 ? "" : "s"}
                </div>
              )
            )}

            {/* Mode tabs */}
            <div className="flex flex-wrap items-center gap-1.5 border-b border-line/[0.08] pb-3">
              {modes.map((m) => {
                const active = dataMode === m.id;
                return (
                  <button
                    key={m.id}
                    type="button"
                    onClick={() => setDataMode(m.id)}
                    className={[
                      "press px-3.5 py-1.5 rounded-full text-xs font-semibold",
                      active
                        ? "bg-primary text-primary-ink"
                        : "bg-well hover:bg-well-hover text-ink-3 hover:text-ink",
                    ].join(" ")}
                  >
                    {m.label}
                  </button>
                );
              })}
              {cvStatus && <span className="text-xs text-ink-muted ml-auto">{cvStatus}</span>}
            </div>

            {dataMode === "manual" && (
              <ProfileDataForm
                key={factsVersion}
                initialFacts={cvFacts}
                saving={cvSaving}
                onSave={handleSaveManualFacts}
                onCancel={
                  hasData
                    ? () => {
                        setCvStatus("");
                        setEditingData(false);
                      }
                    : undefined
                }
              />
            )}

            {dataMode === "upload" && (
              <form onSubmit={handleSaveCvText} className="space-y-3">
                <p className="text-xs text-ink-muted leading-relaxed">
                  Upload a PDF or text file (.pdf, .txt, .md, .tex, .json, .html), or paste plain
                  text. Extracted fields will open in{" "}
                  <strong className="text-ink">Manual entry</strong> so you can verify or edit them.
                </p>
                <div className="flex flex-wrap items-center gap-2.5">
                  <label className="press px-4 py-2 rounded-xl bg-well hover:bg-well-hover text-xs font-semibold text-ink cursor-pointer">
                    Choose file
                    <input
                      type="file"
                      accept=".pdf,.txt,.md,.markdown,.tex,.json,.html,.htm,application/pdf,text/plain"
                      className="hidden"
                      onChange={(e) => {
                        const file = e.target.files?.[0];
                        e.target.value = "";
                        void handleCvFile(file, "CV");
                      }}
                    />
                  </label>
                </div>
                <textarea
                  rows={6}
                  value={cvText}
                  onChange={(e) => setCvText(e.target.value)}
                  placeholder="Or paste your CV text here…"
                  className="w-full bg-well focus:bg-surface border border-transparent focus:border-primary rounded-2xl p-3 text-sm text-ink placeholder:text-ink-faint leading-relaxed outline-none"
                />
                <button
                  type="submit"
                  disabled={cvSaving}
                  className="cobalt-btn px-5 py-2.5 rounded-full text-xs font-semibold"
                >
                  {cvSaving ? "Importing…" : "Import & Save"}
                </button>
              </form>
            )}

            {dataMode === "linkedin" && (
              <div className="space-y-4 rounded-2xl bg-surface-subtle/70 border border-line/[0.08] p-4 sm:p-5">
                <div>
                  <h3 className="text-sm font-semibold text-ink">Import from LinkedIn (PDF)</h3>
                  <p className="text-xs text-ink-muted mt-1 leading-relaxed">
                    LinkedIn blocks automated profile scraping, so the most reliable way to pull
                    your data in is LinkedIn&rsquo;s built-in PDF export:
                  </p>
                </div>
                <ol className="list-decimal list-inside space-y-1.5 text-xs text-ink-2">
                  <li>Open your profile on LinkedIn.</li>
                  <li>
                    Click <strong className="text-ink">Resources</strong> (or{" "}
                    <strong className="text-ink">More</strong>) &rarr;{" "}
                    <strong className="text-ink">Save to PDF</strong>.
                  </li>
                  <li>Select the downloaded PDF below — it will populate Manual entry for review.</li>
                </ol>
                <div className="flex flex-wrap items-center gap-3">
                  <label className="cobalt-btn px-4 py-2.5 rounded-full text-xs font-semibold cursor-pointer">
                    {cvSaving ? "Importing…" : "Select LinkedIn PDF"}
                    <input
                      type="file"
                      accept=".pdf,application/pdf"
                      disabled={cvSaving}
                      className="hidden"
                      onChange={(e) => {
                        const file = e.target.files?.[0];
                        e.target.value = "";
                        void handleCvFile(file, "LinkedIn profile");
                      }}
                    />
                  </label>
                </div>
              </div>
            )}
          </>
        )}
      </div>

      {/* Search Profile Card (read-only once stored, with Edit button) */}
      <div className="lj-card p-5 sm:p-6 space-y-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex-1 min-w-[220px]">
            <h2 className="text-base font-semibold tracking-[-0.015em] text-ink">
              Search Profile
            </h2>
            <p className="text-xs text-ink-muted mt-1 leading-relaxed">
              Used by AI scoring for new SWE jobs and the nightly catch-up.
              {profileData && !profileData.stored && " Showing built-in defaults (not saved yet)."}
            </p>
          </div>
          {!loading && profileData?.stored && !editingSearch && (
            <button
              type="button"
              onClick={() => {
                syncSearchForm(profileData.config);
                setSpStatus("");
                setEditingSearch(true);
              }}
              className="cobalt-btn px-4 py-1.5 rounded-full text-xs font-semibold shrink-0"
            >
              Edit
            </button>
          )}
        </div>

        {loading && !profileData ? (
          <SettingsProfileSkeleton />
        ) : !profileData?.config ? (
          <div className="text-xs text-ink-muted">
            Could not load the search profile — try signing in again.
          </div>
        ) : !showSearchEditor ? (
          <div className="space-y-4">
            {spStatus && <div className="text-xs text-ink-muted">{spStatus}</div>}
            <div className="rounded-2xl bg-surface-subtle/70 border border-line/[0.08] px-4 py-3">
              <div className="text-xs-tight font-medium text-ink-muted mb-1">Search query</div>
              <p className="text-xs sm:text-sm text-ink leading-relaxed">
                {profileData.config.query}
              </p>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
              {PROFILE_FIELDS.map(({ key, label }) => {
                const items = profileData.config[key] ?? [];
                return (
                  <div key={key} className="space-y-1.5">
                    <div className="text-xs-tight font-medium text-ink-muted">{label}</div>
                    {items.length > 0 ? (
                      <div className="flex flex-wrap gap-1.5">
                        {items.map((item) => (
                          <span
                            key={item}
                            className="mono text-2xs px-2.5 py-0.5 rounded-full bg-well text-ink-2"
                          >
                            {item}
                          </span>
                        ))}
                      </div>
                    ) : (
                      <span className="text-xs text-ink-faint">None</span>
                    )}
                  </div>
                );
              })}
            </div>
            <div className="space-y-1.5">
              <div className="text-xs-tight font-medium text-ink-muted">Tiers to score</div>
              <div className="flex flex-wrap gap-2">
                {(profileData.config.tiers ?? []).map((tier) => (
                  <span
                    key={tier}
                    className="px-3 py-1 rounded-full bg-well text-xs font-semibold text-ink"
                  >
                    Tier {tier}
                  </span>
                ))}
              </div>
            </div>
          </div>
        ) : (
          <form onSubmit={handleSaveProfile} className="space-y-4">
            <div>
              <label className="text-xs font-medium text-ink-muted block mb-1">
                Search query
              </label>
              <textarea
                rows={3}
                maxLength={500}
                value={spQuery}
                onChange={(e) => setSpQuery(e.target.value)}
                className="w-full bg-well focus:bg-surface border border-transparent focus:border-primary rounded-2xl p-3 text-sm text-ink outline-none"
              />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
              {PROFILE_FIELDS.map(({ key, label }) => (
                <div key={key}>
                  <label className="text-xs font-medium text-ink-muted block mb-1">
                    {label} (comma-separated)
                  </label>
                  <input
                    type="text"
                    value={spLists[key] ?? ""}
                    onChange={(e) =>
                      setSpLists((prev) => ({ ...prev, [key]: e.target.value }))
                    }
                    className="w-full bg-well focus:bg-surface border border-transparent focus:border-primary rounded-xl px-3.5 py-2 text-sm text-ink outline-none"
                  />
                </div>
              ))}
            </div>

            <div>
              <span className="text-xs font-medium text-ink-muted block mb-2">
                Tiers to score
              </span>
              <div className="flex items-center gap-3">
                {["A", "B", "C"].map((tier) => (
                  <label
                    key={tier}
                    className="inline-flex items-center gap-2 px-3.5 py-1.5 rounded-full bg-well text-xs font-semibold text-ink cursor-pointer"
                  >
                    <input
                      type="checkbox"
                      checked={spTiers.includes(tier)}
                      onChange={() => toggleTier(tier)}
                      className="accent-primary"
                    />
                    Tier {tier}
                  </label>
                ))}
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-3 pt-1">
              <button
                type="submit"
                disabled={spSaving}
                className="cobalt-btn px-5 py-2.5 rounded-full text-xs font-semibold"
              >
                {spSaving ? "Saving…" : "Save search profile"}
              </button>
              {profileData.stored && (
                <button
                  type="button"
                  disabled={spSaving}
                  onClick={() => {
                    syncSearchForm(profileData.config);
                    setSpStatus("");
                    setEditingSearch(false);
                  }}
                  className="press px-4 py-2.5 rounded-full bg-well hover:bg-well-hover text-xs font-semibold text-ink-3 hover:text-ink disabled:opacity-40"
                >
                  Cancel
                </button>
              )}
              {spStatus && <span className="text-xs text-ink-muted">{spStatus}</span>}
            </div>
          </form>
        )}
      </div>
    </section>
  );
};
