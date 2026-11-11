// Visual snapshots of the New prior form (module-form.md §1; AGENT.md §6 "stable in light/dark"): the form column
// (fields, Advanced, output, run bar) pristine and with errors + Advanced open, in light and dark.
//
// What would make the pixels machine-dependent is pinned: the fonts (the tokens name system fonts; here both are set
// to DejaVu, installed on the CI runner and on Ubuntu desktops), the cost estimate (the server's measured timings are
// replaced by fixed numbers on the wire; the texts stay the app's), the random seed (masked) and the caret.
import { expect, field, openNewPrior, test, type Page } from "../e2e/fixtures";

const FONTS = `html:root:root { --font-sans: "DejaVu Sans", sans-serif; --font-mono: "DejaVu Sans Mono", monospace; }`;

/** The fonts as a same-origin stylesheet (the app's CSP allows `style-src 'self'` only, no inline style). */
async function fixedFonts(page: Page, origin: string): Promise<void> {
  await page.route(`${origin}/__qa__/fonts.css`, (route) => route.fulfill({ contentType: "text/css", body: FONTS }));
  await page.addStyleTag({ url: `${origin}/__qa__/fonts.css` });
}

/** The estimate route answers fixed numbers (2–6 s, 10.9 MB, 0.2 GB), so the run bar's sentence does not vary. */
async function fixedEstimate(page: Page): Promise<void> {
  await page.route("**/api/jobs/estimate", async (route) => {
    const response = await route.fetch();
    const body = (await response.json()) as Record<string, unknown> & { module?: Record<string, unknown> | null };
    if (response.ok() && body.module != null) {
      Object.assign(body, { seconds_min: 2, seconds_max: 6 });
      Object.assign(body.module, { seconds_min: 2, seconds_max: 6, file_bytes: 10.9e6, memory_bytes: 0.2e9, confirm: false });
    }
    await route.fulfill({ response, json: body });
  });
}

for (const theme of ["light", "dark"] as const) {
  test.describe(`New prior form, ${theme}`, () => {
    test.use({ theme });

    test("pristine and errors with Advanced open", async ({ page, server }) => {
      await fixedEstimate(page);
      await fixedFonts(page, server.url);
      await openNewPrior(page);
      const form = page.locator(".module-form");
      const bar = page.getByRole("group", { name: "Run" });
      await expect(bar).toContainText("About 2–6 s, file about 11 MB, memory about 0.2 GB. Extrapolated from the 1,000-realization preview.");
      // the heading's focus ring is part of the open state; the form itself has no focus
      await expect(form).toHaveScreenshot(`prior-form-pristine-${theme}.png`);

      await field(page, "NLAY_min").fill("7");
      await field(page, "NLAY_min").blur();
      await field(page, "z_max").fill("");
      await field(page, "z_max").blur();
      await page.locator(".form-advanced > summary").click();
      await expect(page.locator(".form-advanced [data-field=seed]")).toBeVisible();
      await page.getByRole("button", { name: "Run", exact: true }).click();
      await expect(page.getByRole("heading", { name: "2 fields need attention" })).toBeFocused();
      await expect(form).toHaveScreenshot(`prior-form-errors-${theme}.png`, {
        mask: [page.locator(".form-advanced [data-field=seed] input")],
      });
    });
  });
}
