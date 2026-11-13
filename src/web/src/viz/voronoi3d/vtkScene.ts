// The vtk.js scene of the 3D view (lazy chunk: imported only through a dynamic import() in Voronoi3dView.tsx).
//
// Actors (all scaled [1, 1, z_scale] around the origin-relative coordinates, as pyvista's `set_scale`):
// inside (opaque), outside (opacity_out; not pickable; hidden at 0; vtk.js order-independent translucency), while
// "Transparency from uncertainty" is on (design §3.1, an app option) one actor per uncertainty level j = 1..K-1 at
// opacity 1 - s j / (K - 1) (level 0 is the inside actor; translucent levels are pickable like the inside actor, a
// level at opacity 0 is hidden and not pickable; a strength change only sets these opacities), one
// opaque actor per active slice (polygon offset towards the camera so it does not z-fight with prism faces) and the
// bounding-box outline. Cell colours are direct RGB cell scalars, exactly `meta.lut`. The focused column, the hovered
// prism and the axis triad are drawn on a 2D canvas over the WebGL canvas after every render (never depth tested), in
// token colours. Picking uses vtk.js's hardware selector: one capture of the whole viewport per still camera, then
// every hover / click reads it.
import "@kitware/vtk.js/Rendering/OpenGL/Actor";
import "@kitware/vtk.js/Rendering/OpenGL/Camera";
import "@kitware/vtk.js/Rendering/OpenGL/PolyDataMapper";
import "@kitware/vtk.js/Rendering/OpenGL/Renderer";
import vtkDataArray from "@kitware/vtk.js/Common/Core/DataArray";
import { FieldAssociations } from "@kitware/vtk.js/Common/DataModel/DataSet/Constants";
import vtkPolyData from "@kitware/vtk.js/Common/DataModel/PolyData";
import vtkInteractorStyleManipulator from "@kitware/vtk.js/Interaction/Style/InteractorStyleManipulator";
import vtkGestureCameraManipulator from "@kitware/vtk.js/Interaction/Manipulators/GestureCameraManipulator";
import vtkMouseCameraTrackballPanManipulator from "@kitware/vtk.js/Interaction/Manipulators/MouseCameraTrackballPanManipulator";
import vtkMouseCameraTrackballRotateManipulator from "@kitware/vtk.js/Interaction/Manipulators/MouseCameraTrackballRotateManipulator";
import vtkMouseCameraTrackballZoomManipulator from "@kitware/vtk.js/Interaction/Manipulators/MouseCameraTrackballZoomManipulator";
import vtkActor from "@kitware/vtk.js/Rendering/Core/Actor";
import vtkMapper from "@kitware/vtk.js/Rendering/Core/Mapper";
import vtkRenderWindow from "@kitware/vtk.js/Rendering/Core/RenderWindow";
import vtkRenderWindowInteractor from "@kitware/vtk.js/Rendering/Core/RenderWindowInteractor";
import vtkRenderer from "@kitware/vtk.js/Rendering/Core/Renderer";
import vtkOpenGLRenderWindow from "@kitware/vtk.js/Rendering/OpenGL/RenderWindow";
import { parseCssColour, readTokens, type VizTokens } from "../tokens";
import { buildTopology, buildVolume, columnExtent, VolumeTooLargeError, type FlatBuffers, type Voronoi3dMesh, type Voronoi3dTopology } from "./geometry";
import { installFastUpload, markFlat } from "./vtkFastUpload";
import { activeUncertaintyOpacity, cellDrawnOpacity, hoveredCellDrawn, UNCERTAINTY_LEVELS, uncertaintyLevelOpacity, uncertaintyLevels } from "./uncertainty";
import { stepBuiltSounding } from "./navigation";
import { sliceColumns, type SliceAxis } from "./slices";
import type { Voronoi3dCamera, Voronoi3dCameraCommand, Voronoi3dData, Voronoi3dHover, Voronoi3dViewState } from "./types";

import { VORONOI3D_CONTEXT_LOST, VORONOI3D_TOO_MANY_FACES } from "./webgl";

export interface SceneCallbacks {
  onPick(sounding: number | null): void;
  onHover(h: Voronoi3dHover | null): void;
  onCameraChange(p: Voronoi3dCamera): void;
  onError(reason: "webgl" | "other", message: string): void;
}

type Vec3 = [number, number, number];
/** "inside" is uncertainty level 0 (and the whole inside group while the option is off); `level{j}` are levels 1..K-1. */
type Part = "inside" | "outside" | SliceAxis | `level${number}`;
const levelPart = (j: number): Part => (j === 0 ? "inside" : `level${j}`);
/** A picked cell: column, layer and where it was drawn (a slice, or the volume: inside levels / outside). */
type Hit = [number, number, "volume" | SliceAxis];
const hitSource = (part: Part): "volume" | SliceAxis => (part === "x" || part === "y" || part === "z" ? part : "volume");

