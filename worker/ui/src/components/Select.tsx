import React, { useEffect, useRef, useState } from "react";

interface SelectOption {
  value: string;
  label: string;
}

interface SelectProps {
  value: string;
  onChange: (value: string) => void;
  options: SelectOption[];
  ariaLabel?: string;
  className?: string;
}

export const Select: React.FC<SelectProps> = ({
  value,
  onChange,
  options,
  ariaLabel,
  className = "",
}) => {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  const selected = options.find((o) => o.value === value);

  return (
    <div ref={rootRef} className="relative">
      <button
        type="button"
        aria-label={ariaLabel}
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
        style={open ? { boxShadow: "0 0 0 1.5px #0B0B0C" } : undefined}
        className={[
          "w-full flex items-center justify-between gap-2 text-left cursor-pointer outline-none",
          className,
        ].join(" ")}
      >
        <span className="truncate">{selected ? selected.label : ""}</span>
        <svg
          width="11"
          height="7"
          viewBox="0 0 12 8"
          fill="none"
          stroke="#5C5C66"
          strokeWidth="1.8"
          strokeLinecap="round"
          strokeLinejoin="round"
          className={`shrink-0 transition-transform duration-200 ${
            open ? "rotate-180" : ""
          }`}
        >
          <path d="m1 1.5 5 5 5-5" />
        </svg>
      </button>
      {open && (
        <ul
          role="listbox"
          aria-label={ariaLabel}
          className="absolute z-30 left-0 right-0 mt-1.5 p-1.5 bg-white rounded-xl max-h-60 overflow-y-auto shadow-[inset_0_1px_0_rgba(255,255,255,0.92),0_0_0_1px_rgba(17,17,26,0.08),0_8px_20px_-6px_rgba(17,17,26,0.18),0_16px_32px_-16px_rgba(30,40,70,0.22)]"
        >
          {options.map((o) => {
            const isSelected = o.value === value;
            return (
              <li key={o.value}>
                <button
                  type="button"
                  role="option"
                  aria-selected={isSelected}
                  onClick={() => {
                    onChange(o.value);
                    setOpen(false);
                  }}
                  className={[
                    "w-full text-left px-2.5 py-2 rounded-lg text-sm transition-colors",
                    isSelected
                      ? "bg-[#0B0B0C] text-white font-medium"
                      : "text-[#0B0B0C] hover:bg-[#F2F2F4]",
                  ].join(" ")}
                >
                  {o.label}
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
};
