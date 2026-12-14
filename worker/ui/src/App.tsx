import React, { useEffect, useState } from "react";
import { useAuth } from "./hooks/useAuth";
import { JobberStoreProvider, useJobberStore } from "./hooks/useJobberStore";
import { LoginCover } from "./components/LoginCover";
import { Topbar } from "./components/Topbar";
import { DiscoverView } from "./components/DiscoverView";
import { PipelineView } from "./components/PipelineView";
import { ChatView } from "./components/ChatView";
import { DraftsView } from "./components/DraftsView";
import { SettingsView } from "./components/SettingsView";
import { DiscoverSheet } from "./components/DiscoverSheet";
import { RoleSheet } from "./components/RoleSheet";
import { AddRoleSheet } from "./components/AddRoleSheet";
import { Toast } from "./components/Toast";
import { CvEditor } from "./components/cv/CvEditor";

const AppShell: React.FC<{
  isAuthenticated: boolean;
  userLabel: string | null;
  onSignOut: () => void;
}> = ({ isAuthenticated, userLabel, onSignOut }) => {
  const { state, allRolesByUid, closeSheet, setView, reloadAll, closeArtifact, showToast, onAuthLost } = useJobberStore();

  const [playReveal] = useState(() => {
    const seen = window.sessionStorage.getItem("jobber-reveal-played") === "1";
    if (!seen) window.sessionStorage.setItem("jobber-reveal-played", "1");
    return !seen;
  });

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        closeSheet();
        return;
      }
      if (e.key === "k" && (e.metaKey || e.ctrlKey)) {
        e.preventDefault();
        setView("chat");
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [closeSheet, setView]);

  const sheetOpen = state.sheet.kind !== "closed";
  const sheetRole =
    state.sheet.kind === "discover" || state.sheet.kind === "role"
      ? allRolesByUid.get(state.sheet.uid) ?? null
      : null;

  if (!isAuthenticated) return null;

  return (
    <div id="app" className={[playReveal ? "in" : "", "min-h-screen flex flex-col"].join(" ").trim()}>
      <Topbar onSignOut={onSignOut} />

      {state.loadError && (
        <div className="max-w-5xl w-full mx-auto px-4 sm:px-7 pt-4">
          <div className="lj-card !rounded-2xl px-4 py-3 flex items-center justify-between gap-3 bg-[#FEF2F2]">
            <span className="text-xs sm:text-sm text-[#B91C1C]">{state.loadError}</span>
            <button
              type="button"
              onClick={() => void reloadAll()}
              className="press px-3 py-1.5 rounded-full bg-white text-xs font-semibold text-[#0B0B0C]"
            >
              Retry
            </button>
          </div>
        </div>
      )}

      <main className="flex-1 flex flex-col">
        {state.view === "jobs" && <DiscoverView />}
        {state.view === "pipeline" && <PipelineView />}
        {state.view === "chat" && <ChatView />}
        {state.view === "drafts" && <DraftsView />}
        {state.view === "settings" && (
          <SettingsView userLabel={userLabel} onSignOut={onSignOut} />
        )}
      </main>

      {/* Floating Beveled Detail Sheet */}
      {sheetOpen && (
        <div
          onClick={closeSheet}
          className="fixed inset-0 z-30 bg-[#0B0B0C]/20 backdrop-blur-[3px]"
        />
      )}
      <aside
        aria-hidden={!sheetOpen}
        className={[
          "sheet fixed top-2.5 right-2.5 bottom-2.5 z-40 w-[calc(100%-1.25rem)] sm:max-w-md lj-card !rounded-3xl flex flex-col overflow-hidden",
          sheetOpen ? "" : "closed",
        ].join(" ")}
      >
        {state.sheet.kind === "discover" && sheetRole && (
          <DiscoverSheet role={sheetRole} />
        )}
        {state.sheet.kind === "role" && sheetRole && <RoleSheet role={sheetRole} />}
        {state.sheet.kind === "addRole" && <AddRoleSheet />}
      </aside>

      {state.artifact && (
        <CvEditor
          key={state.artifact.kind === "draft" ? `draft:${state.artifact.uid}:${state.artifact.regenerate}` : "base"}
          target={state.artifact}
          onClose={closeArtifact}
          onToast={showToast}
          onAuthLost={onAuthLost}
          onOpenSettings={() => {
            closeArtifact();
            setView("settings");
          }}
        />
      )}

      <Toast />
    </div>
  );
};

export const App: React.FC = () => {
  const auth = useAuth();

  return (
    <>
      <div className="canvas-bg" aria-hidden="true" />
      <LoginCover
        coverOut={auth.coverOut}
        coverHidden={auth.coverHidden}
        signingIn={auth.signingIn}
        error={auth.error}
        onSignIn={() => void auth.triggerSignIn()}
      />
      <JobberStoreProvider
        isAuthenticated={auth.isAuthenticated}
        onAuthLost={auth.handleAuthLost}
      >
        <AppShell
          isAuthenticated={auth.isAuthenticated}
          userLabel={auth.userLabel}
          onSignOut={() => void auth.signOut()}
        />
      </JobberStoreProvider>
    </>
  );
};

export default App;