/** The few vtk.js members used here that the typings do not declare. */
interface SelectorLike {
  setFieldAssociation(a: number): boolean;
  setCaptureZValues(c: boolean): boolean;
  getSourceDataAsync(r: vtkRenderer): Promise<false | { generateSelection(x1: number, y1: number, x2: number, y2: number): { getProperties(): { prop?: unknown; attributeID?: number } }[] }>;
  delete(): void;
}
interface ApiWindowExtra {
  createSelector(): SelectorLike;
}

const CAMERA_DEBOUNCE_MS = 300;
const thresholdKey = (t: readonly [number, number]): string => `${t[0]},${t[1]}`;
const CLICK_PX = 4;

const rgb01 = (css: string): Vec3 => {
  const c = parseCssColour(css) ?? [128, 128, 128];
  return [c[0] / 255, c[1] / 255, c[2] / 255];
};

interface PartState {
  actor: vtkActor;
  mapper: vtkMapper;
  mesh: Voronoi3dMesh | null;
}

export class Voronoi3dScene {
  private readonly renderWindow: vtkRenderWindow;
  private readonly glWindow: vtkOpenGLRenderWindow;
  private readonly renderer: vtkRenderer;
  private readonly interactor: vtkRenderWindowInteractor;
  private readonly selector: SelectorLike;
  private readonly parts = new Map<Part, PartState>();
  private readonly outline: vtkActor;
  private readonly topo: Voronoi3dTopology;
  private readonly columnOfSounding = new Map<number, number>();
  private readonly overlayCtx: CanvasRenderingContext2D | null;
  private tokens: VizTokens = readTokens();
  private view: Voronoi3dViewState | null = null;
  private applied: Voronoi3dViewState | null = null;
  private frame = 0;
  private outsideTimer: ReturnType<typeof setTimeout> | null = null;
  private cameraTimer: ReturnType<typeof setTimeout> | null = null;
  private hoverFrame = 0;
  private hoverAt: [number, number] | null = null;
  private hoverCell: Hit | null = null;
  private focusColumn = -1;
  private pickCache: Awaited<ReturnType<SelectorLike["getSourceDataAsync"]>> | null = null;
  private pickPending: Promise<void> | null = null;
  private pickGeneration = 0;
  private down: [number, number] | null = null;
  private zScale = 10;
  private insideFor = "";
  /** Strength the level opacities were last set for (NaN: not yet). */
  private levelStrength = Number.NaN;
  private outsideFor = "";
  /** Triangle buffers of the inside groups (level j at index j), reused by every rebuild (`buildVolume` `recycle`). */
  private readonly levelBuffers: (FlatBuffers | undefined)[] = [];
  private disposed = false;
  private readonly cleanups: (() => void)[] = [];

