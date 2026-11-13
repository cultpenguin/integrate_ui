// Public types of the 3D Voronoi view (docs/design/view-3d.md). No vtk.js import here: this file is part of the
// main bundle, the renderer is a lazy chunk.
import type { components } from "../../api/generated/schema";

/** `X-Array-Meta` of `GET /api/jobs/{id}/voronoi3d` (validated by `parseVoronoi3dMeta`). */
export type Voronoi3dMeta = components["schemas"]["Voronoi3dMeta"];

/** Float storage of the columns: float32 from the wire (`decodeVoronoi3d`); the builders also take float64 (the golden test). */
export type Voronoi3dFloats = Float32Array | Float64Array;

/**
 * The library's Voronoi columns (`ig.post_to_voronoi_columns`) as decoded from the wire. Coordinates are float32
 * relative to `meta.origin` (x, y: `origin[0:2]`; elevation: `origin[2]`). Column c has the cell polygon
 * `polyXy[2 * polyOffset[c] .. 2 * polyOffset[c + 1]]` (counter-clockwise seen from above, convex, at least 3
 * vertices) and the values `values[c * n_layers .. (c + 1) * n_layers]` (NaN: no cell). `sounding[c]` is the index of
 * its sounding in the file (the shared selection's `focus`).
 */
export interface Voronoi3dData {
  meta: Voronoi3dMeta;
  xy: Voronoi3dFloats;
  elevation: Voronoi3dFloats;
  polyOffset: Uint32Array;
  polyXy: Voronoi3dFloats;
  values: Voronoi3dFloats;
  sounding: Uint32Array;
  /**
   * The optional 7th block (design §0, §3.1): the statistic `meta.uncertainty_stat` (`/M{im}/Entropy`, `LogStd` or
   * `Std`) of exactly the cells of `values` (same index `c * n_layers + k`; NaN: no uncertainty). `decodeVoronoi3d`
   * always sets it: `null` when the job sent no block. Optional only so that arrays built without it (tests, older
   * callers) still type-check; read it as `data.uncertainty ?? null`.
   */
  uncertainty?: Voronoi3dFloats | null;
}

/** The statistic of the uncertainty block (`meta.uncertainty_stat`, never `auto`). */
export type Voronoi3dUncertaintyStat = "Entropy" | "LogStd" | "Std";

/** The view state of design §7 (shared with a later native pyvistaqt viewer). Field names follow the upstream kwargs. */
export interface Voronoi3dViewState {
  kind: "integrate_ui.voronoi3d_view";
  version: 1;
  /** POST file, relative to the project folder. */
  file: string;
  /** `post_to_voronoi_grid` kwargs; `ii = np.arange(n_total)[::stride]`. */
  grid: {
    im: number;
    key: string;
    stride: number;
    n_total: number;
    iz_step: number;
    z_max: number | null;
    r_max: number;
    /** Present only for the probability of a class (design 3d §7, additive; `version` stays 1). */
    class_id?: number | null;
  };
  /** `plot_voronoi_3d(threshold=)`, value units (never log10), lo <= hi. */
  threshold: [number, number];
  /** `plot_voronoi_3d(opacity_out=)`, 0..1. */
  opacity_out: number;
  /** `plot_voronoi_3d` / `plot_voronoi_slices(z_scale=)`, 1..50. */
  z_scale: number;
  show_volume: boolean;
  /** `plot_voronoi_slices(x=, y=, z=)`: pos when on, else None. Absolute metres; z is the true elevation. */
  slices: {
    x: { on: boolean; pos: number };
    y: { on: boolean; pos: number };
    z: { on: boolean; pos: number };
  };
  /**
   * pyvista order (position, focal point, view up); absolute metres, true elevation: multiply z of position and focal
   * point by z_scale before `plotter.camera_position = ...`. The view up is a direction in the exaggerated scene.
   */
  camera_position?: [[number, number, number], [number, number, number], [number, number, number]];
  /**
   * Design §3.1 / §7: transparency from uncertainty, a display option of the app (NO `plot_voronoi_3d` kwarg).
   * Absent = off; also treated as off when `stat` is not the build's `meta.uncertainty_stat`.
   */
  uncertainty_opacity?: {
    on: boolean;
    /** The dataset `/M{grid.im}/{stat}` the build read (= `meta.uncertainty_stat`). */
    stat: Voronoi3dUncertaintyStat;
    /** [σ_low, σ_high], lo <= hi, in the statistic's own units (LogStd: decades; Std: the model's unit); null iff Entropy. */
    range: [number, number] | null;
    /** 0..1, a multiple of 0.05. */
    strength: number;
  };
}

/** What is under the pointer. `top` / `bottom` are absolute (true) elevations [m] of the layer. */
export interface Voronoi3dHover {
  sounding: number;
  column: number;
  layer: number;
  value: number;
  top: number;
  bottom: number;
  /**
   * Only while transparency from uncertainty is on (§3.1): the cell's stored uncertainty (`meta.uncertainty_stat`
   * units; NaN when the cell has none: drawn opaque, owner decision 2026-11-13) ...
   */
  uncertainty?: number;
  /** ... and the opacity the cell is drawn with in the volume: the quantised level's, or `opacity_out` outside the range. */
  opacity?: number;
}

/** A camera preset; a new `nonce` triggers it again. */
export type Voronoi3dCameraCommand = { preset: "reset" | "top" | "south" | "east" | "iso"; nonce: number };

export type Voronoi3dCamera = NonNullable<Voronoi3dViewState["camera_position"]>;

export interface Voronoi3dViewProps {
  data: Voronoi3dData;
  view: Voronoi3dViewState;
  /** The shared selection's focus (a sounding index of the file), or null. */
  focus: number | null;
  /** A click on a prism or slice face: its column's sounding; null on empty space. */
  onPick?: (sounding: number | null) => void;
  /** Throttled to one call per animation frame. */
  onHover?: (h: Voronoi3dHover | null) => void;
  camera?: Voronoi3dCameraCommand;
  /** At the end of a camera change (drag, wheel, keys, preset), debounced. */
  onCameraChange?: (p: Voronoi3dCamera) => void;
  /** "webgl": no WebGL2 (`VORONOI3D_NO_WEBGL`) or the context was lost (`VORONOI3D_CONTEXT_LOST`); remount to redraw. */
  onError?: (reason: "webgl" | "other", message: string) => void;
  /** Accessible name of the canvas wrapper (design §4: `3D model of {label}`). */
  ariaLabel?: string;
  /** Ids of the visible summary and key hint (design §4). */
  ariaDescribedBy?: string;
}
