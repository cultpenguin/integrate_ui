import createClient, { type Client, type Middleware } from "openapi-fetch";
import type { paths } from "./generated/schema";
import { clearToken, getToken, markUnauthorised } from "./token";

// openapi-fetch captures `fetch` when the client is created. Resolving it on every call keeps a
// replaced `globalThis.fetch` (tests, instrumentation) in effect.
const liveFetch = (request: Request): Promise<Response> => globalThis.fetch(request);

function isApiRequest(request: Request): boolean {
  const url = new URL(request.url);
  return url.origin === globalThis.location.origin && url.pathname.startsWith("/api/");
}

/** Add the launch token to a same-origin `/api` request. The token goes in a header only. */
export function applyAuth(request: Request): Request {
  const token = getToken();
  if (token !== null && isApiRequest(request)) {
    request.headers.set("Authorization", `Bearer ${token}`);
  }
  return request;
}

const authMiddleware: Middleware = {
  onRequest({ request }) {
    return applyAuth(request);
  },
  onResponse({ request, response }) {
    if (response.status === 401 && isApiRequest(request)) {
      clearToken();
      markUnauthorised();
    }
    return response;
  },
};

export const api: Client<paths> = createClient<paths>({ baseUrl: "/", fetch: liveFetch });
api.use(authMiddleware);
