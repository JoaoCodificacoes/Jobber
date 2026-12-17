import { useCallback, useEffect, useState } from "react";

export type ColorScheme = "light" | "dark";

export interface ThemeDefinition {
  id: string;
  label: string;
  scheme: ColorScheme;
  /** Preview swatches: [canvas, well, primary] */
  swatches: [string, string, string];
}

/**
 * Built-in theme registry. To add a new theme later, append an entry here
 * and define a matching `[data-theme="<id>"]` block in `src/themes.css`.
 */
export const THEMES: ThemeDefinition[] = [
  { id: "light", label: "Light", scheme: "light", swatches: ["#FFFFFF", "#F4F4F6", "#0B0B0C"] },
  { id: "dark", label: "Dark", scheme: "dark", swatches: ["#0B0B0E", "#1E1E25", "#F4F4F6"] },
];

export type ThemePreference = "system" | string;

export interface DisplayPreferences {
  theme: ThemePreference;
  /** Scale multiplier applied strictly to font sizes & icons (0.85–1.25). */
  scale: number;
  reducedMotion: boolean;
}

export const DISPLAY_STORAGE_KEY = "jobber_display_v1";
export const SCALE_MIN = 0.85;
export const SCALE_MAX = 1.25;
export const SCALE_BUTTON_STEP = 0.1;
export const SCALE_SLIDER_STEP = 0.01;

export const DEFAULT_DISPLAY_PREFS: DisplayPreferences = {
  theme: "system",
  scale: 1,
  reducedMotion: false,
};

const VALID_THEME_IDS = new Set(THEMES.map((t) => t.id));

export function clampScale(value: number): number {
  if (!Number.isFinite(value)) return 1;
  const clamped = Math.min(SCALE_MAX, Math.max(SCALE_MIN, value));
  return Math.round(clamped * 100) / 100;
}

export function getSystemScheme(): ColorScheme {
  if (typeof window === "undefined" || !window.matchMedia) return "light";
  return window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
}

export function resolveTheme(pref: ThemePreference): ThemeDefinition {
  const id = pref === "system" || !VALID_THEME_IDS.has(pref) ? getSystemScheme() : pref;
  return THEMES.find((t) => t.id === id) ?? THEMES[0];
}

export function loadDisplayPreferences(): DisplayPreferences {
  try {
    const raw = localStorage.getItem(DISPLAY_STORAGE_KEY);
    if (!raw) return DEFAULT_DISPLAY_PREFS;
    const parsed = JSON.parse(raw) as Partial<DisplayPreferences>;
    const theme =
      typeof parsed.theme === "string" && (parsed.theme === "system" || VALID_THEME_IDS.has(parsed.theme))
        ? parsed.theme
        : "system";
    const scale = typeof parsed.scale === "number" ? clampScale(parsed.scale) : 1;
    const reducedMotion = Boolean(parsed.reducedMotion);
    return { theme, scale, reducedMotion };
  } catch {
    return DEFAULT_DISPLAY_PREFS;
  }
}

export function saveDisplayPreferences(prefs: DisplayPreferences): void {
  try {
    const resolved = resolveTheme(prefs.theme);
    // Persist resolved scheme alongside preference so index.html can avoid FOUC
    // for future custom themes (e.g. sepia/midnight) before React hydrates.
    localStorage.setItem(
      DISPLAY_STORAGE_KEY,
      JSON.stringify({ ...prefs, scheme: resolved.scheme })
    );
  } catch {
    // ignore storage quota errors
  }
}

export function applyDisplayPreferences(prefs: DisplayPreferences): ThemeDefinition {
  const resolved = resolveTheme(prefs.theme);
  const root = document.documentElement;
  root.dataset.theme = resolved.id;
  root.style.colorScheme = resolved.scheme;
  root.style.setProperty("--text-scale", String(prefs.scale));
  root.style.setProperty("--icon-scale", String(prefs.scale));
  if (prefs.reducedMotion) {
    root.dataset.reducedMotion = "true";
  } else {
    delete root.dataset.reducedMotion;
  }
  return resolved;
}

export function useDisplayPreferences() {
  const [prefs, setPrefsState] = useState<DisplayPreferences>(() => {
    const loaded = loadDisplayPreferences();
    if (typeof document !== "undefined") applyDisplayPreferences(loaded);
    return loaded;
  });
  const [systemScheme, setSystemScheme] = useState<ColorScheme>(() => getSystemScheme());

  const updatePrefs = useCallback((patch: Partial<DisplayPreferences>) => {
    setPrefsState((prev) => {
      const next: DisplayPreferences = {
        theme: patch.theme ?? prev.theme,
        scale: patch.scale !== undefined ? clampScale(patch.scale) : prev.scale,
        reducedMotion: patch.reducedMotion ?? prev.reducedMotion,
      };
      applyDisplayPreferences(next);
      saveDisplayPreferences(next);
      return next;
    });
  }, []);

  useEffect(() => {
    applyDisplayPreferences(prefs);
  }, [prefs, systemScheme]);

  useEffect(() => {
    if (!window.matchMedia) return;
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    const onChange = () => setSystemScheme(mq.matches ? "dark" : "light");
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);

  return { prefs, updatePrefs, systemScheme, resolvedTheme: resolveTheme(prefs.theme) };
}
