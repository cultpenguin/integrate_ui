// The Explore views side by side (docs/design/explore-profile.md, panel layout): map | section | sounding in one row
// when the container is at least 72rem wide (a 1920 px window), map | section with the sounding full width below them
// from 40rem (a 1000 px window). DOM order = visual order = keyboard order. The sounding's panels are 240 px high in
// the three-column row and 300 px otherwise. The project is a small synthetic DATA / PRIOR / POST trio
// (make_explore_project.py, 60 soundings on one line).
import { expect, showPython, test, type Page } from "./fixtures";

test.use({ projectScript: "make_explore_project.py" });

interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** The boxes of the three views (map, section, sounding, in DOM order) and of their container. */
async function views(page: Page): Promise<{ all: Box; map: Box; section: Box; sounding: Box }> {
  const boxes = await page.locator(".explore-views--linked").evaluate((el) => {
    const box = (e: Element): Box => {
      const r = e.getBoundingClientRect();
      return { x: r.x, y: r.y, width: r.width, height: r.height };
    };
    return { all: box(el), children: [...el.children].map((c) => ({ cls: c.className, box: box(c) })) };
  });
  expect(boxes.children.map((c) => c.cls), "DOM order: map, section, sounding").toEqual([
    "explore-view",
    "explore-view explore-section",
    "explore-view explore-sounding",
  ]);
  const [map, section, sounding] = boxes.children.map((c) => c.box) as [Box, Box, Box];
  return { all: boxes.all, map, section, sounding };
}

/** Heights of the sounding's data and model panels (their canvases). */
const panelHeights = (page: Page) =>
  page.locator(".explore-sounding canvas").evaluateAll((els) => els.map((e) => Math.round(e.getBoundingClientRect().height)));

test("Explore: map | section | sounding at 1920 px, sounding below at 1000 px", async ({ page }) => {
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.getByRole("button", { name: "post.h5" }).click();
  const section = page.getByRole("application", { name: "Section of line 1" });
  await expect(page.getByRole("application", { name: "Map of soundings" })).toBeVisible({ timeout: 30_000 });
  await expect(section).toBeVisible({ timeout: 30_000 });
  // focus the first sounding of the line with the keyboard: the sounding view draws its two panels
  await section.focus();
  await page.keyboard.press("Home");
  await expect(page.getByRole("group", { name: "Sounding #0" })).toBeVisible({ timeout: 30_000 });

  // one row, left to right, top-aligned; together they fill the container
  await expect.poll(() => panelHeights(page), { message: "panels 240 px in the row" }).toEqual([240, 240]);
  const wide = await views(page);
  expect(wide.map.x + wide.map.width).toBeLessThanOrEqual(wide.section.x);
  expect(wide.section.x + wide.section.width).toBeLessThanOrEqual(wide.sounding.x);
  expect(Math.abs(wide.map.y - wide.section.y)).toBeLessThan(1);
  expect(Math.abs(wide.section.y - wide.sounding.y)).toBeLessThan(1);
  // 1fr : 1.4fr : 1fr
  expect(wide.section.width / wide.map.width).toBeCloseTo(1.4, 1);
  expect(wide.sounding.width / wide.map.width).toBeCloseTo(1, 1);
  expect(wide.sounding.x + wide.sounding.width).toBeCloseTo(wide.all.x + wide.all.width, 0);

  // 1000 px: map | section in one row, the sounding below both, full width, panels back to 300 px
  await page.setViewportSize({ width: 1000, height: 1080 });
  await expect.poll(() => panelHeights(page), { message: "panels 300 px below" }).toEqual([300, 300]);
  const narrow = await views(page);
  expect(narrow.map.x + narrow.map.width).toBeLessThanOrEqual(narrow.section.x);
  expect(Math.abs(narrow.map.y - narrow.section.y)).toBeLessThan(1);
  expect(narrow.sounding.y).toBeGreaterThanOrEqual(Math.max(narrow.map.y + narrow.map.height, narrow.section.y + narrow.section.height));
  expect(narrow.sounding.x).toBeCloseTo(narrow.all.x, 0);
  expect(narrow.sounding.width).toBeCloseTo(narrow.all.width, 0);

  // back to 1920 px: one row again (the arrangement follows the resolved grid on resize)
  await page.setViewportSize({ width: 1920, height: 1080 });
  await expect.poll(() => panelHeights(page)).toEqual([240, 240]);
  const again = await views(page);
  expect(Math.abs(again.section.y - again.sounding.y)).toBeLessThan(1);

  // ADR-0016: the section's Python is folded under its library-call label, Copy as Python inside
  const fold = page.locator(".explore-section details.python-fold");
  await expect(page.locator(".explore-section .python-fold-label")).toHaveText("Library call: integrate.plot_profile");
  await expect(fold).not.toHaveAttribute("open");
  await showPython(page, "the section");
  await expect(fold.locator("pre")).toContainText("plot_profile(");
  await expect(fold.getByRole("button", { name: "Copy as Python" })).toBeVisible();
});
