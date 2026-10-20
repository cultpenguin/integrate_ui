import createClient, { type Client } from "openapi-fetch";
import type { paths } from "./generated/schema";

// openapi-fetch captures `fetch` when the client is created. Resolving it on every call keeps a
// replaced `globalThis.fetch` (tests, instrumentation) in effect.
const liveFetch = (request: Request): Promise<Response> => globalThis.fetch(request);

export const api: Client<paths> = createClient<paths>({ baseUrl: "/", fetch: liveFetch });
