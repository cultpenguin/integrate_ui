// Real-browser frame budgets of the 3D tab's "Transparency from uncertainty" (docs/design/view-3d.md §8: toggling the
// option, moving Solid below / Faded above and Strength "< 100 ms to the next frame at the suggested stride (software
// WebGL included)"; AGENT.md §6: interaction < 100 ms). Owner: qa. Playwright project `perf` (not run by CI).
//
// The model: make_view3d_project.py --perf NX NY NZ (default 40 40 64: viz-dev's `hexModel` of geometry.test.ts,
// 1600 hexagonal columns, about 70 k finite layer cells), built by the real voronoi3d job at the server's suggested
// stride (1 here), drawn by the real vtk.js scene in Chromium.
//
// One sample: the change is made as a user makes it (the native value setter + `input` for a slider, `click()` for the
// checkbox and the button, a `keydown` on the canvas for an orbit step), then the page waits for the animation
// frame in which the scene drew (a WebGL draw call after the change), forces the GPU to finish that frame (a 1-pixel
// `readPixels`, so a software renderer cannot hide its work in the compositor), and waits for one more animation frame,
// the frame that shows it. Reported per action: `drawn` (change -> drawing done on the GPU) and `next frame` (change
// -> the following frame starts), median and max of the samples after one warm-up; the budget is checked on the
// median `next frame`. Triangles: the TRIANGLES draw calls of that frame, counted by wrapping WebGL2's draw calls
// (OIT draws translucent actors more than once: this is what the GPU rasterises, not the mesh size).
// Where the time goes (medians, ms): `wait` change -> start of the frame that drew (React commit and the wait for the
// frame), `apply` frame start -> first draw call (the scene's re-split of the groups and the vtk.js mesh updates),
// `render` first -> last draw call (vtk.js builds and uploads the vertex buffers of changed meshes here; `upload` is the
// part spent in bufferData / bufferSubData), `gpu` last draw call -> the GPU finished.
// Camera rotation: a left-button drag over the canvas for 2 s (pointer events every 16 ms); the frame time is the
// interval between consecutive animation frames that drew.
//
// The test runs only when QA_PERF_GL names the renderer (a plain run of all projects skips it: it takes a minute and
// the budgets are missed today). QA_PERF_GL=swiftshader (Playwright's headless Chromium, software WebGL as on a CI
// runner) | nvidia (ANGLE on EGL with NVIDIA's EGL vendor library) | intel (ANGLE on GL, Mesa). Model size: QA_PERF_GRID="NX NY NZ". Run from the project root after
// `npm --prefix src/web run build`:
//
//   QA_PERF_GL=swiftshader npm --prefix tests/e2e run e2e -- --project=perf
//   QA_PERF_GL=nvidia QA_PERF_GRID="120 100 64" npm --prefix tests/e2e run e2e -- --project=perf
import { cpus, loadavg } from "node:os";
import { expect, test, type Page } from "../../e2e/fixtures";
import { build3d, canvasGroup, rail, setSlider, unc, VIEW3D_PROJECT } from "../../e2e/view3d";

const BUDGET_MS = 100;
const SAMPLES = 9;
const GL_ARGS: Record<string, string[]> = {
  swiftshader: [],
  // ANGLE on Vulkan lost the context here (headless, hybrid laptop); EGL with NVIDIA's vendor library works
  nvidia: ["--enable-gpu", "--ignore-gpu-blocklist", "--use-angle=gl-egl"],
  intel: ["--enable-gpu", "--ignore-gpu-blocklist", "--use-angle=gl"],
};
const GL = process.env.QA_PERF_GL ?? "swiftshader";
const GRID = (process.env.QA_PERF_GRID ?? "40 40 64").trim().split(/\s+/);

test.use({
  projectScript: VIEW3D_PROJECT,
  projectArgs: ["--perf", ...GRID],
  viewport: { width: 1400, height: 1000 },
  launchOptions: {
    args: GL_ARGS[GL] ?? [],
    env: GL === "nvidia" ? { ...process.env, __EGL_VENDOR_LIBRARY_FILENAMES: "/usr/share/glvnd/egl_vendor.d/10_nvidia.json" } : process.env,
  },
});