  constructor(
    private readonly container: HTMLElement,
    private readonly overlay: HTMLCanvasElement,
    private readonly data: Voronoi3dData,
    private readonly cb: SceneCallbacks,
  ) {
    this.topo = buildTopology(data);
    data.sounding.forEach((s, c) => this.columnOfSounding.set(s, c));
    this.overlayCtx = overlay.getContext("2d");

    this.renderWindow = vtkRenderWindow.newInstance();
    this.renderer = vtkRenderer.newInstance();
    this.renderWindow.addRenderer(this.renderer);
    this.glWindow = vtkOpenGLRenderWindow.newInstance();
    installFastUpload(this.glWindow);
    this.renderWindow.addView(this.glWindow);
    this.glWindow.setContainer(container);
    const canvas = this.glWindow.getCanvas();
    if (canvas !== null) {
      canvas.style.display = "block";
      canvas.style.width = "100%";
      canvas.style.height = "100%";
      const lost = (e: Event): void => {
        e.preventDefault();
        if (!this.disposed) this.cb.onError("webgl", VORONOI3D_CONTEXT_LOST);
      };
      canvas.addEventListener("webglcontextlost", lost);
      this.cleanups.push(() => canvas.removeEventListener("webglcontextlost", lost));
    }

    this.interactor = vtkRenderWindowInteractor.newInstance();
    const style = vtkInteractorStyleManipulator.newInstance();
    // drag: orbit; Shift+drag or right drag: pan; wheel / pinch: zoom (design §3)
    // turntable: the vertical stays vertical (worldUpVec), rotation about the focal point (set at each interaction start)
    style.addMouseManipulator(vtkMouseCameraTrackballRotateManipulator.newInstance({ button: 1, useWorldUpVec: true, worldUpVec: [0, 0, 1] }));
    style.addMouseManipulator(vtkMouseCameraTrackballPanManipulator.newInstance({ button: 1, shift: true }));
    style.addMouseManipulator(vtkMouseCameraTrackballPanManipulator.newInstance({ button: 3 }));
    style.addMouseManipulator(vtkMouseCameraTrackballPanManipulator.newInstance({ button: 2 }));
    style.addMouseManipulator(vtkMouseCameraTrackballZoomManipulator.newInstance({ scrollEnabled: true, dragEnabled: false }));
    style.addGestureManipulator(vtkGestureCameraManipulator.newInstance());
    const startSub = style.onStartInteractionEvent(() => {
      const f = this.renderer.getActiveCamera().getFocalPoint();
      style.setCenterOfRotation(f[0], f[1], f[2]);
    });
    this.cleanups.push(() => startSub.unsubscribe());
    this.interactor.setInteractorStyle(style);
    this.interactor.setView(this.glWindow);
    this.interactor.initialize();
    this.interactor.bindEvents(container);
    const sub = this.interactor.onRenderEvent(() => this.drawOverlay());
    this.cleanups.push(() => sub.unsubscribe());

    const selector = (this.glWindow as unknown as ApiWindowExtra).createSelector();
    selector.setFieldAssociation(FieldAssociations.FIELD_ASSOCIATION_CELLS);
    selector.setCaptureZValues(false);
    this.selector = selector;

    for (const part of ["inside", "outside", "x", "y", "z"] as const) this.makePart(part);
    this.outline = this.makeOutline();
    this.applyTokens();

    const cam = this.renderer.getActiveCamera();
    const camSub = cam.onModified(() => this.cameraMoved());
    this.cleanups.push(() => camSub.unsubscribe());

    const listen = <K extends keyof HTMLElementEventMap>(type: K, fn: (e: HTMLElementEventMap[K]) => void): void => {
      container.addEventListener(type, fn);
      this.cleanups.push(() => container.removeEventListener(type, fn));
    };
    listen("pointerdown", (e) => {
      this.down = e.button === 0 ? [e.clientX, e.clientY] : null;
    });
    listen("pointerup", (e) => {
      const d = this.down;
      this.down = null;
      if (d === null || e.button !== 0 || Math.hypot(e.clientX - d[0], e.clientY - d[1]) >= CLICK_PX) return;
      void this.pickClient(e.clientX, e.clientY).then((hit) => {
        if (!this.disposed) this.cb.onPick(hit === null ? null : (this.data.sounding[hit[0]] ?? null));
      });
    });
    listen("pointermove", (e) => {
      if (e.buttons !== 0) return;
      this.hoverAt = [e.clientX, e.clientY];
      if (this.hoverFrame === 0) this.hoverFrame = requestAnimationFrame(() => this.hover());
    });
    listen("pointerleave", () => {
      this.hoverAt = null;
      this.setHover(null);
    });
  }

  // ---- public API -------------------------------------------------------------------------------------------

  /** Applies a view state; rebuilds only what changed, once per animation frame. */
  setView(view: Voronoi3dViewState): void {
    const first = this.view === null;
    this.view = view;
    if (first) {
      this.apply();
      this.initialCamera(view);
      this.render();
      return;
    }
    if (this.frame === 0) this.frame = requestAnimationFrame(() => {
      this.frame = 0;
      this.apply();
      this.render();
    });
  }

  setFocus(sounding: number | null): void {
    this.focusColumn = sounding === null ? -1 : (this.columnOfSounding.get(sounding) ?? -1);
    this.drawOverlay();
  }

  camera(cmd: Voronoi3dCameraCommand): void {
    this.preset(cmd.preset);
  }

  resize(): void {
    const rect = this.container.getBoundingClientRect();
    if (rect.width < 1 || rect.height < 1) return; // hidden tab: keep the last size, draw nothing
    const dpr = globalThis.devicePixelRatio || 1;
    this.glWindow.setSize(Math.floor(rect.width * dpr), Math.floor(rect.height * dpr));
    this.overlay.width = Math.floor(rect.width * dpr);
    this.overlay.height = Math.floor(rect.height * dpr);
    this.invalidatePicks();
    this.render();
  }

  /** Re-reads the design tokens (theme change). */
  applyTokens(): void {
    this.tokens = readTokens();
    this.renderer.setBackground(...rgb01(this.tokens.surface), 1);
    this.outline.getProperty().setColor(...rgb01(this.tokens.textMuted));
    this.render();
  }

  orbit(azimuth: number, elevation: number): void {
    const cam = this.renderer.getActiveCamera();
    cam.azimuth(azimuth);
    cam.elevation(elevation);
    cam.orthogonalizeViewUp();
    this.renderer.resetCameraClippingRange();
    this.render();
  }

  zoom(factor: number): void {
    this.renderer.getActiveCamera().dolly(factor);
    this.renderer.resetCameraClippingRange();
    this.render();
  }

