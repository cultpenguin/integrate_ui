// The per-launch API token (ADR-0009): read once from the URL fragment, kept for the tab in
// `sessionStorage` (never `localStorage`, never a cookie), sent as `Authorization: Bearer`.
// The token is never written to a URL, a log or the DOM.

const STORAGE_KEY = "integrate_ui_token";
const TOKEN_PATTERN = /^[A-Za-z0-9._~-]{16,128}$/;

export type AuthState = "unknown" | "unauthorised";

let memoryToken: string | null = null;
let authState: AuthState = "unknown";
const listeners = new Set<() => void>();

function isValidToken(value: string): boolean {
  return TOKEN_PATTERN.test(value);
}

/** The token carried by `location.hash` (`#token=<value>`), or `null` if absent or invalid. */
export function readTokenFromLocation(): string | null {
  const hash = globalThis.location.hash;
  if (!hash.startsWith("#")) return null;
  const values = new URLSearchParams(hash.slice(1)).getAll("token");
  if (values.length !== 1) return null;
  const value = values[0] ?? "";
  return isValidToken(value) ? value : null;
}

export function getToken(): string | null {
  if (memoryToken !== null) return memoryToken;
  try {
    const stored = globalThis.sessionStorage.getItem(STORAGE_KEY);
    return stored !== null && isValidToken(stored) ? stored : null;
  } catch {
    return null;
  }
}

export function storeToken(token: string): void {
  if (!isValidToken(token)) return; // a bad caller must not poison memory or storage
  memoryToken = token;
  try {
    globalThis.sessionStorage.setItem(STORAGE_KEY, token);
  } catch {
    // Private mode or blocked storage: the in-memory copy keeps this tab working.
  }
  setAuthState("unknown");
}

export function clearToken(): void {
  memoryToken = null;
  try {
    globalThis.sessionStorage.removeItem(STORAGE_KEY);
  } catch {
    // Nothing stored that we could remove.
  }
}

/** Remove the fragment, keeping path, query and history state. */
export function clearFragment(): void {
  const { pathname, search } = globalThis.location;
  globalThis.history.replaceState(globalThis.history.state, "", pathname + search);
}

/** Call once at startup, before the first render. */
export function initToken(): void {
  const token = readTokenFromLocation();
  if (token !== null) storeToken(token);
  if (globalThis.location.hash !== "") clearFragment();
}

function setAuthState(next: AuthState): void {
  if (authState === next) return;
  authState = next;
  for (const listener of [...listeners]) listener();
}

export function getAuthState(): AuthState {
  return authState;
}

export function subscribeAuth(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** The backend refused the token (or there was none): a 401. */
export function markUnauthorised(): void {
  setAuthState("unauthorised");
}

/** For tests. */
export function resetAuthState(): void {
  setAuthState("unknown");
}