test.skip(process.env.QA_PERF_GL === undefined, "set QA_PERF_GL=swiftshader | intel | nvidia to measure the frame budgets");

interface Phases {
  wait: number;
  apply: number;
  render: number;
  upload: number;
  gpu: number;
}

interface Sample {
  drawn: number;
  next: number;
  tris: number;
  draws: number;
  frames: number;
  phases: Phases;
  uploadBytes: number;
}

interface Qa {
  tris: number;
  draws: number;
  firstDraw: number;
  lastDraw: number;
  upload: number;
  uploadBytes: number;
  frameStart: number;
}

/** In the page, before the app: count the triangles of WebGL2 draw calls, time the buffer uploads and frame starts. */
function instrument(): void {
  const qa = { tris: 0, draws: 0, firstDraw: 0, lastDraw: 0, upload: 0, uploadBytes: 0, frameStart: 0 };
  (window as unknown as { __qa: typeof qa }).__qa = qa;
  // the start of each animation frame: the first callback of a frame records it
  let frameTime = -1;
  const raf = window.requestAnimationFrame.bind(window);
  window.requestAnimationFrame = (cb: FrameRequestCallback) =>
    raf((t) => {
      if (t !== frameTime) {
        frameTime = t;
        qa.frameStart = performance.now();
      }
      cb(t);
    });
  for (const name of ["bufferData", "bufferSubData"]) {
    const upload = (WebGL2RenderingContext.prototype as unknown as Record<string, (...a: unknown[]) => void>)[name]!;
    (WebGL2RenderingContext.prototype as unknown as Record<string, (...a: unknown[]) => void>)[name] = function (this: unknown, ...args: unknown[]) {
      const t = performance.now();
      const data = args[name === "bufferData" ? 1 : 2] as number | ArrayBufferView;
      const result = upload.apply(this, args);
      qa.upload += performance.now() - t;
      qa.uploadBytes += typeof data === "number" ? data : (data?.byteLength ?? 0);
      return result;
    };
  }
  const proto = WebGL2RenderingContext.prototype as unknown as Record<string, (...a: number[]) => void>;
  // index of `count` (and of `instanceCount`) in each draw call's arguments
  const calls: [string, number, number][] = [
    ["drawArrays", 2, -1],
    ["drawElements", 1, -1],
    ["drawRangeElements", 3, -1],
    ["drawArraysInstanced", 2, 3],
    ["drawElementsInstanced", 1, 4],
  ];
  for (const [name, countAt, instancesAt] of calls) {
    const original = proto[name];
    if (original === undefined) continue;
    proto[name] = function (this: unknown, ...args: number[]) {
      const now = performance.now();
      if (qa.draws === 0) qa.firstDraw = now;
      qa.lastDraw = now;
      qa.draws += 1;
      if (args[0] === 4) qa.tris += ((args[countAt] as number) / 3) * (instancesAt < 0 ? 1 : (args[instancesAt] as number));
      return original.apply(this, args);
    };
  }
}

/** A user change, made in the page (no eval: the app's CSP has no 'unsafe-eval'). */
type Action =
  | { kind: "slide"; label: string; value: number }
  | { kind: "check" }
  | { kind: "button"; text: string }
  | { kind: "orbit" };
const slide = (label: string, value: number): Action => ({ kind: "slide", label, value });
const toggle: Action = { kind: "check" };
const defaultRange: Action = { kind: "button", text: "Default range" };
const orbit: Action = { kind: "orbit" };

/**
 * Make `action` and time it to the frame that drew it; see the header. The React update of an input event is
 * committed in a microtask, so the frame is looked for after the microtasks, and until a draw call was seen.
 */
