import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api, applyAuth } from "./client";
import {
  clearFragment,
  clearToken,
  getAuthState,
  getToken,
  getTokenGeneration,
  initToken,
  markUnauthorised,
  readTokenFromLocation,
  resetAuthState,
  stopWatchingTokenFragment,
  storeToken,
  subscribeAuth,
  watchTokenFragment,
} from "./token";

const GOOD = "abcdef0123456789-._~XYZ";

function setUrl(url: string) {
  history.replaceState(null, "", url);
}

// jsdom's Storage turns a property assignment on an instance into a stored item, so a spy on
// `localStorage.setItem` itself never fires. Spy on the shared prototype method and tell the two
// storages apart by the receiver (`mock.contexts`).
const restorers: (() => void)[] = [];

function spyStorageWrites() {
  const spy = vi.spyOn(Storage.prototype, "setItem");
  restorers.push(() => spy.mockRestore());
  const writesTo = (storage: Storage) =>
    spy.mock.calls.filter((_call, i) => spy.mock.contexts[i] === storage);
  return {
    local: () => writesTo(globalThis.localStorage),
    session: () => writesTo(globalThis.sessionStorage),
  };
}

function spyCookieWrites() {
  const spy = vi.spyOn(Document.prototype, "cookie", "set");
  restorers.push(() => spy.mockRestore());
  return spy;
}

// Property assignment on a Storage (`localStorage["k"] = v`) bypasses setItem in jsdom, so the
// spies cannot see it; the after-state check does.
function expectLocalStorageEmpty() {
  expect(localStorage.length).toBe(0);
  expect(Object.keys(localStorage)).toEqual([]);
}

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  clearToken();
  resetAuthState();
  setUrl("/");
});

afterEach(() => {
  stopWatchingTokenFragment();
  while (restorers.length > 0) restorers.pop()?.();
  clearToken();
  resetAuthState();
  setUrl("/");
});

describe("readTokenFromLocation", () => {
  const cases: [string, string, string | null][] = [
    ["valid", `#token=${GOOD}`, GOOD],
    ["percent-encoded valid", "#token=abcdef%30123456789%2Dabc", "abcdef0123456789-abc"],
    ["with other params", `#x=1&token=${GOOD}&y=2`, GOOD],
    ["no hash", "", null],
    ["other fragment", "#section", null],
    ["missing value", "#token", null],
    ["empty value", "#token=", null],
    ["duplicate token", `#token=${GOOD}&token=${GOOD}`, null],
    ["too short", "#token=abc", null],
    ["15 characters", `#token=${"a".repeat(15)}`, null],
    ["16 characters", `#token=${"a".repeat(16)}`, "a".repeat(16)],
    ["128 characters", `#token=${"a".repeat(128)}`, "a".repeat(128)],
    ["129 characters", `#token=${"a".repeat(129)}`, null],
    ["forbidden slash", `#token=${GOOD}/x`, null],
    ["encoded forbidden hash", `#token=${GOOD}%23x`, null],
    ["plus sign", `#token=${GOOD}+x`, null],
    ["encoded space", `#token=${GOOD}%20x`, null],
    ["non-ASCII", `#token=${GOOD}%C3%A9`, null],
    ["malformed percent", `#token=${GOOD}%zz`, null],
    ["similar name", `#tokens=${GOOD}`, null],
    ["uppercase name", `#TOKEN=${GOOD}`, null],
    ["trailing encoded newline", `#token=${GOOD}%0A`, null],
    ["double encoding decodes once and is rejected", "#token=%2541bcdef0123456789abc", null],
    ["encoded markup", "#token=%3Cscript%3E", null],
    ["token inside a route-like fragment", `#/route?token=${GOOD}`, null],
    ["second fragment marker", `#token=${GOOD}#more`, null],
    ["two empty token params", "#token=&token=", null],
    ["bracket name", `#token[]=${GOOD}`, null],
    ["__proto__ name", `#__proto__=${GOOD}`, null],
    ["constructor name", `#constructor=${GOOD}`, null],
    // A percent-encoded parameter NAME decodes to "token" and is accepted. Harmless: the value
    // still passes the same charset and length rule and the fragment is no more trusted.
    ["encoded parameter name", `#%74oken=${GOOD}`, GOOD],
  ];
  it.each(cases)("%s", (_name, hash, expected) => {
    setUrl(`/${hash}`);
    expect(readTokenFromLocation()).toBe(expected);
  });
});

