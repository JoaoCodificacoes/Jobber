import React from "react";
import type { SettingsTab } from "../types";
import type { ColorScheme, DisplayPreferences } from "../lib/preferences";
import { DisplaySettingsPanel } from "./DisplaySettingsPanel";
import { AiProvidersPanel } from "./AiProvidersPanel";

interface AppSettingsModalProps {
  activeTab: SettingsTab;
  onSelectTab: (tab: SettingsTab) => void;
  onClose: () => void;
  displayPrefs: DisplayPreferences;
  systemScheme: ColorScheme;
  onUpdateDisplay: (patch: Partial<DisplayPreferences>) => void;
}

const TABS: { id: SettingsTab; label: string }[] = [
  { id: "display", label: "Display" },
  { id: "ai", label: "AI Providers" },
];

export const AppSettingsModal: React.FC<AppSettingsModalProps> = ({
  activeTab,
  onSelectTab,
  onClose,
  displayPrefs,
  systemScheme,
  onUpdateDisplay,
}) => {
  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-6 bg-scrim/40 backdrop-blur-[4px]"
      role="dialog"
      aria-modal="true"
      aria-label="Settings"
      onClick={onClose}
    >
      <div
        className="view-in lj-card !rounded-3xl w-full max-w-3xl max-h-[88vh] flex flex-col overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-center justify-between gap-3 px-5 sm:px-6 py-4 border-b border-line/[0.08] shrink-0">
          <div>
            <h2 className="text-base font-semibold tracking-[-0.02em] text-ink">Settings</h2>
            <p className="text-xs text-ink-muted">Appearance, readability, and AI API keys.</p>
          </div>
          <button
            type="button"
            aria-label="Close settings"
            onClick={onClose}
            className="press ui-sq-8 rounded-full bg-well hover:bg-well-hover flex items-center justify-center text-base text-ink-3 shrink-0"
          >
            &times;
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 min-h-0 flex flex-col sm:flex-row">
          <nav
            aria-label="Settings sections"
            className="shrink-0 sm:w-48 px-4 py-3 sm:p-4 border-b sm:border-b-0 sm:border-r border-line/[0.08] bg-surface-subtle/60 flex sm:flex-col gap-1.5 overflow-x-auto"
          >
            {TABS.map((t) => {
              const active = activeTab === t.id;
              return (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => onSelectTab(t.id)}
                  className={[
                    "press flex items-center gap-2.5 px-3 py-2 rounded-xl text-xs font-semibold whitespace-nowrap text-left",
                    active
                      ? "bg-primary text-primary-ink"
                      : "text-ink-3 hover:text-ink hover:bg-well",
                  ].join(" ")}
                >
                  {t.id === "display" ? (
                    <svg
                      aria-hidden="true"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth={1.8}
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      className="ui-icon-sm shrink-0"
                    >
                      <circle cx="12" cy="12" r="4" />
                      <path d="M12 2v2m0 16v2M4.93 4.93l1.41 1.41m11.32 11.32 1.41 1.41M2 12h2m16 0h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41" />
                    </svg>
                  ) : (
                    <svg
                      aria-hidden="true"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth={1.8}
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      className="ui-icon-sm shrink-0"
                    >
                      <path d="m21 2-2 2m-7.61 7.61a5.5 5.5 0 1 1-7.778 7.778 5.5 5.5 0 0 1 7.777-7.777Zm0 0L15.5 7.5m0 0 3 3L22 7l-3-3m-3.5 3.5L19 4" />
                    </svg>
                  )}
                  <span>{t.label}</span>
                </button>
              );
            })}
          </nav>

          <div className="flex-1 min-h-0 overflow-y-auto p-5 sm:p-6">
            {activeTab === "display" ? (
              <DisplaySettingsPanel
                prefs={displayPrefs}
                systemScheme={systemScheme}
                onUpdate={onUpdateDisplay}
              />
            ) : (
              <AiProvidersPanel />
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