async function sample(page: Page, action: Action): Promise<Sample> {
  return page.evaluate(async (a) => {
    const qa = (window as unknown as { __qa: Qa }).__qa;
    const canvas = document.querySelector(".viz3d__host canvas") as HTMLCanvasElement;
    const gl = canvas.getContext("webgl2") as WebGL2RenderingContext;
    const frame = () => new Promise<number>((ok) => requestAnimationFrame(() => ok(performance.now())));
    const controls = document.querySelector('[aria-label="3D view controls"]') as HTMLElement;
    const labelled = (selector: string, label: string) =>
      [...controls.querySelectorAll<HTMLInputElement>(selector)].find((el) => el.labels?.[0]?.textContent === label) as HTMLInputElement;
    qa.tris = 0;
    qa.draws = 0;
    qa.upload = 0;
    qa.uploadBytes = 0;
    const t0 = performance.now();
    if (a.kind === "slide") {
      const input = labelled("input[type=range]", a.label);
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, String(a.value));
      input.dispatchEvent(new Event("input", { bubbles: true }));
    } else if (a.kind === "check") {
      labelled("input[type=checkbox]", "Transparency from uncertainty").click();
    } else if (a.kind === "button") {
      ([...controls.querySelectorAll("button")].find((el) => el.textContent === a.text) as HTMLButtonElement).click();
    } else {
      document.querySelector('[aria-roledescription="3D view"]')!.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true }));
    }
    await Promise.resolve();
    let frames = 0;
    // the frame in which the scene drew (at most 30 frames: a change that draws nothing fails below)
    while (qa.draws === 0 && frames < 30) {
      await frame();
      frames += 1;
    }
    const tris = qa.tris;
    const draws = qa.draws;
    const { frameStart, firstDraw, lastDraw, upload, uploadBytes } = qa;
    const bound = gl.getParameter(gl.READ_FRAMEBUFFER_BINDING) as WebGLFramebuffer | null;
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, null);
    gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4));
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, bound);
    const drawn = performance.now() - t0;
    const next = (await frame()) - t0;
    // a draw made synchronously by the change (an orbit step renders at once) is before any frame start
    const start = Math.min(Math.max(frameStart, t0), firstDraw);
    const phases = { wait: start - t0, apply: firstDraw - start, render: lastDraw - firstDraw, upload, gpu: drawn + t0 - lastDraw };
    return { drawn, next, tris, draws, frames, phases, uploadBytes };
  }, action);
}

interface Row {
  action: string;
  drawn: { median: number; max: number };
  next: { median: number; max: number };
  tris: number;
  draws: number;
  phases: Phases;
  uploadMB: number;
  samples: number[];
}

const median = (v: number[]) => {
  const s = [...v].sort((a, b) => a - b);
  return s.length % 2 === 1 ? (s[(s.length - 1) / 2] as number) : ((s[s.length / 2 - 1] as number) + (s[s.length / 2] as number)) / 2;
};

/**
 * `act(i)` is the timed change of sample i, `undo` (optional) an untimed change after each sample that sets the state
 * back, so every sample makes the same change; the first sample (i = 0) is the warm-up and is not counted.
 */
async function measure(page: Page, name: string, act: (i: number) => Action, undo?: Action, samples = SAMPLES): Promise<Row> {
  const runs: Sample[] = [];
  const settle = () => page.waitForTimeout(60); // the outside group's 30 ms rebuild timer and the hover settle
  for (let i = 0; i <= samples; i++) {
    const s = await sample(page, act(i));
    expect(s.frames, `${name}: the scene drew within 30 frames`).toBeLessThan(30);
    if (i > 0) runs.push(s);
    await settle();
    if (undo !== undefined) {
      await sample(page, undo);
      await settle();
    }
  }
  const drawn = runs.map((r) => r.drawn);
  const next = runs.map((r) => r.next);
  return {
    action: name,
    drawn: { median: median(drawn), max: Math.max(...drawn) },
    next: { median: median(next), max: Math.max(...next) },
    tris: Math.max(...runs.map((r) => r.tris)),
    draws: Math.max(...runs.map((r) => r.draws)),
    phases: {
      wait: median(runs.map((r) => r.phases.wait)),
      apply: median(runs.map((r) => r.phases.apply)),
      render: median(runs.map((r) => r.phases.render)),
      upload: median(runs.map((r) => r.phases.upload)),
      gpu: median(runs.map((r) => r.phases.gpu)),
    },
    uploadMB: median(runs.map((r) => r.uploadBytes)) / 1e6,
    samples: next.map((v) => Math.round(v)),
  };
}

