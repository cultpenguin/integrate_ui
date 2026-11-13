// Visual snapshots of the 3D tab's "Transparency from uncertainty" (docs/design/view-3d.md §3.1, §8 "qa"; AGENT.md §6
// "stable in light/dark"): the control rail with the option on (LogStd, the default range, strength 0.8), and the
// canvas (WebGL prisms, the overlay badges, the triad) with the option off and on, in light and dark. The model is
// /M1 of make_view3d_project.py at stride 1, seen from the initial camera (isometric, fitted).
//
// Pinned as in prior-generic.spec.ts: the fonts (DejaVu, a same-origin stylesheet) and the caret; the pointer is
// moved off the canvas (no hover outline) and nothing in the canvas has the focus (no focus line). The WebGL pixels
// are those of the browser's software renderer (SwiftShader, Playwright's headless Chromium default): a GPU renderer
// draws other pixels, so these baselines are only valid with SwiftShader.
import { expect, test, type Page } from "../e2e/fixtures";
import { build3d, canvasGroup, rail, unc, VIEW3D_PROJECT } from "../e2e/view3d";

test.use({ projectScript: VIEW3D_PROJECT, viewport: { width: 1100, height: 800 } });

const FONTS = `html:root:root { --font-sans: "DejaVu Sans", sans-serif; --font-mono: "DejaVu Sans Mono", monospace; }`;

async function fixedFonts(page: Page, origin: string): Promise<void> {
  await page.route(`${origin}/__qa__/fonts.css`, (route) => route.fulfill({ contentType: "text/css", body: FONTS }));
  await page.addStyleTag({ url: `${origin}/__qa__/fonts.css` });
}

for (const theme of ["light", "dark"] as const) {
  test.describe(`3D transparency from uncertainty, ${theme}`, () => {
    test.use({ theme });

    test("rail with the option on; canvas off and on", async ({ page, server }) => {
      test.setTimeout(180_000);
      await fixedFonts(page, server.url);
      await build3d(page, 1);
      await page.mouse.move(0, 0);
      const canvas = canvasGroup(page);
      await expect(canvas.locator(".viz3d__badge")).toHaveText(["Vertical exaggeration 10×"]);
      await expect(canvas).toHaveScreenshot(`view3d-canvas-off-${theme}.png`);

      await unc(page).checkbox.check();
      await expect(canvas.locator(".viz3d__badge")).toHaveText(["Vertical exaggeration 10×", "Faded by LogStd (app option)"]);
      await page.mouse.move(0, 0);
      // ticked with the pointer: the checkbox has the focus but no :focus-visible ring
      await expect(rail(page)).toHaveScreenshot(`view3d-rail-on-${theme}.png`);
      await expect(canvas).toHaveScreenshot(`view3d-canvas-on-${theme}.png`);
    });
  });
}
