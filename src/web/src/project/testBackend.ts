// Test helpers only (not imported by product code): a stubbed `fetch` that records every request
// and answers per "METHOD /path" route, with controllable (deferred) responses.
import { vi } from "vitest";
import type { components } from "../api/generated/schema";
import { STORAGE_KEY } from "./fileBrowserUi";

export type ProjectSummary = components["schemas"]["ProjectSummary"];
export type H5File = components["schemas"]["H5File"];
export type H5FileList = components["schemas"]["H5FileList"];
export type H5Inspection = components["schemas"]["H5Inspection"];

export interface Recorded {
  method: string;
  url: string;
  path: string;
  query: URLSearchParams;
  body: string;
  contentType: string | null;
}

export type Handler = (call: Recorded) => Response | Promise<Response>;

export function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

export function errorResponse(status: number): Response {
  return json({ detail: `server text ${status}` }, status);
}

export interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (reason: unknown) => void;
}

export function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

export const FIGURE_CALL = "integrate_plot.plot_prior_stats(f_prior_h5, hardcopy=False)";

export function pngResponse(call: string | null = FIGURE_CALL): Response {
  const headers: Record<string, string> = { "content-type": "image/png" };
  if (call !== null) headers["X-Library-Call"] = call;
  return new Response(new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]), { status: 200, headers });
}

/** Routes written as `GET /api/jobs/:id` match one path segment. */
function patternHandler(routes: Record<string, Handler>, method: string, pathname: string): Handler | undefined {
  for (const [key, handler] of Object.entries(routes)) {
    if (!key.includes(":")) continue;
    const [m, pattern] = key.split(" ");
    if (m !== method || pattern === undefined) continue;
    const re = new RegExp("^" + pattern.replace(/:[a-z_]+/g, "[^/]+") + "$");
    if (re.test(pathname)) return handler;
  }
  return undefined;
}

export function stubBackend(overrides: Record<string, Handler>) {
  // Most tests click one file after another: keep the file list open unless a test chose otherwise.
  try {
    if (globalThis.localStorage.getItem(STORAGE_KEY) === null) {
      globalThis.localStorage.setItem(STORAGE_KEY, JSON.stringify({ hidden: [], folded: [], keepOpen: true }));
    }
  } catch {
    // no storage in this test
  }
  // Tests that do not look at the figure get a successful one.
  const routes: Record<string, Handler> = { "GET /api/project/figure": () => pngResponse(), ...overrides };
  const calls: Recorded[] = [];
  const fetchMock = vi.fn(async (input: Request | string | URL, init?: RequestInit) => {
    // The typed client passes a Request; the array fetchers pass a URL string.
    const request = input instanceof Request ? input : new Request(input, init);
    const url = new URL(request.url);
    const call: Recorded = {
      method: request.method,
      url: request.url,
      path: url.pathname,
      query: url.searchParams,
      body: await request.clone().text(),
      contentType: request.headers.get("content-type"),
    };
    calls.push(call);
    // Like the real backend (JsonOnlyMutations): a mutating request must declare application/json.
    if (request.method !== "GET" && !(request.headers.get("content-type") ?? "").startsWith("application/json")) {
      return json({ detail: "JSON only" }, 415);
    }
    const handler = routes[`${request.method} ${url.pathname}`] ?? patternHandler(routes, request.method, url.pathname);
    return handler ? handler(call) : json({ detail: "no route in test" }, 500);
  });
  vi.stubGlobal("fetch", fetchMock);
  return { calls, fetchMock };
}

export const summary: ProjectSummary = {
  folder_name: "demo-folder",
  has_manifest: false,
  name: "Demo project",
};

export function h5file(partial: Partial<H5File> & { name: string }): H5File {
  return {
    error: null,
    file_type: "PRIOR",
    modified: "2026-10-19T08:30:00Z",
    path: partial.name,
    size: 1536,
    ...partial,
  };
}

export function scan(files: H5File[], truncated = false): H5FileList {
  return { files, scanned_dirs: 1, truncated };
}

export function inspection(partial: Partial<H5Inspection> = {}): H5Inspection {
  return {
    datasets: [],
    file_name: "x.h5",
    file_type: "PRIOR",
    prior_models: null,
    root_attributes: {},
    size_bytes: 10,
    source: {},
    truncated: false,
    ...partial,
  };
}