/** Drag-orbit for `ms` with pointer moves every 16 ms; the intervals between frames that drew. */
async function dragFrames(page: Page, ms = 2000): Promise<{ median: number; p95: number; max: number; frames: number; tris: number; draws: number }> {
  const box = (await canvasGroup(page).boundingBox())!;
  await page.evaluate(() => {
    const qa = (window as unknown as { __qa: { tris: number; draws: number; drawFrames?: number[]; maxTris?: number; drawCounts?: number[]; stop?: boolean } }).__qa;
    qa.drawFrames = [];
    qa.drawCounts = [];
    qa.maxTris = 0;
    qa.stop = false;
    qa.draws = 0;
    qa.tris = 0;
    const loop = (t: number) => {
      if (qa.draws > 0) {
        qa.drawFrames!.push(t);
        qa.drawCounts!.push(qa.draws);
        qa.maxTris = Math.max(qa.maxTris!, qa.tris);
      }
      qa.draws = 0;
      qa.tris = 0;
      if (!qa.stop) requestAnimationFrame(loop);
    };
    requestAnimationFrame(loop);
  });
  const x0 = box.x + box.width * 0.3;
  const y0 = box.y + box.height * 0.5;
  await page.mouse.move(x0, y0);
  await page.mouse.down();
  const start = Date.now();
  let i = 0;
  while (Date.now() - start < ms) {
    i += 1;
    await page.mouse.move(x0 + ((i * 4) % (box.width * 0.4)), y0 + 20 * Math.sin(i / 10));
    await page.waitForTimeout(16);
  }
  await page.mouse.up();
  const r = await page.evaluate(() => {
    const qa = (window as unknown as { __qa: { drawFrames: number[]; drawCounts: number[]; maxTris: number; stop: boolean } }).__qa;
    qa.stop = true;
    return { t: qa.drawFrames, tris: qa.maxTris, draws: qa.drawCounts };
  });
  const gaps = r.t.slice(1).map((t, k) => t - (r.t[k] as number));
  const sorted = [...gaps].sort((a, b) => a - b);
  return {
    median: median(gaps),
    p95: sorted[Math.min(sorted.length - 1, Math.floor(0.95 * sorted.length))] ?? NaN,
    max: Math.max(...gaps),
    frames: r.t.length,
    tris: r.tris,
    draws: median(r.draws),
  };
}