  /** Moves the focal point to the centre of the focused column (direction and distance kept). */
  centreOnFocus(): void {
    const c = this.focusColumn;
    const ext = c < 0 ? null : columnExtent(this.topo, c);
    if (ext === null) return;
    const cam = this.renderer.getActiveCamera();
    const f = cam.getFocalPoint();
    const p = cam.getPosition();
    const target: Vec3 = [this.data.xy[2 * c] as number, this.data.xy[2 * c + 1] as number, ((ext[0] + ext[1]) / 2) * this.zScale];
    cam.setFocalPoint(...target);
    cam.setPosition(target[0] + p[0] - f[0], target[1] + p[1] - f[1], target[2] + p[2] - f[2]);
    this.renderer.resetCameraClippingRange();
    this.render();
  }

  /** The sounding of the column at the centre of the view, or null. */
  async soundingAtCentre(): Promise<number | null> {
    const r = this.container.getBoundingClientRect();
    const hit = await this.pickClient(r.left + r.width / 2, r.top + r.height / 2);
    return hit === null ? null : (this.data.sounding[hit[0]] ?? null);
  }

  /** The built sounding before / after `sounding` in sounding order (wraps at the ends); the first one for null. */
  stepSounding(sounding: number | null, dir: 1 | -1): number | null {
    return stepBuiltSounding(this.data.sounding, sounding, dir);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    if (this.frame !== 0) cancelAnimationFrame(this.frame);
    if (this.hoverFrame !== 0) cancelAnimationFrame(this.hoverFrame);
    if (this.outsideTimer !== null) clearTimeout(this.outsideTimer);
    if (this.cameraTimer !== null) clearTimeout(this.cameraTimer);
    for (const fn of this.cleanups) fn();
    this.interactor.unbindEvents();
    this.interactor.delete();
    this.selector.delete();
    for (const p of this.parts.values()) {
      p.mapper.getInputData()?.delete();
      p.mapper.delete();
      p.actor.delete();
    }
    this.outline.getMapper()?.getInputData()?.delete();
    this.outline.getMapper()?.delete();
    this.outline.delete();
    this.renderer.delete();
    const canvas = this.glWindow.getCanvas();
    const gl = canvas?.getContext("webgl2") ?? null;
    this.glWindow.setContainer(null);
    this.glWindow.delete();
    this.renderWindow.delete();
    gl?.getExtension("WEBGL_lose_context")?.loseContext(); // free the context now, not at garbage collection
  }

  // ---- building ---------------------------------------------------------------------------------------------

  private makePart(part: Part): PartState {
    const mapper = vtkMapper.newInstance();
    mapper.setScalarModeToUseCellData();
    mapper.setColorModeToDirectScalars();
    if (part === "x" || part === "y" || part === "z") {
      mapper.setResolveCoincidentTopologyToPolygonOffset();
      mapper.setRelativeCoincidentTopologyPolygonOffsetParameters(-2, -2);
    }
    const actor = vtkActor.newInstance();
    actor.setMapper(mapper);
    actor.setVisibility(false);
    actor.setPickable(part !== "outside");
    const prop = actor.getProperty();
    prop.setBackfaceCulling(false);
    if (part === "outside") prop.setOpacity(0.05);
    this.renderer.addActor(actor);
    this.parts.set(part, { actor, mapper, mesh: null });
    return this.parts.get(part) as PartState;
  }

  /** The actor of uncertainty level j (made on first use: a view that never fades has no extra actors). */
  private level(j: number): PartState {
    const part = levelPart(j);
    const p = this.parts.get(part);
    if (p !== undefined) return p;
    const made = this.makePart(part);
    made.actor.setScale(1, 1, this.zScale);
    return made;
  }

  private makeOutline(): vtkActor {
    const b = this.relBounds(1);
    const pts = new Float32Array(24);
    for (let i = 0; i < 8; i++) {
      pts[3 * i] = b[i & 1] as number;
      pts[3 * i + 1] = b[2 + ((i >> 1) & 1)] as number;
      pts[3 * i + 2] = b[4 + ((i >> 2) & 1)] as number;
    }
    const edges = [0, 1, 2, 3, 4, 5, 6, 7, 0, 2, 1, 3, 4, 6, 5, 7, 0, 4, 1, 5, 2, 6, 3, 7];
    const lines = new Uint32Array(36);
    for (let e = 0; e < 12; e++) lines.set([2, edges[2 * e] as number, edges[2 * e + 1] as number], 3 * e);
    const pd = vtkPolyData.newInstance();
    pd.getPoints().setData(pts, 3);
    pd.getLines().setData(lines);
    const mapper = vtkMapper.newInstance();
    mapper.setInputData(pd);
    mapper.setScalarVisibility(false);
    const actor = vtkActor.newInstance();
    actor.setMapper(mapper);
    actor.setPickable(false);
    actor.getProperty().setLighting(false);
    this.renderer.addActor(actor);
    return actor;
  }

