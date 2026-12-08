// Clean up any retired static digest token from older UI versions.
try {
  localStorage.removeItem("jobber_token");
} catch {
  // ignore
}

let clerkLoaded = false;
let clerkHasUi = false;

export function clerkUiReady(): boolean {
  return Boolean(window.__internal_ClerkUICtor || window.__clerkV5);
}

export function hasClerkUi(): boolean {
  return clerkHasUi;
}

export async function ensureClerkLoaded(): Promise<void> {
  if (!window.Clerk?.load) throw new Error("clerk-js not loaded");
  if (clerkLoaded) return;
  clerkLoaded = true;
  const opts = window.__internal_ClerkUICtor
    ? { ui: { ClerkUI: window.__internal_ClerkUICtor } }
    : undefined;
  clerkHasUi = Boolean(opts || window.__clerkV5);
  await window.Clerk.load(opts);
}

/**
 * Clerk session JWTs live ~60s, so fetch a fresh one per request instead of caching.
 */
export async function freshToken(): Promise<string | null> {
  if (!window.Clerk?.session) return null;
  try {
    return (await window.Clerk.session.getToken()) || null;
  } catch {
    return null;
  }
}

export async function authToken(onAuthLost?: () => void): Promise<string> {
  const token = await freshToken();
  if (!token) {
    onAuthLost?.();
    throw new Response(null, { status: 401 });
  }
  return token;
}

export async function apiFetch(
  path: string,
  opts: RequestInit = {},
  onAuthLost?: () => void
): Promise<Response> {
  const token = await authToken(onAuthLost);
  const headers = new Headers(opts.headers || {});
  headers.set("Authorization", "Bearer " + token);
  const res = await fetch(path, { ...opts, headers });
  if (!res.ok) throw res;
  return res;
}

/**
 * Fetches a draft HTML or PDF using a fresh Authorization: Bearer header and opens
 * or downloads it via a Blob URL. Session tokens are never passed in query strings.
 */
export async function fetchDraftBlob(
  path: string,
  options: {
    method?: "GET" | "POST";
    downloadFilename?: string;
    popup?: Window | null;
  } = {},
  onAuthLost?: () => void
): Promise<void> {
  const token = await authToken(onAuthLost);
  const shouldDownload = Boolean(options.downloadFilename);
  // The preview popup MUST be opened synchronously inside the click handler
  // (window.open after an await is popup-blocked in every major browser), so
  // callers pass it in via options.popup.
  const popup = shouldDownload ? null : options.popup ?? window.open("", "_blank");
  if (!shouldDownload && !popup) {
    throw new Error("Preview window blocked \u2014 allow popups for this site and retry.");
  }
  try {
    if (popup) {
      popup.document.open();
      popup.document.write("<!DOCTYPE html><title>Building draft\u2026</title><p style=\"font-family: sans-serif; color: #555\">Building your CV draft\u2026 this can take a few seconds.</p>");
      popup.document.close();
    }
    const res = await fetch(path, {
      method: options.method ?? "GET",
      headers: { Authorization: "Bearer " + token },
    });
    if (!res.ok) {
      const detail = (await res.text().catch(() => "")).trim().slice(0, 160);
      throw new Error(detail || `Draft request failed (${res.status})`);
    }
    const blob = await res.blob();
    const blobUrl = URL.createObjectURL(blob);
    if (shouldDownload && options.downloadFilename) {
      const a = document.createElement("a");
      a.href = blobUrl;
      a.download = options.downloadFilename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(blobUrl), 4000);
    } else if (popup) {
      popup.location.href = blobUrl;
    }
  } catch (err) {
    if (popup) popup.close();
    throw err;
  }
}
