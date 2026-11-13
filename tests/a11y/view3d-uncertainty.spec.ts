// Accessibility of the 3D tab's "Transparency from uncertainty" (docs/design/view-3d.md §3.1, §4, §8 "qa"):
//
// - axe on the whole page, light and dark, with a built model in four states: the option off, on with a continuous
//   model (LogStd), on with a discrete one (Entropy), the checkbox disabled with its reason (a model without
//   LogStd, Std or Entropy: no note line), the flat range with its reason, and the checkbox disabled with the
//   reason and the library's note line after a refused uncertainty read (focus on the reason paragraph). Gate as in prior-generic.spec.ts: zero serious or critical violations of the WCAG 2.0 /
//   2.1 A and AA rules; WCAG 2.2 findings become `wcag22` annotations.
// The keyboard path through the new rail controls is in tests/e2e/view3d-uncertainty-keyboard.spec.ts.
//
// The project is make_view3d_project.py's (see tests/e2e/view3d-uncertainty.spec.ts).
import { AxeBuilder, expect, test, type Page } from "../e2e/fixtures";
import { build3d, canvasGroup, panel, unc, VIEW3D_PROJECT } from "../e2e/view3d";

test.use({ projectScript: VIEW3D_PROJECT });

const GATE = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"];
const NOTED = ["wcag22aa"];
const BACKGROUND = { light: "rgb(241, 245, 249)", dark: "rgb(11, 17, 32)" };

interface Violation {
  id: string;
  impact?: string | null;
  help: string;
  tags: string[];
  nodes: { target: unknown[]; failureSummary?: string }[];
}

const describe = (v: Violation): string =>
  `${v.id} (${v.impact}): ${v.help}\n${v.nodes.map((n) => `  ${n.target.join(" ")}: ${n.failureSummary ?? ""}`).join("\n")}`;

async function seriousViolations(page: Page, state: string): Promise<string[]> {
  const result = await new AxeBuilder({ page }).withTags([...GATE, ...NOTED]).analyze();
  const serious = (result.violations as Violation[]).filter((v) => v.impact === "serious" || v.impact === "critical");
  const gated = serious.filter((v) => v.tags.some((t) => GATE.includes(t)));
  for (const v of serious.filter((v) => !gated.includes(v))) {
    test.info().annotations.push({ type: "wcag22", description: `${state}: ${describe(v)}` });
  }
  return gated.map(describe);
}

/** Choose another model in the build form and press "Build again"; waits for the new caption. */
async function rebuildWith(page: Page, model: number, shown: string): Promise<void> {
  const form = page.getByRole("form", { name: "Build the 3D model" });
  await form.getByLabel("Model").selectOption(String(model));
  await expect(panel(page).locator(".view3d-estimate")).toContainText("columns ×", { timeout: 30_000 });
  await form.getByRole("button", { name: "Build again" }).click();
  await expect(canvasGroup(page)).toHaveAccessibleName(`3D model of ${shown}`, { timeout: 90_000 });
  await expect(canvasGroup(page)).toHaveAttribute("aria-busy", "false", { timeout: 30_000 });
}

for (const theme of ["light", "dark"] as const) {
  test.describe(`3D transparency from uncertainty, axe, ${theme}`, () => {
    test.use({ theme });

    test("off, on (LogStd), on (Entropy), disabled without and with the library's note, flat range: no serious violation", async ({ page }) => {
      test.setTimeout(300_000);
      await build3d(page, 1);
      await expect(page.locator("body")).toHaveCSS("background-color", BACKGROUND[theme]);
      const u = unc(page);
      expect(await seriousViolations(page, "option off"), "option off").toEqual([]);

      await u.checkbox.check();
      await expect(panel(page).locator(".view3d-uncertainty-note")).toBeVisible();
      await panel(page).locator('summary[aria-label="Show Python for the 3D build"]').click();
      await panel(page).locator("details.view3d-column > summary").click(); // the column table, with no focus yet
      expect(await seriousViolations(page, "on, LogStd"), "on, LogStd").toEqual([]);

      await rebuildWith(page, 2, "M2 Lithology Mode");
      await u.checkbox.check();
      await expect(u.hint).toHaveText("Opacity 1 at entropy 0, down to 0.20 at entropy 1.");
      expect(await seriousViolations(page, "on, Entropy"), "on, Entropy").toEqual([]);

      await rebuildWith(page, 3, "M3 Chargeability Median");
      await expect(u.checkbox).toBeDisabled();
      await expect(u.reason).toHaveText(/^This posterior has no LogStd or Std for M3/);
      await expect(u.note).toHaveCount(0);
      expect(await seriousViolations(page, "checkbox disabled"), "checkbox disabled, reason shown, no note").toEqual([]);

      // the flat range: the checkbox enabled, the range controls disabled with their reason
      await rebuildWith(page, 5, "M5 Porosity Median");
      await expect(u.reason).toHaveText(/^Every built cell has Std 0\.2/);
      await u.checkbox.check();
      expect(await seriousViolations(page, "flat range"), "flat range, reason shown").toEqual([]);

      // the library's note: /M4 built with LogStd, then Std (NaN everywhere) chosen in the rail; the focus is on the
      // reason paragraph and shows the focus outline
      await rebuildWith(page, 4, "M4 Conductivity Median");
      await u.checkbox.check();
      await u.stat.focus();
      await page.keyboard.press("ArrowDown");
      await expect(u.reason).toHaveText("No uncertainty for this build.", { timeout: 90_000 });
      await expect(u.note).toContainText("The library could not read the uncertainty: ");
      await expect(u.reason).toBeFocused();
      expect(await u.reason.evaluate((el) => getComputedStyle(el).outlineStyle !== "none" && parseFloat(getComputedStyle(el).outlineWidth) > 0), "focus outline of the reason").toBe(true);
      expect(await seriousViolations(page, "checkbox disabled, note"), "checkbox disabled, reason and the library's note").toEqual([]);
    });
  });
}