  private setMesh(part: Part, mesh: Voronoi3dMesh | null): void {
    const p = this.parts.get(part);
    if (p === undefined) return;
    const old = p.mapper.getInputData();
    p.mesh = mesh;
    if (mesh === null || mesh.nPolys === 0) {
      if (p.actor.getVisibility()) this.invalidatePicks();
      p.actor.setVisibility(false);
      return;
    }
    const pd = vtkPolyData.newInstance();
    const points = pd.getPoints();
    points.setData(mesh.positions, 3);
    if (mesh.flat === true) {
      // the whole model's extent, padded: the exact range would be three passes over ~10^6 points on every re-split
      markFlat(points);
      const b = this.relBounds(1);
      for (let i = 0; i < 3; i++) points.setRange({ min: (b[2 * i] as number) - 1, max: (b[2 * i + 1] as number) + 1 }, i);
    }
    pd.getPolys().setData(mesh.polys);
    pd.getCellData().setScalars(vtkDataArray.newInstance({ name: "colour", numberOfComponents: 3, values: mesh.colours }));
    p.mapper.setInputData(pd);
    p.actor.setVisibility(true);
    old?.delete();
    this.invalidatePicks();
  }

  private apply(): void {
    const v = this.view;
    if (v === null || this.disposed) return;
    const prev = this.applied;
    this.applied = v;
    if (prev === null || prev.z_scale !== v.z_scale) {
      this.zScale = v.z_scale;
      for (const p of this.parts.values()) p.actor.setScale(1, 1, v.z_scale);
      this.outline.setScale(1, 1, v.z_scale);
      this.renderer.resetCameraClippingRange();
      this.invalidatePicks();
    }
    const key = thresholdKey(v.threshold);
    // the inside groups depend on the threshold and, while the option fades anything, on its statistic and range
    // (and on strength > 0); a strength change between non-zero values only sets the level opacities
    const fade = activeUncertaintyOpacity(this.data, v);
    const strength = fade?.strength ?? 0;
    const insideKey = fade !== null && strength > 0 ? `${key}|${fade.stat}|${fade.range === null ? "" : `${fade.range[0]},${fade.range[1]}`}` : key;
    const inside = this.parts.get("inside");
    const outside = this.parts.get("outside");
    if (inside === undefined || outside === undefined) return;
    if (!v.show_volume) {
      for (let j = 0; j < UNCERTAINTY_LEVELS; j++) this.parts.get(levelPart(j))?.actor.setVisibility(false);
      outside.actor.setVisibility(false);
      if (this.outsideTimer !== null) clearTimeout(this.outsideTimer);
      this.outsideTimer = null;
    } else {
      if (this.insideFor !== insideKey) this.buildInside(v, insideKey);
      this.showLevels(strength);
      outside.actor.getProperty().setOpacity(v.opacity_out);
      if (v.opacity_out <= 0) outside.actor.setVisibility(false);
      else if (this.outsideFor !== key) this.scheduleOutside(key);
      else outside.actor.setVisibility((outside.mesh?.nPolys ?? 0) > 0);
    }
    for (const axis of ["x", "y", "z"] as const) {
      const s = v.slices[axis];
      const was = prev?.slices[axis];
      if (!s.on) {
        this.parts.get(axis)?.actor.setVisibility(false);
        continue;
      }
      if (was === undefined || !was.on || was.pos !== s.pos || this.parts.get(axis)?.mesh == null) this.setMesh(axis, sliceColumns(this.data, axis, s.pos, this.topo));
      else this.parts.get(axis)?.actor.setVisibility((this.parts.get(axis)?.mesh?.nPolys ?? 0) > 0);
    }
    // a hovered cell that is no longer drawn where it was picked (its level hidden at strength 1, the outside group at
    // opacity 0, the volume or its slice off, its slice moved) clears the readout; the next pointer move picks anew.
    // Otherwise its drawn opacity (and whether the readout carries it) follows the uncertainty / threshold fields.
    const hc = this.hoverCell;
    if (prev !== null && hc !== null) {
      const src = hc[2];
      const moved = src !== "volume" && prev.slices[src].pos !== v.slices[src].pos;
      if (moved || !hoveredCellDrawn(this.data, v, hc[0] * this.topo.nz + hc[1], src, UNCERTAINTY_LEVELS)) this.setHover(null);
      else if (prev.uncertainty_opacity !== v.uncertainty_opacity || prev.threshold !== v.threshold || prev.opacity_out !== v.opacity_out) this.emitHover();
    }
  }

