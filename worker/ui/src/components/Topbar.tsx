import React from "react";
import type { AppView } from "../types";
import { useJobberStore } from "../hooks/useJobberStore";
import { SkeletonPill } from "./Skeleton";
import { AccountMenu } from "./AccountMenu";

interface TopbarProps {
  userName: string | null;
  userEmail: string | null;
  userAvatarUrl: string | null;
  onSignOut: () => void;
}

export const Topbar: React.FC<TopbarProps> = ({
  userName,
  userEmail,
  userAvatarUrl,
  onSignOut,
}) => {
  const { state, discoverRoles, pipelineRoles, setView, openSettings } = useJobberStore();

  const initialLoading =
    state.loading &&
    state.jobs.length === 0 &&
    state.applications.length === 0 &&
    state.drafts.length === 0;

  const navItems: { id: AppView; label: string; count?: number; pulse?: boolean }[] = [
    { id: "jobs", label: "Discover", count: discoverRoles.length },
    {
      id: "pipeline",
      label: "Pipeline",
      count: pipelineRoles.length,
      pulse: state.pipelinePulse,
    },
    { id: "chat", label: "Chat" },
    { id: "drafts", label: "Drafts", count: state.drafts.length },
    { id: "profile", label: "Profile" },
  ];

  return (
    <header className="topbar sticky top-0 z-20 px-4 sm:px-7 py-3">
      <div className="max-w-[1440px] mx-auto grid grid-cols-2 sm:grid-cols-[auto_1fr_auto] items-center gap-x-4 gap-y-2.5">
        {/* Left: Brand */}
        <button
          type="button"
          onClick={() => setView("jobs")}
          className="flex items-center gap-2.5 shrink-0 text-left"
        >
          <div className="squircle ui-sq-7 flex items-center justify-center font-bold text-xs tracking-tight shrink-0">
            J
          </div>
          <span className="font-semibold text-md tracking-[-0.02em] text-ink">
            Jobber
          </span>
        </button>

        {/* Center: Primary App Views (5 tabs) */}
        <nav
          aria-label="Primary navigation"
          className="col-span-2 sm:col-span-1 order-3 sm:order-2 flex items-center justify-center gap-1 overflow-x-auto whitespace-nowrap"
        >
          {navItems.map((item) => {
            const active = state.view === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setView(item.id)}
                className={[
                  "press px-3.5 py-1.5 rounded-full text-xs sm:text-sm font-medium shrink-0",
                  active
                    ? "bg-primary text-primary-ink"
                    : "text-ink-3 hover:text-ink",
                  item.pulse ? "pipe-pulse" : "",
                ].join(" ")}
              >
                {item.label}
                {initialLoading && item.count !== undefined ? (
                  <span className="ml-1 inline-flex align-middle">
                    <SkeletonPill />
                  </span>
                ) : item.count !== undefined ? (
                  <span
                    className={[
                      "mono text-xs ml-1",
                      active ? "opacity-75" : "opacity-60",
                    ].join(" ")}
                  >
                    {item.count}
                  </span>
                ) : null}
              </button>
            );
          })}
        </nav>

        {/* Right: Account dropdown */}
        <div className="order-2 sm:order-3 flex items-center justify-end shrink-0">
          <AccountMenu
            userName={userName}
            userEmail={userEmail}
            userAvatarUrl={userAvatarUrl}
            onOpenSettings={() => openSettings("display")}
            onSignOut={onSignOut}
          />
        </div>
      </div>
    </header>
  );
};
