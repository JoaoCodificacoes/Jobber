const rgb = (name) => `rgb(var(--${name}) / <alpha-value>)`;
const scaled = (rem) => `calc(${rem} * var(--text-scale, 1))`;

/** @type {import('tailwindcss').Config} */
export default {
  content: ["./index.html", "./src/**/*.{ts,tsx}"],
  theme: {
    // Only font sizes scale with --text-scale; spacing/padding/widths stay fixed.
    fontSize: {
      "2xs": [scaled("0.625rem"), { lineHeight: "1.35" }],
      "xs-tight": [scaled("0.6875rem"), { lineHeight: "1.35" }],
      xs: [scaled("0.75rem"), { lineHeight: "1.35" }],
      sm: [scaled("0.875rem"), { lineHeight: "1.45" }],
      md: [scaled("0.9375rem"), { lineHeight: "1.4" }],
      base: [scaled("1rem"), { lineHeight: "1.5" }],
      lg: [scaled("1.125rem"), { lineHeight: "1.45" }],
      xl: [scaled("1.25rem"), { lineHeight: "1.35" }],
      "2xl": [scaled("1.5rem"), { lineHeight: "1.25" }],
      "3xl": [scaled("1.875rem"), { lineHeight: "1.2" }],
    },
    extend: {
      colors: {
        canvas: rgb("canvas"),
        surface: rgb("surface"),
        "surface-subtle": rgb("surface-subtle"),
        well: rgb("well"),
        "well-hover": rgb("well-hover"),
        "well-active": rgb("well-active"),
        ink: rgb("ink"),
        "ink-2": rgb("ink-2"),
        "ink-3": rgb("ink-3"),
        "ink-muted": rgb("ink-muted"),
        "ink-faint": rgb("ink-faint"),
        primary: rgb("primary"),
        "primary-ink": rgb("primary-ink"),
        accent: rgb("accent"),
        "accent-strong": rgb("accent-strong"),
        "accent-soft": rgb("accent-soft"),
        "accent-toast": rgb("accent-toast"),
        danger: rgb("danger"),
        "danger-strong": rgb("danger-strong"),
        "danger-soft": rgb("danger-soft"),
        "danger-soft-hover": rgb("danger-soft-hover"),
        success: rgb("success"),
        "success-soft": rgb("success-soft"),
        "success-ink": rgb("success-ink"),
        line: rgb("line"),
        "line-strong": rgb("line-strong"),
        scrim: rgb("scrim"),
      },
    },
  },
  plugins: [],
};
