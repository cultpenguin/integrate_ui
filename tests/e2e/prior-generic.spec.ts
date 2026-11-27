// The New prior page end to end (docs/design/prior-generic.md, module-form.md §3, §5, §6; ADR-0014): a real server on an
// empty temp project, the real library in the worker. Runs are N = 1000 (a few kB, about a second); the cancelled run
// is N = 2,000,000 and is stopped at its first progress report.
import { join } from "node:path";
import { entries, expect, field, openNewPrior, previewImage, readPrior, showPython, test, until } from "./fixtures";

const SMALL = "PRIOR_layered_N1000.h5";
const SMALL_2 = "PRIOR_layered_N1000_2.h5";
const STAGING = ".integrate-ui-staging";

test.describe.skip("New prior", () => { // New prior is hidden in the posterior-only UI (owner decision 2026-11-19); re-enable when App.tsx drops postOnly
  test("a small run writes a PRIOR with provenance, Open shows it, a second run gets _2", async ({ page, server, context }) => {
    await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: server.url });
    await openNewPrior(page);

    // the preview is the library figure of a 1,000-realization run, captioned with its exact calls
    const caption = page.locator(".module-caption");
    await expect(caption).toContainText("integrate.prior_model_layered(lay_dist='uniform'");
    await expect(caption).toContainText("N=1000, f_prior_h5=<temp>)");
    await expect(caption).toContainText("plot_prior_stats(f_prior_h5=<file>, im=1");
    await expect(caption).toContainText("Preview: 1,000 realizations, not the run.");
    await expect(page.locator(".module-preview-facts")).toContainText("/M1 Resistivity: 91 values per model (z 0–90 m)");
    expect(entries(server.project), "a preview writes nothing into the project").toEqual([]);

    const n = field(page, "N");
    await n.fill("1000");
    await n.blur();
    await expect(field(page, "output")).toHaveValue(SMALL);
    // ADR-0016: the run bar names the function; the full Python of the values is folded behind Show Python
    await expect(page.locator(".run-bar .python-fold-label")).toHaveText("Library call: integrate.prior_model_layered");
    const runFold = page.locator(".run-bar details.python-fold");
    await expect(runFold).not.toHaveAttribute("open");
    await showPython(page, "the run");
    await expect(page.locator(".run-bar .python-fold pre")).toContainText(`N=1000, f_prior_h5='${SMALL}')`);
    await page.getByRole("button", { name: "Run", exact: true }).click();

    const done = page.locator(".run-done");
    await expect(done).toHaveText(new RegExp(`^Wrote ${SMALL.replace(/\./g, "\\.")} \\([\\d.]+ MB, [^)]+\\)\\.$`), { timeout: 60_000 });
    expect(entries(server.project), "one new file in the root, no staging folder left").toEqual([SMALL]);

    // Copy as Python (inside the disclosure, still open) copies the run's text: the call stored in the file, the text shown
    await page.getByRole("button", { name: "Copy as Python" }).click();
    await expect(page.locator(".run-bar .python-fold [role=status]")).toHaveText("Copied.");
    const python = await page.evaluate(() => navigator.clipboard.readText());
    expect(await page.locator(".run-bar .python-fold pre").textContent()).toBe(python);
    const first = readPrior(join(server.project, SMALL));
    const record = first.provenance!;
    expect(record.schema).toBe("integrate-ui-provenance/1");
    expect(record.module).toBe("prior_model_layered");
    expect(record.call).toBe(python);
    expect(python.split("\n").slice(0, 3)).toEqual(["import numpy as np", "import integrate", `np.random.seed(${String(record.seed)})`]);
    expect(python).toContain(`N=1000, f_prior_h5='${SMALL}')`);
    expect((record.params as Record<string, unknown>).f_prior_h5).toBe(SMALL);
    expect(Object.keys(first.models)).toEqual(["M1", "M2", "M3"]);
    expect(first.models.M1!.shape).toEqual([1000, 91]);

    // the new file is in the PRIOR group, marked new; Open shows the PRIOR view with the provenance attribute
    const priorGroup = page.getByRole("region", { name: "PRIOR", exact: true });
    await expect(priorGroup.getByRole("button", { name: "PRIOR (1)" })).toBeVisible();
    await expect(priorGroup.getByRole("listitem").filter({ hasText: SMALL })).toContainText("new");
    await page.getByRole("button", { name: `Open ${SMALL}` }).click();
    await expect(page.getByRole("heading", { name: SMALL, level: 2 })).toBeFocused();
    await page.locator("summary", { hasText: "File details" }).click();
    const attributes = page.getByRole("table", { name: "Root attributes" });
    const row = attributes.getByRole("row").filter({ has: page.getByRole("rowheader", { name: "integrate_ui_provenance" }) });
    await expect(row).toContainText("integrate-ui-provenance/1");

    // back to the page: values kept, the name is taken now; the server places the second run at _2
    await page.getByRole("button", { name: "New prior..." }).first().click();
    await expect(page.getByRole("heading", { name: /^New prior/ })).toBeFocused();
    await expect(field(page, "N")).toHaveValue("1000");
    await expect(page.getByText(`A file named ${SMALL} already exists in this project.`)).toBeVisible();
    await expect(page.getByRole("button", { name: `Use ${SMALL_2}` })).toBeVisible();
    await page.getByRole("button", { name: "Run", exact: true }).click();
    await expect(done).toHaveText(new RegExp(`^Wrote ${SMALL_2.replace(/\./g, "\\.")} \\(.+\\)\\. ${SMALL.replace(/\./g, "\\.")} already existed\\.$`), {
      timeout: 60_000,
    });
    expect(entries(server.project)).toEqual([SMALL, SMALL_2]);
    const second = readPrior(join(server.project, SMALL_2)).provenance!;
    expect((second.params as Record<string, unknown>).f_prior_h5).toBe(SMALL_2);
    expect(String(second.call)).toContain(`f_prior_h5='${SMALL_2}')`);
    expect(second.seed, "a finished run draws a new seed (prior-generic.md §4)").not.toBe(record.seed);
  });

  test("Cancel of a large run leaves no file and no staging folder", async ({ page, server }) => {
    await openNewPrior(page);
    const n = field(page, "N");
    await n.fill("2000000");
    await n.blur();
    await expect(field(page, "output")).toHaveValue("PRIOR_layered_N2000000.h5");
    await expect(page.locator(".run-bar")).toContainText(/About .+, file about [\d,.]+ MB, memory about [\d.]+ GB\./, { timeout: 60_000 });
    await page.getByRole("button", { name: "Run", exact: true }).click();

    const confirm = page.getByRole("group", { name: "Cost estimate" });
    await expect(confirm).toBeVisible();
    await confirm.getByRole("button", { name: "Run anyway" }).click();
    // the library's progress_callback reports realizations; cancel once the library is writing
    await expect(page.locator(".run-bar")).toContainText(/Running: prior_model_layered: [\d,]+ of 2,000,000 realizations/, { timeout: 60_000 });
    expect(entries(server.project)).toEqual([STAGING]);
    await page.getByRole("button", { name: "Cancel" }).click();
    await expect(page.locator(".run-bar")).toContainText("Cancelled. Nothing was written.");
    await until(() => entries(server.project).length === 0, "the project folder is empty again (no PRIOR, no .integrate-ui-staging)");
    await expect(page.getByRole("button", { name: "Run", exact: true })).toBeVisible();
    await expect(page.getByRole("region", { name: "PRIOR", exact: true }).getByRole("button", { name: "PRIOR (0)" })).toBeVisible();
  });

  test.describe("read-only server", () => {
    test.use({ serverArgs: ["--read-only"] });

    test("hides Run, says why, still previews and copies the Python", async ({ page, server, context }) => {
      await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: server.url });
      await openNewPrior(page);
      await expect(previewImage(page)).toBeVisible();
      const bar = page.getByRole("group", { name: "Run" });
      await expect(bar).toContainText("This project is open read-only; nothing can be written.");
      await expect(bar.getByRole("button", { name: "Run", exact: true })).toHaveCount(0);
      await showPython(page, "the run");
      await bar.getByRole("button", { name: "Copy as Python" }).click();
      await expect(bar.locator(".python-fold [role=status]")).toHaveText("Copied.");
      const python = await page.evaluate(() => navigator.clipboard.readText());
      expect(python).toContain("integrate.prior_model_layered(");
      // Ctrl+Enter is Run: nothing may start
      await field(page, "N").focus();
      await page.keyboard.press("ControlOrMeta+Enter");
      await expect(bar).not.toContainText("Running");
      expect(entries(server.project)).toEqual([]);
    });
  });
});