  private buildInside(v: Voronoi3dViewState, key: string): void {
    this.insideFor = key; // also on failure: the same threshold is not tried again
    try {
      const levels = uncertaintyLevels(this.data, v, UNCERTAINTY_LEVELS);
      const vol = buildVolume(this.data, v.threshold, { topology: this.topo, outside: false, levels, nLevels: UNCERTAINTY_LEVELS, flat: true, recycle: this.levelBuffers });
      this.setMesh("inside", vol.inside);
      for (let j = 1; j < UNCERTAINTY_LEVELS; j++) {
        const mesh = vol.levels[j];
        if (mesh !== undefined && mesh.nPolys > 0) this.level(j);
        if (this.parts.has(levelPart(j))) this.setMesh(levelPart(j), mesh ?? null);
      }
    } catch (e) {
      for (let j = 0; j < UNCERTAINTY_LEVELS; j++) if (this.parts.has(levelPart(j))) this.setMesh(levelPart(j), null);
      this.buildFailed(e);
    }
    this.levelStrength = Number.NaN;
  }

  /** Visibility, opacity and pickability of the level actors (level 0 = inside: opaque). Opacity 0: hidden, not pickable. */
  private showLevels(strength: number): void {
    const changed = strength !== this.levelStrength;
    this.levelStrength = strength;
    for (let j = 0; j < UNCERTAINTY_LEVELS; j++) {
      const p = this.parts.get(levelPart(j));
      if (p === undefined) continue;
      const alpha = j === 0 ? 1 : uncertaintyLevelOpacity(j, strength, UNCERTAINTY_LEVELS);
      const drawn = alpha > 0 && (p.mesh?.nPolys ?? 0) > 0;
      if (j > 0) p.actor.getProperty().setOpacity(alpha);
      p.actor.setVisibility(drawn);
      p.actor.setPickable(drawn);
    }
    if (changed) this.invalidatePicks();
  }

  /** The transparent group follows a little later, so the opaque one answers a dragged slider first. */
  private scheduleOutside(key: string): void {
    if (this.outsideTimer !== null) clearTimeout(this.outsideTimer);
    this.parts.get("outside")?.actor.setVisibility(false);
    this.outsideTimer = setTimeout(() => {
      this.outsideTimer = null;
      const v = this.view;
      if (this.disposed || v === null || this.frame !== 0 || thresholdKey(v.threshold) !== key) return; // a newer state is on its way
      this.outsideFor = key;
      try {
        this.setMesh("outside", buildVolume(this.data, v.threshold, { topology: this.topo, flat: true }).outside);
        const outside = this.parts.get("outside");
        outside?.actor.getProperty().setOpacity(v.opacity_out);
        outside?.actor.setVisibility(v.show_volume && v.opacity_out > 0 && (outside.mesh?.nPolys ?? 0) > 0);
      } catch (e) {
        this.setMesh("outside", null);
        this.buildFailed(e);
      }
      this.render();
    }, 30);
  }

  private buildFailed(e: unknown): void {
    if (e instanceof VolumeTooLargeError || e instanceof RangeError) this.cb.onError("other", VORONOI3D_TOO_MANY_FACES);
    else this.cb.onError("other", e instanceof Error ? e.message : String(e));
  }

  // ---- camera -----------------------------------------------------------------------------------------------

  /** [xmin, xmax, ymin, ymax, zmin, zmax] origin-relative, z multiplied by `zs`. */
  private relBounds(zs: number): number[] {
    const b = this.data.meta.bounds;
    const o = this.data.meta.origin;
    return [
      (b[0] as number) - (o[0] as number),
      (b[1] as number) - (o[0] as number),
      (b[2] as number) - (o[1] as number),
      (b[3] as number) - (o[1] as number),
      ((b[4] as number) - (o[2] as number)) * zs,
      ((b[5] as number) - (o[2] as number)) * zs,
    ];
  }

  private preset(name: Voronoi3dCameraCommand["preset"]): void {
    const b = this.relBounds(this.zScale);
    const c: Vec3 = [((b[0] as number) + (b[1] as number)) / 2, ((b[2] as number) + (b[3] as number)) / 2, ((b[4] as number) + (b[5] as number)) / 2];
    const dir: Vec3 = name === "top" ? [0, 0, 1] : name === "south" ? [0, -1, 0] : name === "east" ? [1, 0, 0] : [1, 1, 1];
    const up: Vec3 = name === "top" ? [0, 1, 0] : [0, 0, 1];
    const cam = this.renderer.getActiveCamera();
    cam.setFocalPoint(...c);
    cam.setPosition(c[0] + dir[0], c[1] + dir[1], c[2] + dir[2]);
    cam.setViewUp(...up);
    this.renderer.resetCamera(b as [number, number, number, number, number, number]);
    this.renderer.resetCameraClippingRange();
    this.render();
  }

  private initialCamera(v: Voronoi3dViewState): void {
    const cp = v.camera_position;
    if (cp === undefined) {
      this.preset("reset");
      return;
    }
    const o = this.data.meta.origin;
    const toWorld = (p: readonly number[]): Vec3 => [(p[0] as number) - (o[0] as number), (p[1] as number) - (o[1] as number), ((p[2] as number) - (o[2] as number)) * this.zScale];
    const cam = this.renderer.getActiveCamera();
    cam.setFocalPoint(...toWorld(cp[1]));
    cam.setPosition(...toWorld(cp[0]));
    cam.setViewUp(cp[2][0], cp[2][1], cp[2][2]);
    this.renderer.resetCameraClippingRange();
  }

