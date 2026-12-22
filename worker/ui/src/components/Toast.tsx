import React from "react";
import { useJobberStore } from "../hooks/useJobberStore";

export const Toast: React.FC = () => {
  const { state, dismissToast } = useJobberStore();
  if (!state.toast) return null;

  return (
    <div
      role="status"
      aria-live="polite"
      className="fixed bottom-5 left-1/2 -translate-x-1/2 z-50 toast-pill px-4 py-2.5 rounded-full text-xs sm:text-sm flex items-center gap-3.5 max-w-[92vw]"
    >
      <span className="truncate">{state.toast.message}</span>
      {state.toast.undo && (
        <button
          type="button"
          onClick={() => {
            state.toast?.undo?.();
            dismissToast();
          }}
          className="font-semibold text-accent-toast hover:underline shrink-0"
        >
          Undo
        </button>
      )}
    </div>
  );
};
