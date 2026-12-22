import React, { useEffect, useRef, useState } from "react";

interface AccountMenuProps {
  userName: string | null;
  userEmail: string | null;
  userAvatarUrl: string | null;
  onOpenSettings: () => void;
  onSignOut: () => void;
}

export const AccountMenu: React.FC<AccountMenuProps> = ({
  userName,
  userEmail,
  userAvatarUrl,
  onOpenSettings,
  onSignOut,
}) => {
  const [open, setOpen] = useState(false);
  const [imgFailed, setImgFailed] = useState(false);
  const wrapRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    setImgFailed(false);
  }, [userAvatarUrl]);

  useEffect(() => {
    if (!open) return;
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
  }, [open]);

  const displayName = userName?.trim() || "Account";
  const showAvatar = Boolean(userAvatarUrl && !imgFailed);
  const showEmail = Boolean(userEmail && userEmail.toLowerCase() !== displayName.toLowerCase());

  return (
    <div ref={wrapRef} className="relative">
      <button
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className={[
          "press flex items-center gap-2 rounded-full text-xs font-medium text-ink transition-colors max-w-[14rem]",
          showAvatar ? "pl-1.5 pr-2.5 py-1" : "px-3 py-1.5",
          open ? "bg-well-hover" : "bg-well hover:bg-well-hover",
        ].join(" ")}
      >
        {showAvatar && (
          <img
            src={userAvatarUrl!}
            alt=""
            referrerPolicy="no-referrer"
            onError={() => setImgFailed(true)}
            className="ui-sq-6 rounded-full object-cover shrink-0"
          />
        )}
        <span className="truncate">{displayName}</span>
        <svg
          aria-hidden="true"
          viewBox="0 0 12 8"
          fill="none"
          stroke="currentColor"
          strokeWidth={1.8}
          strokeLinecap="round"
          strokeLinejoin="round"
          className={[
            "ui-icon-xs text-ink-3 shrink-0 transition-transform duration-150",
            open ? "rotate-180" : "",
          ].join(" ")}
        >
          <path d="M1.5 1.75 6 6.25l4.5-4.5" />
        </svg>
      </button>

      {open && (
        <div
          role="menu"
          aria-label="Account menu"
          className="view-in absolute right-0 mt-2 w-60 max-w-[calc(100vw-2rem)] lj-card !rounded-2xl p-1.5 z-30"
        >
          <div className="px-3 py-2 border-b border-line/[0.08] mb-1">
            <div className="text-xs font-semibold text-ink truncate">{displayName}</div>
            {showEmail && (
              <div className="text-xs-tight text-ink-muted truncate mt-0.5">{userEmail}</div>
            )}
          </div>

          <button
            type="button"
            role="menuitem"
            onClick={() => {
              setOpen(false);
              onOpenSettings();
            }}
            className="press w-full flex items-center gap-2.5 px-3 py-2 rounded-xl text-xs font-medium text-ink hover:bg-well text-left"
          >
            <svg
              aria-hidden="true"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth={1.8}
              strokeLinecap="round"
              strokeLinejoin="round"
              className="ui-icon-sm text-ink-3 shrink-0"
            >
              <circle cx="12" cy="12" r="3" />
              <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9c.26.6.85 1 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1Z" />
            </svg>
            <span>Settings</span>
          </button>

          <button
            type="button"
            role="menuitem"
            onClick={() => {
              setOpen(false);
              onSignOut();
            }}
            className="press w-full flex items-center gap-2.5 px-3 py-2 rounded-xl text-xs font-medium text-danger hover:bg-danger-soft text-left"
          >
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
              <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4" />
              <polyline points="16 17 21 12 16 7" />
              <line x1="21" y1="12" x2="9" y2="12" />
            </svg>
            <span>Sign out</span>
          </button>
        </div>
      )}
    </div>
  );
};