  private cameraMoved(): void {
    this.invalidatePicks();
    if (this.cameraTimer !== null) clearTimeout(this.cameraTimer);
    this.cameraTimer = setTimeout(() => {
      this.cameraTimer = null;
      if (!this.disposed) this.cb.onCameraChange(this.cameraState());
    }, CAMERA_DEBOUNCE_MS);
  }

  /** pyvista order, absolute metres, true elevation (design §7). */
  cameraState(): Voronoi3dCamera {
    const cam = this.renderer.getActiveCamera();
    const o = this.data.meta.origin;
    const abs = (p: readonly number[]): Vec3 => [(p[0] as number) + (o[0] as number), (p[1] as number) + (o[1] as number), (p[2] as number) / this.zScale + (o[2] as number)];
    const up = cam.getViewUp();
    return [abs(cam.getPosition()), abs(cam.getFocalPoint()), [up[0] as number, up[1] as number, up[2] as number]];
  }

  // ---- picking and hover ------------------------------------------------------------------------------------

  private invalidatePicks(): void {
    this.pickCache = null;
    this.pickGeneration++;
  }

  /** (column, layer) under a client position, or null. */
  private async pickClient(clientX: number, clientY: number): Promise<Hit | null> {
    if (this.disposed) return null;
    if (this.pickCache === null) {
      if (this.pickPending === null) {
        const generation = this.pickGeneration;
        this.pickPending = this.selector
          .getSourceDataAsync(this.renderer)
          .then((r) => {
            if (generation === this.pickGeneration) this.pickCache = r; // not when the view changed meanwhile
          })
          .catch(() => undefined)
          .finally(() => {
            this.pickPending = null;
          });
      }
      await this.pickPending;
    }
    const cache = this.pickCache;
    if (cache === null || cache === false || this.disposed) return null;
    const canvas = this.glWindow.getCanvas();
    if (canvas === null) return null;
    const rect = canvas.getBoundingClientRect();
    const [w, h] = this.glWindow.getSize();
    if (rect.width < 1 || rect.height < 1) return null;
    const x = Math.floor((w * (clientX - rect.left)) / rect.width);
    const y = Math.floor(h * (1 - (clientY - rect.top) / rect.height));
    if (x < 0 || y < 0 || x >= w || y >= h) return null;
    const sel = cache.generateSelection(x, y, x, y);
    const props = sel[0]?.getProperties();
    if (props === undefined || props.attributeID === undefined) return null;
    for (const [part, p] of this.parts) {
      if (p.actor !== props.prop || p.mesh === null) continue;
      const id = props.attributeID;
      if (id < 0 || id >= p.mesh.nPolys) return null;
      return [p.mesh.polyColumn[id] as number, p.mesh.polyLayer[id] as number, hitSource(part)];
    }
    return null;
  }

  private hover(): void {
    this.hoverFrame = 0;
    const at = this.hoverAt;
    if (at === null || this.interactor.isAnimating()) return;
    void this.pickClient(at[0], at[1]).then((hit) => {
      if (this.disposed || this.hoverAt !== at) return;
      this.setHover(hit);
    });
  }

  private setHover(hit: Hit | null): void {
    const same = hit === null ? this.hoverCell === null : this.hoverCell !== null && this.hoverCell[0] === hit[0] && this.hoverCell[1] === hit[1] && this.hoverCell[2] === hit[2];
    if (same) return;
    this.hoverCell = hit;
    this.drawOverlay();
    this.emitHover();
  }

  /** Reports the hovered cell; while transparency from uncertainty is on, with its uncertainty and drawn opacity (§3.1). */
  private emitHover(): void {
    const hit = this.hoverCell;
    if (hit === null) {
      this.cb.onHover(null);
      return;
    }
    const [c, k] = hit;
    const z = this.topo.z;
    const e = (this.topo.elevation[c] as number) + (this.data.meta.origin[2] as number);
    const cell = c * this.topo.nz + k;
    const h: Voronoi3dHover = {
      sounding: this.data.sounding[c] as number,
      column: c,
      layer: k,
      value: this.data.values[cell] as number,
      top: e - (z[k] as number),
      bottom: e - (z[k + 1] as number),
    };
    const v = this.view;
    const unc = this.data.uncertainty ?? null;
    if (v !== null && unc !== null && activeUncertaintyOpacity(this.data, v) !== null) {
      h.uncertainty = unc[cell] as number;
      h.opacity = cellDrawnOpacity(this.data, v, cell, UNCERTAINTY_LEVELS);
    }
    this.cb.onHover(h);
  }

  // ---- overlay (focus column, hovered prism, triad) -----------------------------------------------------------