describe("token storage", () => {
  it("keeps the token in sessionStorage and never writes localStorage or a cookie", () => {
    const writes = spyStorageWrites();
    const cookie = spyCookieWrites();
    storeToken(GOOD);
    expect(getToken()).toBe(GOOD);
    expect(sessionStorage.getItem("integrate_ui_token")).toBe(GOOD);
    expect(writes.session()).toEqual([["integrate_ui_token", GOOD]]);
    expect(writes.local()).toEqual([]);
    expectLocalStorageEmpty();
    expect(cookie).not.toHaveBeenCalled();
    expect(document.cookie).toBe("");
  });

  it("ignores an invalid token (memory and storage stay untouched)", () => {
    const writes = spyStorageWrites();
    storeToken("short");
    storeToken(`${GOOD}%`);
    storeToken("");
    expect(getToken()).toBeNull();
    expect(writes.session()).toEqual([]);
    expect(writes.local()).toEqual([]);
    storeToken(GOOD);
    storeToken("bad value");
    expect(getToken()).toBe(GOOD);
  });

  it("falls back to memory when sessionStorage throws", () => {
    const boom = () => {
      throw new DOMException("denied", "SecurityError");
    };
    const set = vi.spyOn(Storage.prototype, "setItem").mockImplementation(boom);
    const get = vi.spyOn(Storage.prototype, "getItem").mockImplementation(boom);
    const del = vi.spyOn(Storage.prototype, "removeItem").mockImplementation(boom);
    restorers.push(() => {
      set.mockRestore();
      get.mockRestore();
      del.mockRestore();
    });
    storeToken(GOOD);
    expect(getToken()).toBe(GOOD);
    clearToken();
    expect(getToken()).toBeNull();
  });

  it("reads a token stored earlier in the tab", () => {
    sessionStorage.setItem("integrate_ui_token", GOOD);
    expect(getToken()).toBe(GOOD);
  });

  it("clearToken removes memory and sessionStorage", () => {
    storeToken(GOOD);
    clearToken();
    expect(getToken()).toBeNull();
    expect(sessionStorage.getItem("integrate_ui_token")).toBeNull();
  });
});

describe("clearFragment", () => {
  it("removes the hash and keeps path, query and history state", () => {
    history.replaceState({ k: 1 }, "", `/some/path?a=1&b=2#token=${GOOD}`);
    clearFragment();
    expect(location.pathname).toBe("/some/path");
    expect(location.search).toBe("?a=1&b=2");
    expect(location.hash).toBe("");
    expect(location.href.endsWith("#")).toBe(false);
    expect(history.state).toEqual({ k: 1 });
  });
});

