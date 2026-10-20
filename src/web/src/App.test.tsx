import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import App from "./App";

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
  it("renders the library version and the project form", async () => {
    const fetchMock = mockHealth({ status: "ok", app_version: "0.0.0", library });

    render(<App />);

    expect(await screen.findByText("integrate 1.0.0")).toBeTruthy();
    expect(await screen.findByRole("textbox", { name: /folder/i })).toBeTruthy();
    expect(healthCalls(fetchMock)).toHaveLength(1);
    expect(healthCalls(fetchMock)[0]?.[0].headers.has("authorization")).toBe(false);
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

  it("renders a backend unavailable message when the request fails, without the project view", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new TypeError("connection refused");
      }),
    );

    render(<App />);

    expect(await screen.findByText(/backend unavailable/i)).toBeTruthy();
    expect(screen.queryByRole("textbox", { name: /folder/i })).toBeNull();
  });

  it("renders a backend unavailable message on an HTTP error and makes no project request", async () => {
    const fetchMock = mockHealth({ detail: "boom" }, 500);

    render(<App />);

    expect(await screen.findByText(/backend unavailable/i)).toBeTruthy();
    expect(fetchMock.mock.calls.some(([r]) => new URL(r.url).pathname === "/api/project")).toBe(false);
  });
});
