import React, { useEffect, useState } from "react";
import { useAuth } from "./hooks/useAuth";
import { JobberStoreProvider, useJobberStore } from "./hooks/useJobberStore";
import { useDisplayPreferences } from "./lib/preferences";
import { LoginCover } from "./components/LoginCover";
import { Topbar } from "./components/Topbar";
import { DiscoverView } from "./components/DiscoverView";
import { PipelineView } from "./components/PipelineView";
import { ChatView } from "./components/ChatView";
import { DraftsView } from "./components/DraftsView";
import { ProfileView } from "./components/ProfileView";
import { DiscoverSheet } from "./components/DiscoverSheet";
import { RoleSheet } from "./components/RoleSheet";
import { AddRoleSheet } from "./components/AddRoleSheet";
import { AppSettingsModal } from "./components/AppSettingsModal";
import { Toast } from "./components/Toast";
import { CvEditor } from "./components/cv/CvEditor";
import type { ColorScheme, DisplayPreferences } from "./lib/preferences";

const AppShell: React.FC<{
  isAuthenticated: boolean;
  userName: string | null;
  userEmail: string | null;
  userAvatarUrl: string | null;
  onSignOut: () => void;
  displayPrefs: DisplayPreferences;
  systemScheme: ColorScheme;
  onUpdateDisplay: (patch: Partial<DisplayPreferences>) => void;
}> = ({
  isAuthenticated,
  userName,
  userEmail,
  userAvatarUrl,
  onSignOut,
  displayPrefs,
  systemScheme,
  onUpdateDisplay,
}) => {
  const {
    state,
    allRolesByUid,
    closeSheet,
    openSettings,
    closeSettings,
    setView,
    reloadAll,
    closeArtifact,
    showToast,
    onAuthLost,
  } = useJobberStore();

  const [playReveal] = useState(() => {
    const seen = window.sessionStorage.getItem("jobber-reveal-played") === "1";
    if (!seen) window.sessionStorage.setItem("jobber-reveal-played", "1");
    return !seen;
  });

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        if (state.settingsModal !== "closed") {
          closeSettings();
          return;
        }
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
  }, [closeSettings, closeSheet, setView, state.settingsModal]);

  const sheetOpen = state.sheet.kind !== "closed";
  const sheetRole =
    state.sheet.kind === "discover" || state.sheet.kind === "role"
      ? allRolesByUid.get(state.sheet.uid) ?? null
      : null;

  if (!isAuthenticated) return null;

  return (
    <div id="app" className={[playReveal ? "in" : "", "min-h-screen flex flex-col"].join(" ").trim()}>
      <Topbar
        userName={userName}
        userEmail={userEmail}
        userAvatarUrl={userAvatarUrl}
        onSignOut={onSignOut}
      />

      {state.loadError && (
        <div className="max-w-5xl w-full mx-auto px-4 sm:px-7 pt-4">
          <div className="lj-card !rounded-2xl px-4 py-3 flex items-center justify-between gap-3 bg-danger-soft">
            <span className="text-xs sm:text-sm text-danger-strong">{state.loadError}</span>
            <button
              type="button"
              onClick={() => void reloadAll()}
              className="press px-3 py-1.5 rounded-full bg-surface text-xs font-semibold text-ink"
            >
              Retry
            </button>
          </div>
        </div>
      )}

      {/* overflow-y-clip prevents transient translateY animations from spawning a scrollbar without breaking position:sticky */}
      <main className="flex-1 overflow-y-clip">
        {state.view === "jobs" && <DiscoverView />}
        {state.view === "pipeline" && <PipelineView />}
        {state.view === "chat" && <ChatView />}
        {state.view === "drafts" && <DraftsView />}
        {state.view === "profile" && <ProfileView />}
      </main>

      {/* Floating Beveled Detail Sheet */}
      {sheetOpen && (
        <div
          onClick={closeSheet}
          className="fixed inset-0 z-30 bg-scrim/25 backdrop-blur-[3px]"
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

      {state.settingsModal !== "closed" && (
        <AppSettingsModal
          activeTab={state.settingsModal}
          onSelectTab={(tab) => openSettings(tab)}
          onClose={closeSettings}
          displayPrefs={displayPrefs}
          systemScheme={systemScheme}
          onUpdateDisplay={onUpdateDisplay}
        />
      )}

      {state.artifact && (
        <CvEditor
          key={state.artifact.kind === "draft" ? `draft:${state.artifact.uid}:${state.artifact.regenerate}` : "base"}
          target={state.artifact}
          onClose={closeArtifact}
          onToast={showToast}
          onAuthLost={onAuthLost}
          onOpenSettings={() => {
            closeArtifact();
            setView("profile");
          }}
        />
      )}

      <Toast />
    </div>
  );
};

export const App: React.FC = () => {
  const auth = useAuth();
  const { prefs, updatePrefs, systemScheme } = useDisplayPreferences();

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
          userName={auth.userName}
          userEmail={auth.userEmail}
          userAvatarUrl={auth.userAvatarUrl}
          onSignOut={() => void auth.signOut()}
          displayPrefs={prefs}
          systemScheme={systemScheme}
          onUpdateDisplay={updatePrefs}
        />
      </JobberStoreProvider>
    </>
  );
};

export default App;