  private render(): void {
    if (this.disposed) return;
    this.interactor.render();
  }

  private drawOverlay(): void {
    const ctx = this.overlayCtx;
    if (ctx === null || this.disposed) return;
    const W = this.overlay.width;
    const H = this.overlay.height;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, W, H);
    if (W < 1 || H < 1) return;
    const dpr = globalThis.devicePixelRatio || 1;
    const aspect = W / H;
    const project = (x: number, y: number, z: number): [number, number] => {
      const p = this.renderer.worldToNormalizedDisplay(x, y, z * this.zScale, aspect);
      return [(p[0] as number) * W, (1 - (p[1] as number)) * H];
    };
    const column = (c: number, k0: number, k1: number, widths: [string, number][]): void => {
      const a = this.data.polyOffset[c] as number;
      const b = this.data.polyOffset[c + 1] as number;
      const e = this.topo.elevation[c] as number;
      const top = e - (this.topo.z[k0] as number);
      const bot = e - (this.topo.z[k1] as number);
      const tp: [number, number][] = [];
      const bp: [number, number][] = [];
      for (let v = a; v < b; v++) {
        const x = this.data.polyXy[2 * v] as number;
        const y = this.data.polyXy[2 * v + 1] as number;
        tp.push(project(x, y, top));
        bp.push(project(x, y, bot));
      }
      ctx.beginPath();
      for (const ring of [tp, bp]) {
        ring.forEach(([x, y], i) => (i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y)));
        ctx.closePath();
      }
      tp.forEach(([x, y], i) => {
        const q = bp[i] as [number, number];
        ctx.moveTo(x, y);
        ctx.lineTo(q[0], q[1]);
      });
      for (const [colour, width] of widths) {
        ctx.strokeStyle = colour;
        ctx.lineWidth = width * dpr;
        ctx.stroke();
      }
    };
    ctx.lineJoin = "round";
    const hc = this.hoverCell;
    if (hc !== null) column(hc[0], hc[1], hc[1] + 1, [[this.tokens.text, 1]]);
    const fc = this.focusColumn;
    const k0 = fc < 0 ? -1 : (this.topo.firstLayer[fc] ?? -1);
    const k1 = fc < 0 ? -1 : (this.topo.lastLayer[fc] ?? -1);
    if (k0 >= 0 && k1 >= 0) column(fc, k0, k1 + 1, [[this.tokens.surface, 3], [this.tokens.text, 1.5]]);
    this.drawTriad(ctx, W, H, dpr, aspect);
  }

  /** E, N, Up arrows in the bottom-left corner, foreshortened as the camera sees them. */
  private drawTriad(ctx: CanvasRenderingContext2D, W: number, H: number, dpr: number, aspect: number): void {
    const cam = this.renderer.getActiveCamera();
    const f = cam.getFocalPoint();
    const up = cam.getViewUp();
    const d = cam.getDistance() * 0.05;
    const proj = (x: number, y: number, z: number): [number, number] => {
      const p = this.renderer.worldToNormalizedDisplay(x, y, z, aspect);
      return [(p[0] as number) * W, (1 - (p[1] as number)) * H];
    };
    const p0 = proj(f[0], f[1], f[2]);
    const ref = proj(f[0] + up[0] * d, f[1] + up[1] * d, f[2] + up[2] * d);
    const refLen = Math.hypot(ref[0] - p0[0], ref[1] - p0[1]);
    if (!(refLen > 0)) return;
    const len = 28 * dpr;
    const ox = 36 * dpr;
    const oy = H - 36 * dpr;
    ctx.font = `${Math.round(this.tokens.fontSizePx * dpr)}px ${this.tokens.font}`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    const axes: [string, Vec3][] = [
      ["E", [d, 0, 0]],
      ["N", [0, d, 0]],
      ["Up", [0, 0, d]],
    ];
    for (const [label, v] of axes) {
      const q = proj(f[0] + v[0], f[1] + v[1], f[2] + v[2]);
      const dx = ((q[0] - p0[0]) / refLen) * len;
      const dy = ((q[1] - p0[1]) / refLen) * len;
      for (const [colour, width] of [[this.tokens.surface, 3], [this.tokens.text, 1.5]] as const) {
        ctx.strokeStyle = colour;
        ctx.lineWidth = width * dpr;
        ctx.beginPath();
        ctx.moveTo(ox, oy);
        ctx.lineTo(ox + dx, oy + dy);
        ctx.stroke();
      }
      const n = Math.hypot(dx, dy) || 1;
      const lx = ox + dx + (dx / n) * 9 * dpr;
      const ly = oy + dy + (dy / n) * 9 * dpr;
      ctx.lineWidth = 3 * dpr;
      ctx.strokeStyle = this.tokens.surface;
      ctx.strokeText(label, lx, ly);
      ctx.fillStyle = this.tokens.text;
      ctx.fillText(label, lx, ly);
    }
  }
}
