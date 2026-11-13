// Fast vertex upload of the 3D view's volume meshes (perf, no visual change).
//
// vtk.js draws cell-coloured polygons by "flattening" them: a JS loop calls a closure per output vertex, copies the
// position, looks up the cell colour and (for the selector) the ids. For the ~10^6 triangles of the uncertainty levels
// that loop is ~115 ms of a ~160 ms re-split (profiled in Chromium, view-3d.md §8). `buildVolume({ flat: true })`
// already emits the flat layout (3 own points per triangle, one cell per triangle), so for those meshes the loop is a
// copy: the positions go to the GPU as they are, the vertex colours are the cell colours repeated with one 32-bit store
// per vertex. The result is the buffer vtk.js would have built (3 position floats and 4 colour bytes per vertex, not
// indexed), so the shaders, the picking and everything after the upload are untouched.
//
// It reaches into vtk.js internals (the OpenGL poly-data mapper's primitives); every precondition is checked and any
// mismatch (other vtk.js version, normals, texture coordinates, a selection pass that already has ids, ...) falls back to
// vtk.js's own createVBO, so the worst case is the old speed, not a different picture. Meshes opt in with `markFlat`.
import BufferObject from "@kitware/vtk.js/Rendering/OpenGL/BufferObject";
import { ObjectType } from "@kitware/vtk.js/Rendering/OpenGL/BufferObject/Constants";
import { Representation } from "@kitware/vtk.js/Rendering/Core/Property/Constants";

/** The vtkPoints of flat meshes (their data is `positions` of `buildVolume({ flat: true })`). */
const flatPoints = new WeakSet<object>();
export function markFlat(points: object): void {
  flatPoints.add(points);
}

interface ArrayLike4 {
  getData(): ArrayLike<number> & { buffer: ArrayBufferLike; byteOffset: number; length: number };
  getNumberOfComponents(): number;
}
interface Options {
  points?: ArrayLike4 & object;
  colors?: ArrayLike4 | null;
  normals?: unknown;
  tcoords?: unknown;
  haveCellScalars?: boolean;
  haveCellNormals?: boolean;
  useTCoordsPerCell?: boolean;
  forceFlatten?: boolean;
  cellOffset?: number;
  vertexOffset?: number;
  customAttributes?: unknown[];
}
interface SelectionMaps {
  points: Int32Array | null;
  cells: Int32Array | null;
}
type CreateVBO = (cells: { getNumberOfCells(): number }, inRep: string, outRep: number, options: Options, maps?: SelectionMaps | null) => number;
interface Cabo {
  createVBO: CreateVBO;
  upload(data: ArrayBufferView, type: unknown): boolean;
  getColorBO(): { setOpenGLRenderWindow(w: unknown): void; upload(d: ArrayBufferView, t: unknown): boolean } | null;
  setColorBO(bo: unknown): boolean;
  getOpenGLRenderWindow(): unknown;
  getIndexBO(): { releaseGraphicsResources(): void } | null;
  setIndexed(v: boolean): boolean;
  setIndexElementType(v: null): boolean;
  setElementCount(n: number): boolean;
  setStride(n: number): boolean;
  setColorBOStride(n: number): boolean;
  setVertexOffset(n: number): boolean;
  setNormalOffset(n: number): boolean;
  setTCoordOffset(n: number): boolean;
  setTCoordComponents(n: number): boolean;
  setColorOffset(n: number): boolean;
  setColorComponents(n: number): boolean;
  setCustomData(v: unknown[]): boolean;
  setCoordShiftAndScale(a: null, b: null): void;
}
interface NodeLike {
  isA?(name: string): boolean;
  get?(): { primitives?: { get?(): { CABO?: Cabo } }[] };
}
interface FactoryLike {
  createNode(dataObject: unknown): NodeLike | null;
}

/** Typed-array class name (robust across realms, unlike instanceof). */
const tag = (a: unknown): string => Object.prototype.toString.call(a).slice(8, -1);

/** One scratch buffer for the vertex colours (the upload copies it, so every mesh can share it). */
let scratchColours = new Uint32Array(0);

