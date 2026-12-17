import React from "react";
import {
  SCALE_BUTTON_STEP,
  SCALE_MAX,
  SCALE_MIN,
  THEMES,
  type ColorScheme,
  type DisplayPreferences,
} from "../lib/preferences";

interface DisplaySettingsPanelProps {
  prefs: DisplayPreferences;
  systemScheme: ColorScheme;
  onUpdate: (patch: Partial<DisplayPreferences>) => void;
}

export const DisplaySettingsPanel: React.FC<DisplaySettingsPanelProps> = ({
  prefs,
  systemScheme,
  onUpdate,
}) => {
  const pct = Math.round(prefs.scale * 100);
  const minPct = Math.round(SCALE_MIN * 100);
  const maxPct = Math.round(SCALE_MAX * 100);
  const stepPct = Math.round(SCALE_BUTTON_STEP * 100);
  const systemLabel = systemScheme === "dark" ? "Dark" : "Light";

  return (
    <div className="space-y-6">
      {/* Theme selection (driven by THEMES registry for easy future additions) */}
      <div className="space-y-3">
        <div>
          <h3 className="text-sm font-semibold text-ink">Theme</h3>
          <p className="text-xs text-ink-muted mt-0.5">
            Match your device setting or pick a fixed appearance.
          </p>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5" role="radiogroup" aria-label="Theme">
          <button
            type="button"
            role="radio"
            aria-checked={prefs.theme === "system"}
            onClick={() => onUpdate({ theme: "system" })}
            className={[
              "press flex items-center gap-3 rounded-2xl px-3.5 py-3 text-left border transition-colors",
              prefs.theme === "system"
                ? "bg-well border-primary ring-1 ring-primary"
                : "bg-well/70 border-line/[0.08] hover:bg-well",
            ].join(" ")}
          >
            <span
              aria-hidden="true"
              className="ui-sq-7 rounded-full shrink-0 border border-line/20 overflow-hidden grid grid-cols-2"
            >
              <span className="bg-[#FFFFFF]" />
              <span className="bg-[#0B0B0E]" />
            </span>
            <span className="min-w-0">
              <span className="block text-xs font-semibold text-ink truncate">System</span>
              <span className="block text-xs-tight text-ink-muted truncate">{systemLabel}</span>
            </span>
          </button>

          {THEMES.map((t) => {
            const active = prefs.theme === t.id;
            return (
              <button
                key={t.id}
                type="button"
                role="radio"
                aria-checked={active}
                onClick={() => onUpdate({ theme: t.id })}
                className={[
                  "press flex items-center gap-3 rounded-2xl px-3.5 py-3 text-left border transition-colors",
                  active
                    ? "bg-well border-primary ring-1 ring-primary"
                    : "bg-well/70 border-line/[0.08] hover:bg-well",
                ].join(" ")}
              >
                <span
                  aria-hidden="true"
                  className="ui-sq-7 rounded-full shrink-0 border border-line/20 flex items-center justify-center gap-0.5 p-1"
                  style={{ backgroundColor: t.swatches[0] }}
                >
                  <span
                    className="w-1.5 h-3 rounded-full"
                    style={{ backgroundColor: t.swatches[1] }}
                  />
                  <span
                    className="w-1.5 h-3 rounded-full"
                    style={{ backgroundColor: t.swatches[2] }}
                  />
                </span>
                <span className="min-w-0">
                  <span className="block text-xs font-semibold text-ink truncate">{t.label}</span>
                  <span className="block text-xs-tight text-ink-muted capitalize truncate">
                    {t.scheme}
                  </span>
                </span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Text & icon size (scales font sizes & icons only, not layout spacing) */}
      <div className="space-y-3 pt-4 border-t border-line/[0.08]">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h3 className="text-sm font-semibold text-ink">Text &amp; icon size</h3>
            <p className="text-xs text-ink-muted mt-0.5">
              Scales letters and icons without changing layout padding or spacing.
            </p>
          </div>
          {prefs.scale !== 1 && (
            <button
              type="button"
              onClick={() => onUpdate({ scale: 1 })}
              className="press px-2.5 py-1 rounded-full bg-well hover:bg-well-hover text-xs-tight font-semibold text-ink shrink-0"
            >
              Reset
            </button>
          )}
        </div>

        <div className="rounded-2xl bg-well p-3.5">
          <div className="flex items-center gap-3">
            <button
              type="button"
              aria-label={`Decrease text and icon size by ${stepPct}%`}
              disabled={pct <= minPct}
              onClick={() => onUpdate({ scale: Math.max(minPct, pct - stepPct) / 100 })}
              className="press px-3 py-1.5 rounded-full bg-surface text-xs font-bold text-ink disabled:opacity-40 shrink-0"
            >
              A&minus;
            </button>
            <input
              type="range"
              aria-label="Text and icon size"
              min={minPct}
              max={maxPct}
              step={1}
              value={pct}
              onChange={(e) => onUpdate({ scale: Number(e.target.value) / 100 })}
              className="flex-1 accent-primary cursor-pointer"
            />
            <button
              type="button"
              aria-label={`Increase text and icon size by ${stepPct}%`}
              disabled={pct >= maxPct}
              onClick={() => onUpdate({ scale: Math.min(maxPct, pct + stepPct) / 100 })}
              className="press px-3 py-1.5 rounded-full bg-surface text-xs font-bold text-ink disabled:opacity-40 shrink-0"
            >
              A+
            </button>
            <span className="mono text-xs font-semibold text-ink w-11 text-right shrink-0">
              {pct}%
            </span>
          </div>
          <div className="flex items-center justify-between text-2xs text-ink-faint mt-2 px-1">
            <span>{minPct}%</span>
            <span>Buttons step &plusmn;{stepPct}% &middot; drag for any %</span>
            <span>{maxPct}%</span>
          </div>
        </div>

        {/* Live preview */}
        <div className="rounded-2xl border border-line/[0.08] bg-surface-subtle px-4 py-3 flex items-center gap-3">
          <div className="squircle ui-sq-8 shrink-0 flex items-center justify-center text-xs font-semibold">
            J
          </div>
          <div className="min-w-0 flex-1">
            <div className="text-sm font-semibold text-ink truncate">
              Software Engineer &middot; Preview
            </div>
            <div className="text-xs text-ink-muted truncate">
              Text and icons update live across Jobber.
            </div>
          </div>
          <svg
            aria-hidden="true"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth={2}
            className="ui-icon-md text-ink-faint shrink-0"
          >
            <circle cx="11" cy="11" r="7" />
            <path d="m20 20-3.5-3.5" />
          </svg>
        </div>
      </div>

      {/* Motion preference */}
      <div className="pt-4 border-t border-line/[0.08]">
        <label className="flex items-center justify-between gap-4 cursor-pointer">
          <div>
            <span className="block text-sm font-semibold text-ink">Reduce motion</span>
            <span className="block text-xs text-ink-muted mt-0.5">
              Disable entrance and transition animations (also honors OS setting).
            </span>
          </div>
          <input
            type="checkbox"
            checked={prefs.reducedMotion}
            onChange={(e) => onUpdate({ reducedMotion: e.target.checked })}
            className="accent-primary w-4 h-4 shrink-0 cursor-pointer"
          />
        </label>
      </div>
    </div>
  );
};
