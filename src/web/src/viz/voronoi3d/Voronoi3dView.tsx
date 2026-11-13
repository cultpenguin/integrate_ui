// The 3D Voronoi view (design view-3d.md §2-§4). This component is in the main bundle; vtk.js and the scene are a
// separate chunk loaded with a dynamic import() on first mount. It keeps no selection of its own: `focus` comes from
// the shared selection and picks go out through `onPick` (rule 6).
import { useEffect, useRef, useState, type KeyboardEvent, type ReactElement } from "react";
import { useThemeVersion } from "../tokens";
import "../viz.css";
import type { Voronoi3dViewProps } from "./types";
import { activeUncertaintyOpacity } from "./uncertainty";
import { hasWebGL2, VORONOI3D_NO_WEBGL } from "./webgl";
import type { Voronoi3dScene } from "./vtkScene";

/** The key hint of the canvas wrapper (design §4): show it as visible text and point `ariaDescribedBy` at it. */
export const VORONOI3D_KEY_HINT =
  "Keys: arrows orbit (Shift: 15°), + and - zoom, 0 resets the camera, T top, S from south, E from east, I isometric, " +
  "F centres on the focused sounding, Enter focuses the sounding at the centre, [ and ] step to the previous or next sounding.";

const ORBIT_DEG = 5;
const ORBIT_FAST_DEG = 15;
const ZOOM = 1.2;

export function Voronoi3dView(props: Voronoi3dViewProps): ReactElement {
  const { data, view, focus, camera, ariaLabel, ariaDescribedBy } = props;
  const hostRef = useRef<HTMLDivElement>(null);
  const overlayRef = useRef<HTMLCanvasElement>(null);
  const sceneRef = useRef<Voronoi3dScene | null>(null);
  const latest = useRef(props);
  latest.current = props;
  const nonce = useRef(camera?.nonce);
  const [status, setStatus] = useState<"loading" | "ready" | "failed">("loading");
  const theme = useThemeVersion();
  const faded = activeUncertaintyOpacity(data, view);

  useEffect(() => {
    const host = hostRef.current;
    const overlay = overlayRef.current;
    if (host === null || overlay === null) return;
    if (!hasWebGL2()) {
      setStatus("failed");
      latest.current.onError?.("webgl", VORONOI3D_NO_WEBGL);
      return;
    }
    let cancelled = false;
    let scene: Voronoi3dScene | null = null;
    let observer: ResizeObserver | null = null;
    setStatus("loading");
    import("./vtkScene")
      .then(({ Voronoi3dScene }) => {
        if (cancelled) return;
        scene = new Voronoi3dScene(host, overlay, data, {
          onPick: (s) => latest.current.onPick?.(s),
          onHover: (h) => latest.current.onHover?.(h),
          onCameraChange: (p) => latest.current.onCameraChange?.(p),
          onError: (reason, message) => latest.current.onError?.(reason, message),
        });
        sceneRef.current = scene;
        scene.resize();
        scene.setView(latest.current.view);
        scene.setFocus(latest.current.focus);
        if (typeof ResizeObserver === "function") {
          observer = new ResizeObserver(() => scene?.resize());
          observer.observe(host);
        }
        setStatus("ready");
      })
      .catch((e: unknown) => {
        if (cancelled) return;
        setStatus("failed");
        latest.current.onError?.("other", e instanceof Error ? e.message : String(e));
      });
    return () => {
      cancelled = true;
      observer?.disconnect();
      scene?.dispose();
      sceneRef.current = null;
    };
  }, [data]);

  useEffect(() => sceneRef.current?.setView(view), [view]);
  useEffect(() => sceneRef.current?.setFocus(focus), [focus]);
  useEffect(() => {
    if (camera === undefined || camera.nonce === nonce.current) return;
    nonce.current = camera.nonce;
    sceneRef.current?.camera(camera);
  }, [camera]);
  useEffect(() => {
    if (theme > 0) sceneRef.current?.applyTokens();
  }, [theme]);

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>): void => {
    const scene = sceneRef.current;
    if (scene === null || e.ctrlKey || e.metaKey || e.altKey) return;
    const step = e.shiftKey ? ORBIT_FAST_DEG : ORBIT_DEG;
    const pick = (s: number | null): void => {
      if (s !== null) latest.current.onPick?.(s);
    };
    switch (e.key) {
      case "ArrowLeft":
        scene.orbit(-step, 0);
        break;
      case "ArrowRight":
        scene.orbit(step, 0);
        break;
      case "ArrowUp":
        scene.orbit(0, step);
        break;
      case "ArrowDown":
        scene.orbit(0, -step);
        break;
      case "+":
      case "=":
        scene.zoom(ZOOM);
        break;
      case "-":
      case "_":
        scene.zoom(1 / ZOOM);
        break;
      case "0":
        scene.camera({ preset: "reset", nonce: 0 });
        break;
      case "t":
      case "T":
        scene.camera({ preset: "top", nonce: 0 });
        break;
      case "s":
      case "S":
        scene.camera({ preset: "south", nonce: 0 });
        break;
      case "e":
      case "E":
        scene.camera({ preset: "east", nonce: 0 });
        break;
      case "i":
      case "I":
        scene.camera({ preset: "iso", nonce: 0 });
        break;
      case "f":
      case "F":
        scene.centreOnFocus();
        break;
      case "Enter":
        void scene.soundingAtCentre().then(pick);
        break;
      case "[":
        pick(scene.stepSounding(latest.current.focus, -1));
        break;
      case "]":
        pick(scene.stepSounding(latest.current.focus, 1));
        break;
      default:
        return;
    }
    e.preventDefault();
  };

  return (
    <div
      className="viz-wrapper viz3d"
      tabIndex={0}
      role="group"
      aria-roledescription="3D view"
      aria-label={ariaLabel ?? "3D model"}
      aria-describedby={ariaDescribedBy}
      aria-busy={status === "loading"}
      onKeyDown={onKeyDown}
    >
      <div ref={hostRef} className="viz3d__host" />
      <canvas ref={overlayRef} className="viz3d__overlay" aria-hidden="true" />
      <div className="viz3d__badges" aria-hidden="true">
        <span className="viz3d__badge">Vertical exaggeration {view.z_scale}×</span>
        {faded !== null ? <span className="viz3d__badge">Faded by {faded.stat} (app option)</span> : null}
      </div>
      {status === "loading" ? (
        <p className="hint viz3d__loading" role="status">
          Loading the 3D view...
        </p>
      ) : null}
    </div>
  );
}
