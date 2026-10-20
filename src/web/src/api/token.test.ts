import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api, applyAuth } from "./client";
import {
  clearFragment,
  clearToken,
  getAuthState,
  getToken,
  initToken,
  markUnauthorised,
  readTokenFromLocation,
  resetAuthState,
  storeToken,
  subscribeAuth,
} from "./token";

const GOOD = "abcdef0123456789-._~XYZ";

function setUrl(url: string) {
  history.replaceState(null, "", url);
}

beforeEach(() => {
  clearToken();
  resetAuthState();
  setUrl("/");
});

afterEach(() => {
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
  ];
  it.each(cases)("%s", (_name, hash, expected) => {
    setUrl(`/${hash}`);
    expect(readTokenFromLocation()).toBe(expected);
  });
});

describe("token storage", () => {
  it("keeps the token in sessionStorage and never in localStorage or a cookie", () => {
    const local = vi.spyOn(Storage.prototype, "setItem");
    storeToken(GOOD);
    expect(getToken()).toBe(GOOD);
    expect(sessionStorage.getItem("integrate_ui_token")).toBe(GOOD);
    expect(localStorage.length).toBe(0);
    expect(document.cookie).toBe("");
    for (const call of local.mock.calls) expect(call[0]).toBe("integrate_ui_token");
    local.mockRestore();
  });

  it("falls back to memory when sessionStorage throws", () => {
    const boom = () => {
      throw new DOMException("denied", "SecurityError");
    };
    const set = vi.spyOn(Storage.prototype, "setItem").mockImplementation(boom);
    const get = vi.spyOn(Storage.prototype, "getItem").mockImplementation(boom);
    const del = vi.spyOn(Storage.prototype, "removeItem").mockImplementation(boom);
    storeToken(GOOD);
    expect(getToken()).toBe(GOOD);
    clearToken();
    expect(getToken()).toBeNull();
    set.mockRestore();
    get.mockRestore();
    del.mockRestore();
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

  it("never writes localStorage", () => {
    setUrl(`/#token=${GOOD}`);
    initToken();
    expect(localStorage.length).toBe(0);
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