describe("initToken", () => {
  it("stores a valid token and strips the fragment", () => {
    setUrl(`/p?q=1#token=${GOOD}`);
    initToken();
    expect(getToken()).toBe(GOOD);
    expect(location.hash).toBe("");
    expect(location.pathname + location.search).toBe("/p?q=1");
  });

  it("clears an invalid fragment and stores nothing", () => {
    setUrl("/#token=short");
    initToken();
    expect(getToken()).toBeNull();
    expect(location.hash).toBe("");
  });

  it("clears other fragments too", () => {
    setUrl("/#section");
    initToken();
    expect(location.hash).toBe("");
  });

  it("keeps an existing token when the fragment has none", () => {
    storeToken(GOOD);
    setUrl("/");
    initToken();
    expect(getToken()).toBe(GOOD);
  });

  it("a new fragment token replaces the old one and resets the unauthorised state", () => {
    storeToken("o".repeat(20));
    clearToken();
    markUnauthorised();
    setUrl(`/#token=${GOOD}`);
    initToken();
    expect(getToken()).toBe(GOOD);
    expect(getAuthState()).toBe("unknown");
  });

  it("never writes localStorage or a cookie, and writes sessionStorage under the one key", () => {
    const writes = spyStorageWrites();
    const cookie = spyCookieWrites();
    setUrl(`/#token=${GOOD}`);
    initToken();
    expect(writes.local()).toEqual([]);
    expectLocalStorageEmpty();
    expect(writes.session()).toEqual([["integrate_ui_token", GOOD]]);
    expect(cookie).not.toHaveBeenCalled();
    expect(document.cookie).toBe("");
  });

  it("leaves Object.prototype alone for hostile parameter names", () => {
    const before = Object.getOwnPropertyNames(Object.prototype).sort();
    setUrl(`/#__proto__=${GOOD}&constructor=${GOOD}`);
    expect(readTokenFromLocation()).toBeNull();
    initToken();
    expect(Object.getOwnPropertyNames(Object.prototype).sort()).toEqual(before);
    expect(location.hash).toBe("");
  });

  it("clears a route-like fragment that carries a token without storing it", () => {
    setUrl(`/#/route?token=${GOOD}`);
    initToken();
    expect(getToken()).toBeNull();
    expect(location.hash).toBe("");
  });
});

describe("client middleware", () => {
  function stubFetch(status = 200) {
    const fetchMock = vi.fn(
      async (_request: Request) =>
        new Response(JSON.stringify({ status: "ok" }), {
          status,
          headers: { "content-type": "application/json" },
        }),
    );
    vi.stubGlobal("fetch", fetchMock);
    return fetchMock;
  }

  it("adds the bearer header to API calls when a token exists", async () => {
    storeToken(GOOD);
    const fetchMock = stubFetch();
    await api.GET("/api/health");
    expect(fetchMock.mock.calls[0]?.[0].headers.get("authorization")).toBe(`Bearer ${GOOD}`);
  });

  it("adds no header without a token", async () => {
    const fetchMock = stubFetch();
    await api.GET("/api/health");
    expect(fetchMock.mock.calls[0]?.[0].headers.has("authorization")).toBe(false);
  });

  it("never puts the token in the URL", async () => {
    storeToken(GOOD);
    const fetchMock = stubFetch();
    await api.GET("/api/health");
    expect(fetchMock.mock.calls[0]?.[0].url).not.toContain(GOOD);
  });

  it("applyAuth skips non-API and cross-origin URLs", () => {
    storeToken(GOOD);
    expect(applyAuth(new Request("/assets/app.js")).headers.has("authorization")).toBe(false);
    expect(applyAuth(new Request("/apix/health")).headers.has("authorization")).toBe(false);
    expect(
      applyAuth(new Request("https://example.com/api/health")).headers.has("authorization"),
    ).toBe(false);
    expect(applyAuth(new Request("/api/health")).headers.get("authorization")).toBe(
      `Bearer ${GOOD}`,
    );
  });

  it("a 401 clears the stored token and flips the unauthorised state", async () => {
    storeToken(GOOD);
    stubFetch(401);
    const listener = vi.fn();
    const unsubscribe = subscribeAuth(listener);
    expect(getAuthState()).toBe("unknown");
    await api.GET("/api/health");
    expect(getToken()).toBeNull();
    expect(sessionStorage.getItem("integrate_ui_token")).toBeNull();
    expect(getAuthState()).toBe("unauthorised");
    expect(listener).toHaveBeenCalled();
    unsubscribe();
  });

  it("a 401 never writes localStorage or a cookie", async () => {
    storeToken(GOOD);
    stubFetch(401);
    const writes = spyStorageWrites();
    const cookie = spyCookieWrites();
    await api.GET("/api/health");
    expect(writes.local()).toEqual([]);
    expect(writes.session()).toEqual([]);
    expectLocalStorageEmpty();
    expect(cookie).not.toHaveBeenCalled();
  });

  it.each([403, 500])("a %i keeps the token and does not set the unauthorised state", async (status) => {
    storeToken(GOOD);
    stubFetch(status);
    await api.GET("/api/health");
    expect(getToken()).toBe(GOOD);
    expect(sessionStorage.getItem("integrate_ui_token")).toBe(GOOD);
    expect(getAuthState()).toBe("unknown");
  });

  it("a 200 leaves the token and the state alone", async () => {
    storeToken(GOOD);
    stubFetch(200);
    await api.GET("/api/health");
    expect(getToken()).toBe(GOOD);
    expect(getAuthState()).toBe("unknown");
  });

  it("storing a new token after a 401 resets the state", () => {
    markUnauthorised();
    expect(getAuthState()).toBe("unauthorised");
    storeToken(GOOD);
    expect(getAuthState()).toBe("unknown");
  });
});

