import { useCallback, useEffect, useRef, useState } from "react";
import { clerkUiReady, ensureClerkLoaded, freshToken, hasClerkUi } from "../lib/api";

export interface AuthState {
  isAuthenticated: boolean;
  coverOut: boolean;
  coverHidden: boolean;
  coverReady: boolean;
  signingIn: boolean;
  error: string | null;
  userName: string | null;
  userEmail: string | null;
  userAvatarUrl: string | null;
  triggerSignIn: () => Promise<void>;
  signOut: () => Promise<void>;
  handleAuthLost: () => void;
}

const COVER_RETURNING_KEY = "jobber-cover-returning";

export function useAuth(): AuthState {
  const [isAuthenticated, setIsAuthenticated] = useState(false);
  const [coverOut, setCoverOut] = useState(false);
  const [coverHidden, setCoverHidden] = useState(
    () => window.sessionStorage.getItem(COVER_RETURNING_KEY) === "1"
  );
  const [coverReady, setCoverReady] = useState(false);
  const [signingIn, setSigningIn] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [userName, setUserName] = useState<string | null>(null);
  const [userEmail, setUserEmail] = useState<string | null>(null);
  const [userAvatarUrl, setUserAvatarUrl] = useState<string | null>(null);

  const authRef = useRef(false);
  const hideTimerRef = useRef<number | null>(null);
  const listeningRef = useRef(false);
  const returningRef = useRef(coverHidden);

  const revealApp = useCallback(() => {
    if (authRef.current) return;
    authRef.current = true;
    window.sessionStorage.setItem(COVER_RETURNING_KEY, "1");
    setError(null);
    setSigningIn(false);
    setIsAuthenticated(true);
    setCoverOut(true);
    if (hideTimerRef.current) window.clearTimeout(hideTimerRef.current);
    hideTimerRef.current = window.setTimeout(() => {
      setCoverHidden(true);
    }, 750);
  }, []);

  const restoreCover = useCallback(() => {
    returningRef.current = false;
    window.sessionStorage.removeItem(COVER_RETURNING_KEY);
    setCoverHidden(false);
    setCoverOut(false);
  }, []);

  const handleAuthLost = useCallback(() => {
    if (!authRef.current) return;
    authRef.current = false;
    if (hideTimerRef.current) window.clearTimeout(hideTimerRef.current);
    setIsAuthenticated(false);
    setCoverHidden(false);
    setCoverOut(false);
    setCoverReady(true);
  }, []);

  const checkSession = useCallback(async (): Promise<boolean> => {
    if (!window.Clerk?.load) return false;
    try {
      await ensureClerkLoaded();
    } catch {
      setError("The sign-in service could not start. Check your connection, then reload.");
      setCoverReady(true);
      return false;
    }

    if (!listeningRef.current && window.Clerk.addListener) {
      listeningRef.current = true;
      window.Clerk.addListener(({ session }) => {
        if (session && !authRef.current) {
          void checkSession().then((ok) => {
            if (ok) revealApp();
          });
        } else if (session === null && authRef.current) {
          handleAuthLost();
        }
      });
    }

    if (window.Clerk.session) {
      const jwt = await freshToken();
      if (jwt) {
        const user = window.Clerk.user;
        const full =
          user?.fullName?.trim() ||
          [user?.firstName, user?.lastName].filter(Boolean).join(" ").trim();
        const email = user?.primaryEmailAddress?.emailAddress ?? null;
        const name = full || user?.username || email || "Account";
        const googleAcct = user?.externalAccounts?.find((a) =>
          String(a.provider ?? "").toLowerCase().includes("google")
        );
        // Only show a real avatar (Clerk's imageUrl falls back to a synthetic initials
        // image when hasImage is false, which we intentionally suppress).
        const avatar =
          (user?.hasImage && user?.imageUrl) ||
          googleAcct?.imageUrl ||
          null;
        setUserName(name);
        setUserEmail(email);
        setUserAvatarUrl(avatar);
        return true;
      }
    }
    return false;
  }, [handleAuthLost, revealApp]);

  useEffect(() => {
    let waited = 0;
    const timer = window.setInterval(async () => {
      if (authRef.current) {
        window.clearInterval(timer);
        return;
      }
      if (
        window.Clerk?.load &&
        !window.__clerkFailed &&
        (clerkUiReady() || window.__clerkUiFailed)
      ) {
        const ok = await checkSession();
        if (ok) {
          window.clearInterval(timer);
          revealApp();
          return;
        }
        setCoverReady(true);
        if (returningRef.current) restoreCover();
        if (listeningRef.current) {
          window.clearInterval(timer);
        }
      } else {
        if (waited >= 1500) setCoverReady(true);
        if (window.__clerkFailed) {
          setError(
            "The sign-in service failed to load. Check your connection or allow this site in your content blocker, then reload."
          );
          setCoverReady(true);
          if (returningRef.current) restoreCover();
          window.clearInterval(timer);
          return;
        }
      }
      waited += 300;
      if (waited > 120000) window.clearInterval(timer);
    }, 300);

    return () => {
      window.clearInterval(timer);
      if (hideTimerRef.current) window.clearTimeout(hideTimerRef.current);
    };
  }, [checkSession, revealApp, restoreCover]);

  const triggerSignIn = useCallback(async () => {
    setError(null);
    setSigningIn(true);
    try {
      if (window.Clerk?.load) {
        await ensureClerkLoaded();
      }
      if (await checkSession()) {
        revealApp();
        return;
      }
      if (!window.Clerk?.load) {
        throw new Error("clerk-js not loaded");
      }
      if (hasClerkUi()) {
        window.Clerk.openSignIn();
        setSigningIn(false);
      } else {
        await window.Clerk.redirectToSignIn({
          signInFallbackRedirectUrl: window.location.href,
        });
      }
    } catch {
      setSigningIn(false);
      setError(
        "Sign-in could not start. Check your connection or allow this site in your content blocker, then reload."
      );
    }
  }, [checkSession, revealApp]);

  const signOut = useCallback(async () => {
    try {
      if (window.Clerk?.session) {
        await window.Clerk.signOut();
      }
    } catch {
      // ignore
    }
    window.location.reload();
  }, []);

  return {
    isAuthenticated,
    coverOut,
    coverHidden,
    coverReady,
    signingIn,
    error,
    userName,
    userEmail,
    userAvatarUrl,
    triggerSignIn,
    signOut,
    handleAuthLost,
  };
}
