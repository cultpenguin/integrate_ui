// The profile along a drawn polyline (docs/design/explore-profile.md §8): `POST /api/project/explore/profile` with a JSON
// body, answered with float32 bytes plus the `X-Array-Meta` header that `parseProfile` (viz) decodes and validates. A
// POST because the polyline (up to 200 vertices) does not fit a query string. `n = 0` (no sounding within the buffer) is
// a normal answer, not an error.
import type { components } from "../api/generated/schema";
import { ArrayError } from "../viz";
import { parseProfile, type Profile, type ProfileArray } from "./profileShim";

export type ProfileRequest = components["schemas"]["ProfileRequest"];

export const PROFILE_URL = "/api/project/explore/profile";
/** Same cap as the other array routes (20,000 soundings x 1,000 layers stays far below it). */
const MAX_PROFILE_BYTES = 256 * 1024 * 1024;

export function profileRequest(path: string, profile: Profile, model: number, stat: string, classId?: number): ProfileRequest {
  return {
    path,
    model,
    stat,
    ...(classId === undefined ? {} : { class_id: classId }),
    polyline: profile.polyline.map(([x, y]) => [x, y] as [number, number]),
    buffer: profile.buffer,
  };
}

export async function fetchProfile(request: ProfileRequest, signal?: AbortSignal): Promise<ProfileArray> {
  let response: Response;
  try {
    response = await globalThis.fetch(PROFILE_URL, {
      method: "POST",
      signal,
      cache: "no-store",
      headers: { "Content-Type": "application/json", Accept: "application/octet-stream" },
      body: JSON.stringify(request),
    });
  } catch (e) {
    throw e instanceof DOMException && e.name === "AbortError" ? new ArrayError("aborted") : new ArrayError("network");
  }
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined);
    throw new ArrayError("status", response.status);
  }
  const header = response.headers.get("X-Array-Meta");
  if (header === null) throw new ArrayError("meta");
  const declared = Number(response.headers.get("Content-Length") ?? "0");
  if (declared > MAX_PROFILE_BYTES) throw new ArrayError("body");
  let body: ArrayBuffer;
  try {
    body = await response.arrayBuffer();
  } catch (e) {
    throw e instanceof DOMException && e.name === "AbortError" ? new ArrayError("aborted") : new ArrayError("network");
  }
  try {
    return parseProfile(body, header);
  } catch (e) {
    if (e instanceof ArrayError) throw e;
    throw new ArrayError("meta");
  }
}
