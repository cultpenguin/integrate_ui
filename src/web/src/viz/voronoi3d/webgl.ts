// WebGL availability and the constant error messages of the 3D view (main bundle: no vtk.js import).

/** `onError("webgl", ...)` when the browser has no WebGL2 (vtk.js needs it). */
export const VORONOI3D_NO_WEBGL = "WebGL2 is not available";
/** `onError("webgl", ...)` when the context was lost; remount the view (new `key`) to redraw from the kept arrays. */
export const VORONOI3D_CONTEXT_LOST = "the WebGL context was lost";
/** `onError("other", ...)` when the faces do not fit in the browser (design §5: use a larger stride). */
export const VORONOI3D_TOO_MANY_FACES = "too many faces to draw";

/** WebGL2 is what vtk.js needs; checked on a throw-away canvas before the 3D chunk is loaded. */
export function hasWebGL2(): boolean {
  try {
    const canvas = globalThis.document.createElement("canvas");
    const gl = canvas.getContext("webgl2");
    if (gl === null || gl === undefined) return false;
    gl.getExtension("WEBGL_lose_context")?.loseContext();
    return true;
  } catch {
    return false;
  }
}
