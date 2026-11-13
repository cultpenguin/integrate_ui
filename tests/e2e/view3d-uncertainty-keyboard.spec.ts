// The keyboard path through the 3D rail's "Transparency from uncertainty" controls (docs/design/view-3d.md §4, §8
// "qa"): the §4 order Opacity outside the range, Transparency from uncertainty, Uncertainty statistic, Solid below,
// Faded above, Default range, Strength, Vertical exaggeration (disabled controls are skipped, so with the option off
// Tab goes from the checkbox to Vertical exaggeration), Space on the checkbox, every new slider moved with the keys
// and read through its aria-valuetext, Default range with Enter (the focus stays), and a visible focus outline on
// each new stop. A discrete model has only the checkbox and Strength. Project: make_view3d_project.py.
import { expect, focused, test, type Page } from "./fixtures";
import { build3d, unc, VIEW3D_PROJECT } from "./view3d";

test.use({ projectScript: VIEW3D_PROJECT });

/** Whether the focused element shows a focus outline (the :focus-visible ring of the tokens). */
const outlineShown = (page: Page) =>
  page.evaluate(() => {
    const el = document.activeElement as HTMLElement;
    const s = getComputedStyle(el);
    return el.matches(":focus-visible") && s.outlineStyle !== "none" && parseFloat(s.outlineWidth) > 0;
  });

test("keyboard: the rail's §3.1 controls in the §4 order, operated and read with the keyboard", async ({ page }) => {
  test.setTimeout(180_000);
  await build3d(page, 1);
  const u = unc(page);
  const order = async (from: string, stops: number): Promise<string[]> => {
    await page.getByLabel(from, { exact: true }).focus();
    const seen = [await focused(page)];
    for (let i = 0; i < stops; i++) {
      await page.keyboard.press("Tab");
      seen.push(await focused(page));
    }
    return seen;
  };

  // off: the rows are disabled, so Tab goes from the checkbox straight to Vertical exaggeration
  expect(await order("Opacity outside the range", 2)).toEqual([
    "input:Opacity outside the range",
    "input:Transparency from uncertainty",
    "input:Vertical exaggeration",
  ]);

  // Space ticks it; then every row is a stop, in the §4 order
  await page.keyboard.press("Shift+Tab");
  await expect(u.checkbox).toBeFocused();
  await page.keyboard.press("Space");
  await expect(u.checkbox).toBeChecked();
  expect(await order("Opacity outside the range", 7)).toEqual([
    "input:Opacity outside the range",
    "input:Transparency from uncertainty",
    "select:Uncertainty statistic",
    "input:Solid below",
    "input:Faded above",
    "button:Default range",
    "input:Strength",
    "input:Vertical exaggeration",
  ]);

  // walk it again: each stop has a visible focus outline; the sliders move with the arrow keys and say so
  const missing: string[] = [];
  await u.checkbox.focus();
  for (let i = 0; i < 6; i++) {
    if (!(await outlineShown(page))) missing.push(await focused(page));
    await page.keyboard.press("Tab");
  }
  expect(missing, "stops without a visible focus outline").toEqual([]);

  await u.low.focus();
  const low0 = await u.low.getAttribute("aria-valuetext");
  expect(low0).toMatch(/^LogStd [\d.]+ decades$/);
  await page.keyboard.press("ArrowRight");
  await expect(u.low).not.toHaveAttribute("aria-valuetext", low0 as string);
  await expect(u.low).toHaveAttribute("aria-valuetext", /^LogStd [\d.]+ decades$/);
  await page.keyboard.press("Tab");
  await expect(u.high).toBeFocused();
  await page.keyboard.press("PageDown");
  await expect(u.high).toHaveAttribute("aria-valuetext", /^LogStd [\d.]+ decades$/);
  await page.keyboard.press("Tab");
  await expect(u.defaultRange).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(u.low).toHaveAttribute("aria-valuetext", low0 as string);
  await expect(u.defaultRange).toBeFocused(); // a state change never moves the focus (§4)
  await page.keyboard.press("Tab");
  await expect(u.strength).toBeFocused();
  await expect(u.strength).toHaveAttribute("aria-valuetext", "strength 0.8");
  await page.keyboard.press("ArrowRight");
  await expect(u.strength).toHaveAttribute("aria-valuetext", "strength 0.85");
  await page.keyboard.press("Home");
  await expect(u.strength).toHaveAttribute("aria-valuetext", "0, no fading");
  await page.keyboard.press("End");
  await expect(u.strength).toHaveAttribute("aria-valuetext", "strength 1");

  // Space unticks it again from the checkbox; the focus stays there and the rows are skipped again
  await u.checkbox.focus();
  await page.keyboard.press("Space");
  await expect(u.checkbox).not.toBeChecked();
  await expect(u.checkbox).toBeFocused();
  await page.keyboard.press("Tab");
  expect(await focused(page)).toBe("input:Vertical exaggeration");
});

test("keyboard: a discrete model has only the checkbox and Strength", async ({ page }) => {
  test.setTimeout(120_000);
  await build3d(page, 2);
  const u = unc(page);
  await u.checkbox.focus();
  await page.keyboard.press("Space");
  await expect(u.checkbox).toBeChecked();
  await page.keyboard.press("Tab");
  expect(await focused(page)).toBe("input:Strength");
  await expect(u.strength).toHaveAttribute("aria-valuetext", "strength 0.8");
  await page.keyboard.press("ArrowLeft");
  await expect(u.strength).toHaveAttribute("aria-valuetext", "strength 0.75");
  await page.keyboard.press("Tab");
  expect(await focused(page)).toBe("input:Vertical exaggeration");
});
