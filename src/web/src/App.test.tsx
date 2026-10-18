import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import App from "./App";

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
  path: null,
  git_sha: null,
  public_names: 120,
  error: null,
};

describe("App", () => {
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
});