function fastCreate(cabo: Cabo, original: CreateVBO): CreateVBO {
  return (cells, inRep, outRep, options, maps = null) => {
    const points = options.points;
    const colors = options.colors;
    if (
      points === undefined ||
      !flatPoints.has(points) ||
      inRep !== "polys" ||
      outRep !== Representation.SURFACE ||
      options.haveCellScalars !== true ||
      colors === null ||
      colors === undefined ||
      colors.getNumberOfComponents() !== 4 ||
      options.normals ||
      options.tcoords ||
      options.haveCellNormals ||
      (options.customAttributes?.some((a) => a) ?? false)
    ) {
      return original(cells, inRep, outRep, options, maps);
    }
    const pos = points.getData() as Float32Array;
    const rgba = colors.getData() as Uint8Array;
    const nTri = rgba.length / 4;
    const nVert = 3 * nTri;
    if (
      tag(pos) !== "Float32Array" ||
      tag(rgba) !== "Uint8Array" ||
      pos.length !== 3 * nVert ||
      rgba.byteOffset % 4 !== 0 ||
      cells.getNumberOfCells() !== nTri ||
      (options.cellOffset ?? 0) !== 0 ||
      (options.vertexOffset ?? 0) !== 0 ||
      (maps !== null && (maps.points !== null || maps.cells !== null))
    ) {
      return original(cells, inRep, outRep, options, maps);
    }
    const rgba32 = new Uint32Array(rgba.buffer, rgba.byteOffset, nTri);
    if (scratchColours.length < nVert) scratchColours = new Uint32Array(Math.max(nVert, Math.floor(scratchColours.length * 1.5)));
    const vc = scratchColours;
    for (let t = 0, v = 0; t < nTri; t++, v += 3) {
      const c = rgba32[t] as number;
      vc[v] = c;
      vc[v + 1] = c;
      vc[v + 2] = c;
    }
    if (maps !== null) {
      // the selector's capture (cell picking): WebGL primitive -> point / cell ids, as vtk.js fills them
      const pointIds = new Int32Array(nVert);
      const cellIds = new Int32Array(nVert);
      for (let t = 0, v = 0; t < nTri; t++, v += 3) {
        pointIds[v] = v;
        pointIds[v + 1] = v + 1;
        pointIds[v + 2] = v + 2;
        cellIds[v] = t;
        cellIds[v + 1] = t;
        cellIds[v + 2] = t;
      }
      maps.points = pointIds;
      maps.cells = cellIds;
    }
    cabo.getIndexBO()?.releaseGraphicsResources();
    cabo.setIndexed(false);
    cabo.setIndexElementType(null);
    cabo.setVertexOffset(0);
    cabo.setNormalOffset(0);
    cabo.setTCoordOffset(0);
    cabo.setTCoordComponents(0);
    cabo.setColorOffset(0);
    cabo.setColorComponents(4);
    cabo.setCustomData([]);
    cabo.setStride(12);
    cabo.setCoordShiftAndScale(null, null);
    let colorBO = cabo.getColorBO() ?? null;
    if (colorBO === null) {
      colorBO = BufferObject.newInstance() as unknown as NonNullable<ReturnType<Cabo["getColorBO"]>>;
      cabo.setColorBO(colorBO);
    }
    colorBO.setOpenGLRenderWindow(cabo.getOpenGLRenderWindow());
    cabo.setColorBOStride(4);
    cabo.setElementCount(nVert);
    cabo.upload(pos, ObjectType.ARRAY_BUFFER);
    colorBO.upload(vc.subarray(0, nVert), ObjectType.ARRAY_BUFFER);
    return nTri;
  };
}

/**
 * Makes every poly-data mapper node the factory creates upload `markFlat` meshes the fast way. Call once per render
 * window, before its first render. Does nothing (no error) when the vtk.js internals are not as expected.
 */
export function installFastUpload(glWindow: unknown): void {
  try {
    const model = (glWindow as { get(): { myFactory?: FactoryLike | null } }).get();
    const factory = model.myFactory;
    if (factory === undefined || factory === null) return;
    // the factory is a frozen API object and every node keeps a reference to it: wrap it and hand the wrapper to the nodes
    const wrapper = Object.create(factory) as FactoryLike;
    const createNode = (dataObject: unknown): NodeLike | null => {
      const node = factory.createNode(dataObject);
      if (node === null) return node;
      (node as { setMyFactory?(f: unknown): void }).setMyFactory?.(wrapper);
      try {
        if (node.isA?.("vtkOpenGLPolyDataMapper") === true) {
          for (const helper of node.get?.().primitives ?? []) {
            const hm = helper.get?.();
            const cabo = hm?.CABO;
            if (hm === undefined || cabo === undefined || typeof cabo.createVBO !== "function") continue;
            // the helper and the buffer object are frozen API objects; the helper reads `model.CABO` on every call
            const w = Object.create(cabo) as Cabo;
            Object.defineProperty(w, "createVBO", { value: fastCreate(cabo, cabo.createVBO.bind(cabo)) });
            hm.CABO = w;
          }
        }
      } catch {
        // internals differ: keep vtk.js's own path
      }
      return node;
    };
    Object.defineProperty(wrapper, "createNode", { value: createNode });
    model.myFactory = wrapper;
  } catch {
    // internals differ: keep vtk.js's own path
  }
}
