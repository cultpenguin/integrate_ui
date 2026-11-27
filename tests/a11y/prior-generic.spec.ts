// Axe on the New prior page (AGENT.md §6: zero serious violations on key screens; module-form.md §1 "Contrast of all
// pairs is AA in light and dark (qa checks)"). The whole page is scanned (header, file list, form, run bar, preview) in
// four states, each in light and dark: pristine with its preview, the run's and the preview's Show Python open
// (ADR-0016), errors with Advanced open, and after a run.
//
// Gate: the WCAG 2.0 and 2.1 A/AA rules. The WCAG 2.2 AA rules (target-size) run too; their serious findings are
// recorded as test annotations (`wcag22`, shown in the report), not failures: the project bar says "WCAG AA" without a
// version. The New prior page has none since the error summary's links became 24 px high (2.5.8).
import { AxeBuilder, expect, field, openNewPrior, showPython, test, type Page } from "../e2e/fixtures";

const GATE = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"];
const NOTED = ["wcag22aa"];
// --color-bg of docs/design/tokens.json, light and dark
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

/** Serious and critical violations of the gate rules; those of the WCAG 2.2 rules become annotations. */
async function seriousViolations(page: Page, state: string): Promise<string[]> {
  const result = await new AxeBuilder({ page }).withTags([...GATE, ...NOTED]).analyze();
  const serious = (result.violations as Violation[]).filter((v) => v.impact === "serious" || v.impact === "critical");
  const gated = serious.filter((v) => v.tags.some((t) => GATE.includes(t)));
  for (const v of serious.filter((v) => !gated.includes(v))) {
    test.info().annotations.push({ type: "wcag22", description: `${state}: ${describe(v)}` });
  }
  return gated.map(describe);
}

for (const theme of ["light", "dark"] as const) {
  test.describe.skip(`New prior, axe, ${theme}`, () => { // New prior is hidden in the posterior-only UI (owner decision 2026-11-19); re-enable when App.tsx drops postOnly
    test.use({ theme });

    test("pristine, errors with Advanced open, and done: no serious violation", async ({ page }) => {
      await openNewPrior(page);
      // the theme follows the OS setting (tokens.css): make sure this run really is in `theme`
      await expect(page.locator("body")).toHaveCSS("background-color", BACKGROUND[theme]);
      expect(await seriousViolations(page, "pristine"), "pristine").toEqual([]);

      // ADR-0016: the folded Python open, of the run (with Copy as Python and its status) and of the preview
      await showPython(page, "the run");
      await showPython(page, "the preview");
      await expect(page.locator(".run-bar .python-fold pre")).toContainText("integrate.prior_model_layered(");
      await expect(page.locator(".module-caption .python-fold pre")).toContainText("plot_prior_stats(");
      expect(await seriousViolations(page, "Show Python open"), "Show Python open").toEqual([]);

      // a field error, a rule error and the error summary; Advanced open with its fields; the preview dimmed
      await field(page, "NLAY_min").fill("7");
      await field(page, "NLAY_min").blur();
      await field(page, "z_max").fill("");
      await field(page, "z_max").blur();
      await page.locator(".form-advanced > summary").click();
      await expect(page.locator(".form-advanced [data-field=seed]")).toBeVisible();
      await page.getByRole("button", { name: "Run", exact: true }).click();
      await expect(page.getByRole("heading", { name: "2 fields need attention" })).toBeFocused();
      await expect(page.locator(".figure-image--stale")).toBeVisible();
      expect(await seriousViolations(page, "errors"), "errors, Advanced open").toEqual([]);

      // fixed, a small run, the done state with Open
      await field(page, "NLAY_min").fill("3");
      await field(page, "z_max").fill("90");
      await field(page, "N").fill("1000");
      await field(page, "N").blur();
      await expect(page.locator(".error-summary")).toHaveCount(0);
      await page.getByRole("button", { name: "Run", exact: true }).click();
      await expect(page.getByRole("button", { name: "Open PRIOR_layered_N1000.h5" })).toBeVisible({ timeout: 60_000 });
      expect(await seriousViolations(page, "done"), "done").toEqual([]);
    });
  });
}
