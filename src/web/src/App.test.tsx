import { act, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import App from "./App";
import { clearToken, initToken, resetAuthState, stopWatchingTokenFragment, storeToken } from "./api/token";

const TOKEN = "app-test-token-0123456789";

function mockHealth(body: unknown, status = 200) {
  const fetchMock = vi.fn(
    async (_request: Request) =>
      new Response(JSON.stringify(body), {
        status,
        headers: { "content-type": "application/json" },
      }),
  );
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

const library = {
  status: "ok",
  version: "1.0.0",
  git_sha: null,
  public_names: 120,
  error: null,
};

describe("App", () => {
  beforeEach(() => {
    resetAuthState();
    storeToken(TOKEN);
  });

  afterEach(() => {
    stopWatchingTokenFragment();
    history.replaceState(null, "", "/");
    clearToken();
    resetAuthState();
  });

  it("renders the library version", async () => {
    const fetchMock = mockHealth({ status: "ok", app_version: "0.0.0", library });

    render(<App />);

    expect(await screen.findByText("integrate 1.0.0")).toBeTruthy();
    expect(fetchMock).toHaveBeenCalledOnce();
    const request = fetchMock.mock.calls[0]?.[0];
    expect(new URL(request?.url ?? "").pathname).toBe("/api/health");
  });

  it("renders the unavailable message", async () => {
    mockHealth({
      status: "ok",
      app_version: "0.0.0",
      library: { ...library, status: "unavailable", version: null, error: "jax missing" },
    });

    render(<App />);

    expect(await screen.findByText(/jax missing/)).toBeTruthy();
    expect(screen.queryByText(/^integrate \d/)).toBeNull();
  });

  it("renders a backend unavailable message when the request fails", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new TypeError("connection refused");
      }),
    );

    render(<App />);

    expect(await screen.findByText(/backend unavailable/i)).toBeTruthy();
  });

  it("renders a backend unavailable message on an HTTP error", async () => {
    mockHealth({ detail: "boom" }, 500);

    render(<App />);

    expect(await screen.findByText(/backend unavailable/i)).toBeTruthy();
  });

  it("asks to open the printed link on a 401 and never renders the token", async () => {
    mockHealth({ detail: "missing or invalid token" }, 401);

    const { container } = render(<App />);

    expect(await screen.findByText(/open the link printed by/i)).toBeTruthy();
    expect(container.querySelector("code")?.textContent).toBe("integrate-ui serve");
    expect(screen.queryByText(/backend unavailable/i)).toBeNull();
    expect(container.innerHTML).not.toContain(TOKEN);
  });

  it("asks to open the printed link when no token exists and the backend refuses", async () => {
    clearToken();
    const fetchMock = mockHealth({ detail: "missing or invalid token" }, 401);

    const { container } = render(<App />);

    expect(await screen.findByText(/open the link printed by/i)).toBeTruthy();
    const request = fetchMock.mock.calls[0]?.[0];
    expect(request?.headers.has("authorization")).toBe(false);
    expect(container.innerHTML).not.toContain(TOKEN);
  });

  it("does not render the token when the page is ready", async () => {
    mockHealth({ status: "ok", app_version: "0.0.0", library });

    const { container } = render(<App />);

    await screen.findByText("integrate 1.0.0");
    expect(container.innerHTML).not.toContain(TOKEN);
  });

  it("recovers without a reload when a new link is opened in the same tab", async () => {
    clearToken();
    const fetchMock = vi.fn(async (request: Request) => {
      const authorised = request.headers.get("authorization") === `Bearer ${TOKEN}`;
      return new Response(
        JSON.stringify(
          authorised ? { status: "ok", app_version: "0.0.0", library } : { detail: "missing or invalid token" },
        ),
        { status: authorised ? 200 : 401, headers: { "content-type": "application/json" } },
      );
    });
    vi.stubGlobal("fetch", fetchMock);
    initToken();

    const { container } = render(<App />);
    expect(await screen.findByText(/open the link printed by/i)).toBeTruthy();

    history.replaceState(null, "", `/#token=${TOKEN}`);
    await act(async () => {
      window.dispatchEvent(new HashChangeEvent("hashchange"));
    });

    expect(await screen.findByText("integrate 1.0.0")).toBeTruthy();
    expect(screen.queryByText(/open the link printed by/i)).toBeNull();
    expect(screen.queryByText(/backend unavailable/i)).toBeNull();
    expect(location.hash).toBe("");
    expect(container.innerHTML).not.toContain(TOKEN);
    expect(fetchMock.mock.calls.at(-1)?.[0].headers.get("authorization")).toBe(`Bearer ${TOKEN}`);
  });

  it("does not loop when the backend keeps refusing", async () => {
    const fetchMock = mockHealth({ detail: "missing or invalid token" }, 401);

    render(<App />);
    await screen.findByText(/open the link printed by/i);
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(fetchMock.mock.calls.length).toBeLessThanOrEqual(2);
  });
});