test(`3D transparency from uncertainty: frame times at the suggested stride (${GL}, grid ${GRID.join("x")})`, async ({ page }) => {
  test.setTimeout(900_000);
  await page.addInitScript(instrument);
  await page.reload();
  await expect(page.getByRole("button", { name: "New prior..." }).first()).toBeVisible({ timeout: 30_000 });
  await build3d(page, 1, 600_000);
  const loadBefore = loadavg()[0] as number;
  const renderer = await page.evaluate(() => {
    const gl = document.querySelector<HTMLCanvasElement>(".viz3d__host canvas")!.getContext("webgl2") as WebGL2RenderingContext;
    const ext = gl.getExtension("WEBGL_debug_renderer_info");
    return ext === null ? String(gl.getParameter(gl.RENDERER)) : String(gl.getParameter(ext.UNMASKED_RENDERER_WEBGL));
  });
  const caption = (await page.locator("section.view3d .view3d-caption").textContent()) ?? "";
  const stride = await page.getByLabel("Every n-th sounding").inputValue();
  await page.mouse.move(0, 0);
  const u = unc(page);
  const rows: Row[] = [];
  const steps = await u.low.getAttribute("max");
  expect(steps).toBe("200");

  // ---- option off: the reference numbers (a threshold step re-splits the inside group, as the range does when on) ----
  rows.push(await measure(page, "off: Lowest value drawn opaque, one step", (i) => slide("Lowest value drawn opaque", i % 2 === 0 ? 1 : 0)));
  rows.push(await measure(page, "off: keyboard orbit 5°", () => orbit));
  const dragOff = await dragFrames(page);

  // ---- toggling the option (on: splits the inside group into the K levels; off: one group again) ----
  await expect(u.checkbox).not.toBeChecked();
  rows.push(await measure(page, "toggle on", () => toggle, toggle));
  await u.checkbox.check();
  rows.push(await measure(page, "toggle off", () => toggle, toggle));
  await expect(u.checkbox).toBeChecked();
  await page.waitForTimeout(300);

  // ---- with the option on ----
  rows.push(await measure(page, "on: Strength between non-zero values (0.8 <-> 0.75)", (i) => slide("Strength", i % 2 === 0 ? 0.75 : 0.8)));
  rows.push(await measure(page, "on: Strength 0.8 -> 0 (one group again)", () => slide("Strength", 0), slide("Strength", 0.8)));
  await setSlider(page, "Strength", 0);
  rows.push(await measure(page, "on: Strength 0 -> 0.8 (re-split into the levels)", () => slide("Strength", 0.8), slide("Strength", 0)));
  await setSlider(page, "Strength", 0.8);
  await expect(u.output("Strength")).toHaveText("0.80");
  const low = Number(await u.low.inputValue());
  rows.push(await measure(page, "on: Solid below, one slider step", (i) => slide("Solid below", i % 2 === 0 ? low + 1 : low)));
  const high = Number(await u.high.inputValue());
  rows.push(await measure(page, "on: Faded above, one slider step", (i) => slide("Faded above", i % 2 === 0 ? high - 1 : high)));
  rows.push(await measure(page, "on: Solid below, a 20-step jump", (i) => slide("Solid below", i % 2 === 0 ? low + 20 : low)));
  rows.push(
    await measure(page, "on: Default range (after Solid below was moved 10 steps)", () => defaultRange, slide("Solid below", low + 10)),
  );
  rows.push(await measure(page, "on: keyboard orbit 5°", () => orbit));
  rows.push(await measure(page, "on: Lowest value drawn opaque, one step", (i) => slide("Lowest value drawn opaque", i % 2 === 0 ? 1 : 0)));
  const dragOn = await dragFrames(page);

  const load = `load average (1 min) ${loadBefore.toFixed(1)} before, ${(loadavg()[0] as number).toFixed(1)} after, on ${cpus().length} CPUs`;
  const lines = [
    `renderer: ${renderer}`,
    load,
    `model: ${caption.trim()} (every ${stride}. sounding: the suggested stride)`,
    ...rows.map(
      (r) =>
        `${r.action}: next frame median ${r.next.median.toFixed(0)} ms (max ${r.next.max.toFixed(0)}), drawn median ${r.drawn.median.toFixed(0)} ms, ` +
        `${Math.round(r.tris).toLocaleString("en-US")} triangles in ${r.draws} draw calls; ` +
        `wait ${r.phases.wait.toFixed(0)}, apply ${r.phases.apply.toFixed(0)}, render ${r.phases.render.toFixed(0)} (upload ${r.phases.upload.toFixed(0)}, ${r.uploadMB.toFixed(1)} MB), gpu ${r.phases.gpu.toFixed(0)}; ` +
        `samples ${r.samples.join(", ")}`,
    ),
    `off: drag orbit: frame time median ${dragOff.median.toFixed(0)} ms, p95 ${dragOff.p95.toFixed(0)}, max ${dragOff.max.toFixed(0)} (${dragOff.frames} frames drew in 2 s), up to ${Math.round(dragOff.tris).toLocaleString("en-US")} triangles and median ${dragOff.draws} draw calls per frame`,
    `on: drag orbit: frame time median ${dragOn.median.toFixed(0)} ms, p95 ${dragOn.p95.toFixed(0)}, max ${dragOn.max.toFixed(0)} (${dragOn.frames} frames drew in 2 s), up to ${Math.round(dragOn.tris).toLocaleString("en-US")} triangles and median ${dragOn.draws} draw calls per frame`,
  ];
  console.info(`[view3d uncertainty perf]\n${lines.join("\n")}`);
  await test.info().attach(`view3d-uncertainty-perf-${GL}.json`, {
    body: JSON.stringify({ renderer, load, caption, stride, rows, dragOff, dragOn }, null, 2),
    contentType: "application/json",
  });

  // the budgets (soft: every number is printed above before the test fails)
  for (const r of rows) expect.soft(r.next.median, `${r.action}: median ms to the next frame`).toBeLessThan(BUDGET_MS);
  expect.soft(dragOn.median, "on: drag orbit frame time (median ms)").toBeLessThan(BUDGET_MS);
  expect.soft(dragOff.median, "off: drag orbit frame time (median ms)").toBeLessThan(BUDGET_MS);
  await expect(rail(page)).toBeVisible();
});
