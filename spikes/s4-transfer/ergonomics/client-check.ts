import createClient from "openapi-fetch";
import type { paths, components } from "./schema";

const api = createClient<paths>({ baseUrl: "/" });

export async function loadArray(pid: string, name: string) {
  // parseAs: "arrayBuffer" types `data` as ArrayBuffer; the OpenAPI "binary" string would otherwise be `string`.
  const { data, response } = await api.GET("/api/projects/{pid}/arrays/{name}", {
    params: { path: { pid, name } },
    parseAs: "arrayBuffer",
  });
  const meta = JSON.parse(response.headers.get("X-Array-Meta") ?? "{}") as components["schemas"]["ArrayMeta"];
  const buf: ArrayBuffer | undefined = data; // compiles only if data is ArrayBuffer | undefined
  return { meta, view: buf && new Float32Array(buf) };
}
// Without parseAs, the declared type is `string` (format: binary), which is wrong at run time:
export async function loadWrong(pid: string, name: string) {
  const { data } = await api.GET("/api/projects/{pid}/arrays/{name}", { params: { path: { pid, name } } });
  const s: string | undefined = data; // compiles: type says string
  return s;
}
