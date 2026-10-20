import { act, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import App from "./App";
import { clearToken, initToken, resetAuthState, stopWatchingTokenFragment, storeToken } from "./api/token";

const TOKEN = "app-test-token-0123456789";

// Answers /api/health with `body`/`status`; the project view's own request (no project open) with 404.
function mockHealth(body: unknown, status = 200) {
  const fetchMock = vi.fn(async (request: Request) => {
    const isHealth = new URL(request.url).pathname === "/api/health";
    return new Response(JSON.stringify(isHealth ? body : { detail: "No project is open" }), {
      status: isHealth ? status : 404,
      headers: { "content-type": "application/json" },
    });
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

function healthCalls(fetchMock: ReturnType<typeof mockHealth>) {
  return fetchMock.mock.calls.filter(([request]) => new URL(request.url).pathname === "/api/health");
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
    expect(healthCalls(fetchMock)).toHaveLength(1);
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
    const request = healthCalls(fetchMock)[0]?.[0];
    expect(request?.headers.has("authorization")).toBe(false);
    expect(container.innerHTML).not.toContain(TOKEN);
  });

  it("does not render the token when the page is ready", async () => {
    mockHealth({ status: "ok", app_version: "0.0.0", library });

    const { container } = render(<App />);

    await screen.findByText("integrate 1.0.0");
    expect(container.innerHTML).not.toContain(TOKEN);
  });

  it("shows the project view once the backend answered", async () => {
    mockHealth({ status: "ok", app_version: "0.0.0", library });

    render(<App />);

    expect(await screen.findByRole("textbox", { name: /project folder/i })).toBeTruthy();
    expect(screen.getByText("integrate 1.0.0")).toBeTruthy();
  });

  it("shows no project view on a 401", async () => {
    mockHealth({ detail: "missing or invalid token" }, 401);

    render(<App />);

    await screen.findByText(/open the link printed by/i);
    expect(screen.queryByRole("textbox", { name: /project folder/i })).toBeNull();
  });

  it("shows no project view and makes no project request after a backend failure", async () => {
    const fetchMock = mockHealth({ detail: "boom" }, 500);

    render(<App />);

    await screen.findByText(/backend unavailable/i);
    expect(screen.queryByRole("textbox", { name: /project folder/i })).toBeNull();
    expect(fetchMock.mock.calls.some(([r]) => new URL(r.url).pathname === "/api/project")).toBe(false);
  });

  it("recovers without a reload when a new link is opened in the same tab", async () => {
    clearToken();
    const fetchMock = vi.fn(async (request: Request) => {
      if (new URL(request.url).pathname !== "/api/health") return new Response(JSON.stringify({ detail: "No project is open" }), { status: 404, headers: { "content-type": "application/json" } });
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

    expect(healthCalls(fetchMock).length).toBeLessThanOrEqual(2);
  });
});
