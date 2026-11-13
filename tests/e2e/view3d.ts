// Shared steps of the 3D tab's browser tests (owner: qa; docs/design/view-3d.md): open the tab of post.h5, build a
// model with the real `voronoi3d` job, and the locators of the rail's "Transparency from uncertainty" (§3.1). The
// project is written by make_view3d_project.py (`test.use({ projectScript: VIEW3D_PROJECT })`).
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { expect, REPO, type Page } from "./fixtures";

export const VIEW3D_PROJECT = "make_view3d_project.py";

/** The 3D tab's section (Explore's views are in other tabpanels of the same page). */
export const panel = (page: Page) => page.locator("section.view3d");
export const rail = (page: Page) => page.getByRole("group", { name: "3D view controls" });
export const canvasGroup = (page: Page) => page.getByRole("group", { name: /^3D model of / });

/** The rail controls of §3.1, by their visible labels. */
export const unc = (page: Page) => {
  const r = rail(page);
  return {
    checkbox: r.getByRole("checkbox", { name: "Transparency from uncertainty" }),
    stat: r.getByRole("combobox", { name: "Uncertainty statistic" }),
    legend: r.locator(".view3d-uncertainty legend"),
    low: r.getByRole("slider", { name: "Solid below" }),
    high: r.getByRole("slider", { name: "Faded above" }),
    defaultRange: r.getByRole("button", { name: "Default range" }),
    strength: r.getByRole("slider", { name: "Strength" }),
    hint: r.locator(".view3d-uncertainty-hint"),
    /** The reason under the checkbox (a disabled row, or the flat range). */
    reason: r.locator(".view3d-uncertainty-reason").first(),
    /** The library's note under the reason (only after a refused uncertainty read, `uncertainty_note`). */
    note: r.locator(".view3d-uncertainty-reason").nth(1),
    output: (slider: "Solid below" | "Faded above" | "Strength") =>
      r.locator(".view3d-uncertainty .view3d-slider").filter({ has: page.getByText(slider, { exact: true }) }).locator("output"),
  };
};

/** Open post.h5's 3D tab, choose the model, and build it at the suggested stride; waits until the view is drawn. */
export async function build3d(page: Page, model: 1 | 2 | 3 | 4 | 5 = 1, timeout = 90_000): Promise<void> {
  await page.getByRole("button", { name: "post.h5" }).click();
  await page.getByRole("tab", { name: "3D" }).click();
  const form = page.getByRole("form", { name: "Build the 3D model" });
  await expect(form).toBeVisible({ timeout: 30_000 });
  if (model !== 1) await form.getByLabel("Model").selectOption(String(model));
  // the estimate fills "Every n-th sounding" with the suggested stride
  await expect(panel(page).locator(".view3d-estimate")).toContainText("columns ×", { timeout: 30_000 });
  await form.getByRole("button", { name: "Build 3D model" }).click();
  await expect(panel(page).locator(".view3d-caption")).toBeVisible({ timeout });
  await expect(canvasGroup(page)).toHaveAttribute("aria-busy", "false", { timeout: 30_000 });
}

/** The visible screen-reader summary of the 3D view (refreshed 300 ms after a change). */
export const summary = (page: Page) => panel(page).locator(".viz-summary");
export const hover = (page: Page) => panel(page).locator(".view3d-hover");

/** What make_view3d_project.py says a stride-1 build of /M1 must show (`--expect`). */
export interface Expected {
  LogStd: { range: [number, number]; percentiles: [number, number] };
  Std: { range: [number, number]; percentiles: [number, number] };
  n_unc_missing: number;
}

export function expectedOf(project: string): Expected {
  const command = process.env.INTEGRATE_UI_E2E_PYTHON ?? "uv run --no-sync python";
  const [bin, ...pre] = command.split(" ");
  const out = execFileSync(bin!, [...pre, join(REPO, "tests/e2e", VIEW3D_PROJECT), project, "--expect"], { cwd: REPO, encoding: "utf-8" });
  return JSON.parse(out) as Expected;
}

/** The app's 3-significant-digit number (`fmt3` / `formatTick` in the range used here). */
export const fmt3 = (v: number): string => String(Number(v.toPrecision(3)));

/** Set a range input to `position` (its own step units) as a user drag would: the native setter, then `input`. */
export async function setSlider(page: Page, name: string, position: number): Promise<void> {
  await rail(page)
    .getByRole("slider", { name, exact: true })
    .evaluate((el, v) => {
      const input = el as HTMLInputElement;
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
      setter.call(input, String(v));
      input.dispatchEvent(new Event("input", { bubbles: true }));
    }, position);
}

/** Move the pointer over the canvas until the hover readout reads a prism (the picking capture is asynchronous). */
export async function hoverPrism(page: Page): Promise<string> {
  const box = (await canvasGroup(page).boundingBox())!;
  const spots = [
    [0.5, 0.5],
    [0.45, 0.55],
    [0.55, 0.45],
    [0.4, 0.5],
    [0.6, 0.5],
    [0.5, 0.6],
  ] as const;
  for (let attempt = 0; attempt < 4; attempt++) {
    for (const [fx, fy] of spots) {
      await page.mouse.move(box.x + box.width * fx, box.y + box.height * fy, { steps: 2 });
      try {
        await expect(hover(page)).not.toHaveText("Point at a prism to read its value.", { timeout: 2_000 });
        return (await hover(page).textContent()) ?? "";
      } catch {
        /* nothing under this spot yet: the next one */
      }
    }
  }
  throw new Error("the hover readout never read a prism");
}