function fireHashChange() {
  window.dispatchEvent(new HashChangeEvent("hashchange"));
}

describe("hashchange (a link opened in a tab that is already open)", () => {
  it("stores a valid token, clears the fragment and resets the unauthorised state", () => {
    initToken();
    markUnauthorised();
    setUrl(`/p?q=1#token=${GOOD}`);
    fireHashChange();
    expect(getToken()).toBe(GOOD);
    expect(location.hash).toBe("");
    expect(location.pathname + location.search).toBe("/p?q=1");
    expect(getAuthState()).toBe("unknown");
  });

  it("clears an invalid fragment and keeps the stored token", () => {
    storeToken(GOOD);
    initToken();
    setUrl("/#token=short");
    fireHashChange();
    expect(getToken()).toBe(GOOD);
    expect(location.hash).toBe("");
  });

  it("a second valid token replaces the first", () => {
    initToken();
    const second = "second-token-0123456789";
    setUrl(`/#token=${GOOD}`);
    fireHashChange();
    setUrl(`/#token=${second}`);
    fireHashChange();
    expect(getToken()).toBe(second);
    expect(location.hash).toBe("");
  });

  it("registers the listener once however often init runs", () => {
    const add = vi.spyOn(window, "addEventListener");
    initToken();
    initToken();
    watchTokenFragment();
    const hashListeners = add.mock.calls.filter(([type]) => type === "hashchange");
    expect(hashListeners).toHaveLength(1);
    add.mockRestore();
  });

  it("stops handling after the listener is removed, and can be registered again", () => {
    const stop = watchTokenFragment();
    stop();
    setUrl(`/#token=${GOOD}`);
    fireHashChange();
    expect(getToken()).toBeNull();
    watchTokenFragment();
    fireHashChange();
    expect(getToken()).toBe(GOOD);
  });

  it("never writes localStorage or a cookie", () => {
    const writes = spyStorageWrites();
    const cookie = spyCookieWrites();
    initToken();
    setUrl(`/#token=${GOOD}`);
    fireHashChange();
    expect(writes.local()).toEqual([]);
    expectLocalStorageEmpty();
    expect(writes.session()).toEqual([["integrate_ui_token", GOOD]]);
    expect(cookie).not.toHaveBeenCalled();
  });
});

describe("token generation", () => {
  it("increments when a token is stored or an existing token is cleared, not otherwise", () => {
    const start = getTokenGeneration();
    storeToken(GOOD);
    expect(getTokenGeneration()).toBe(start + 1);
    storeToken("short");
    expect(getTokenGeneration()).toBe(start + 1);
    clearToken();
    expect(getTokenGeneration()).toBe(start + 2);
    clearToken();
    expect(getTokenGeneration()).toBe(start + 2);
  });

  it("notifies subscribers", () => {
    const listener = vi.fn();
    const unsubscribe = subscribeAuth(listener);
    storeToken(GOOD);
    expect(listener).toHaveBeenCalled();
    unsubscribe();
  });
});
