import createClient from "openapi-fetch";
import type { paths } from "./schema";
const api = createClient<paths>({ baseUrl: "/" });
export async function f() {
  const { data: d1 } = await api.GET("/api/projects/{pid}/arrays/{name}", { params: { path: { pid: "a", name: "b" } } });
  const b: ArrayBuffer | undefined = d1; // plain call: data is typed string, so this must be a type error
  const { data: d2 } = await api.GET("/api/projects/{pid}/arrays/{name}", { params: { path: { pid: "a", name: "b" } }, parseAs: "arrayBuffer" });
  const bad: string | undefined = d2; // with parseAs arrayBuffer: data is ArrayBuffer, so this must be a type error
  return [b, bad];
}
