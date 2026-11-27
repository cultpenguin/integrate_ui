// Keyboard-only path of the New prior page (docs/design/module-form.md §7): open, Tab order, fill, open Advanced, fix
// a rule error through the error summary, Run, confirm, Cancel, Run, Open. No mouse, no element.focus(): only Tab,
// Shift+Tab, Enter, Space, Escape, Ctrl/Cmd+Enter and typing. The viewport is wider than 900 px, so the preview is a
// section without a Tab stop of its own (module-form §1).
import { entries, expect, focused, previewImage, tabTo, test } from "./fixtures";

const RUN = "ControlOrMeta+Enter";

/** Clear the focused text input and type `text` (keyboard only). */
async function retype(page: import("@playwright/test").Page, text: string): Promise<void> {
  await page.keyboard.press("ControlOrMeta+A");
  await page.keyboard.type(text);
}

test.describe.skip("New prior, keyboard only", () => { // New prior is hidden in the posterior-only UI (owner decision 2026-11-19); re-enable when App.tsx drops postOnly
  test("the module-form §7 path: Tab order, error summary, Run, Cancel, Run, Open", async ({ page, server }) => {
    // open: the header's New prior... is reached by Tab; focus goes to the page heading (§7.1)
    await tabTo(page, "button:New prior...", 10);
    await page.keyboard.press("Enter");
    const heading = page.getByRole("heading", { name: /^New prior/ });
    await expect(heading).toBeFocused();
    await expect(previewImage(page)).toBeVisible({ timeout: 60_000 });

    // Tab order (§7.2): module choice, preset, Apply, Reset, fields in schema order, Advanced, output, run bar,
    // preview controls, Close. ADR-0016: the run bar's Show Python summary takes Copy as Python's place (the button is
    // inside the closed disclosure, no Tab stop); the preview's folded calls add a summary after Model. Layered at its defaults: lay_dist uniform shows NLAY_min/NLAY_max, NLAY_deg is absent.
    // RHO_dist's docstring has more than one sentence since db571a7 (the 'lognormal' note): its More button
    // (module-form.md, `description`) follows the select.
    const order: string[] = [];
    for (let i = 0; i < 23; i++) {
      await page.keyboard.press("Tab");
      order.push(await focused(page));
    }
    expect(order).toEqual([
      "select:Generator",
      "select:Preset",
      "button:Apply",
      "button:Reset to library defaults",
      "select:lay_dist",
      "input:NLAY_min",
      "input:NLAY_max",
      "input:z_max [m]",
      "select:RHO_dist",
      "button:More",
      "input:RHO_min [Ω·m]",
      "input:RHO_max [Ω·m]",
      "input:N",
      "summary:Advanced (5)",
      "input:output",
      "button:More",
      "button:Run",
      "summary:Show Python for the run",
      "input:Auto",
      "button:Update",
      "select:Model",
      "summary:Show Python for the preview",
      "button:Close",
    ]);

    // the run's Show Python opens with Enter and with Space; then Copy as Python follows it in the Tab order (ADR-0016)
    const runFold = page.locator(".run-bar details.python-fold");
    for (const key of ["Enter", "Space"] as const) {
      await tabTo(page, "summary:Show Python for the run");
      await page.keyboard.press(key);
      await expect(runFold, `${key} opens Show Python`).toHaveAttribute("open", "");
      await expect(runFold.locator("pre")).toContainText("integrate.prior_model_layered(");
      await page.keyboard.press("Tab");
      expect(await focused(page)).toBe("button:Copy as Python");
      await page.keyboard.press("Shift+Tab");
      expect(await focused(page)).toBe("summary:Show Python for the run");
      await page.keyboard.press(key);
      await expect(runFold, `${key} closes Show Python`).not.toHaveAttribute("open");
      await page.keyboard.press("Tab");
      expect(await focused(page), "closed: Copy as Python has no Tab stop").toBe("input:Auto");
    }

    // back to the form with Shift+Tab; a rule error: NLAY_min 7 > NLAY_max 6
    await tabTo(page, "input:NLAY_min");
    await retype(page, "7");
    // Enter in a field does nothing (no implicit submit, §7.3)
    await page.keyboard.press("Enter");
    await expect(page.getByRole("group", { name: "Run" })).not.toContainText(/Running|Estimating/);
    await page.keyboard.press("Tab");
    await expect(page.getByText("NLAY_max must be at least NLAY_min (7).")).toBeVisible();

    // open Advanced with Space; its fields follow the summary in the Tab order
    await tabTo(page, /^summary:Advanced \(5\)/);
    await page.keyboard.press("Space");
    // the fields render on the details toggle event (a task later): wait for them, as a person would see them
    await expect(page.locator(".form-advanced [data-field=save_sparse]")).toBeVisible();
    await page.keyboard.press("Tab");
    // Advanced keeps the group order: Layers (save_sparse), Depth grid (dz), Resistivity (RHO_threshold), Size and output
    expect(await focused(page)).toBe("input:save_sparse");
    await tabTo(page, "input:seed");

    // Ctrl/Cmd+Enter anywhere in the form = Run; refused: the error summary takes the focus (§3, §7.4)
    await page.keyboard.press(RUN);
    const summary = page.getByRole("heading", { name: "1 field needs attention" });
    await expect(summary).toBeFocused();
    await page.keyboard.press("Tab");
    expect(await focused(page)).toBe("button:NLAY_max: NLAY_max must be at least NLAY_min (7).");
    await page.keyboard.press("Enter");
    expect(await focused(page)).toBe("input:NLAY_max");
    await retype(page, "8");
    await expect(page.getByRole("alert").filter({ hasText: "needs attention" })).toHaveCount(0);

    // a large run: Ctrl/Cmd+Enter in a field opens the confirm group and leaves the focus in the field; Do not run
    // returns the focus to Run (§5, §7.4)
    await tabTo(page, "input:N");
    await retype(page, "2000000");
    await page.keyboard.press("Tab");
    const bar = page.getByRole("group", { name: "Run" });
    await expect(bar).toContainText(/About .+, file about/, { timeout: 60_000 });
    await page.keyboard.press("Shift+Tab");
    expect(await focused(page)).toBe("input:N");
    await page.keyboard.press(RUN);
    const confirm = page.getByRole("group", { name: "Cost estimate" });
    await expect(confirm).toBeVisible();
    expect(await focused(page)).toBe("input:N");
    await tabTo(page, "button:Do not run");
    await page.keyboard.press("Enter");
    await expect(confirm).toBeHidden();
    const run = page.getByRole("button", { name: "Run", exact: true });
    await expect(run).toBeFocused();

    // Enter on Run: the focused button unmounts, the focus goes to the confirm group (WCAG 2.4.3); Escape there is
    // Do not run and returns the focus to Run (§7.3)
    await page.keyboard.press("Enter");
    await expect(confirm).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(confirm).toBeHidden();
    await expect(run).toBeFocused();

    // Run again, confirm with Run anyway: the focus goes to Cancel; Cancel returns it to Run
    await page.keyboard.press("Enter");
    await expect(confirm).toBeFocused();
    await page.keyboard.press("Tab");
    expect(await focused(page)).toBe("button:Run anyway");
    await page.keyboard.press("Enter");
    await expect(bar).toContainText(/Running: prior_model_layered/, { timeout: 30_000 });
    await expect(page.getByRole("button", { name: "Cancel", exact: true })).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(bar).toContainText("Cancelled. Nothing was written.");
    await expect(run).toBeFocused();
    await expect.poll(() => entries(server.project), { timeout: 30_000 }).toEqual([]);

    // a small run, then Open: the file view's heading takes the focus (§7.4)
    await tabTo(page, "input:N");
    await retype(page, "1000");
    await page.keyboard.press(RUN);
    await expect(bar).toContainText("Wrote PRIOR_layered_N1000.h5", { timeout: 60_000 });
    await tabTo(page, "button:Open PRIOR_layered_N1000.h5");
    await page.keyboard.press("Enter");
    await expect(page.getByRole("heading", { name: "PRIOR_layered_N1000.h5", level: 2 })).toBeFocused();
  });

  test("every control shows a visible focus outline, light and dark (§7.5)", async ({ page }) => {
    for (const scheme of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme: scheme });
      await tabTo(page, "button:New prior...", 10);
      await page.keyboard.press("Enter");
      await expect(page.getByRole("heading", { name: /^New prior/ })).toBeFocused();
      await expect(previewImage(page)).toBeVisible({ timeout: 60_000 });
      const missing: string[] = [];
      for (let i = 0; i < 30 && (await focused(page)) !== "button:Close"; i++) {
        await page.keyboard.press("Tab");
        const outline = await page.evaluate(() => {
          const el = document.activeElement as HTMLElement;
          const s = getComputedStyle(el);
          return { width: parseFloat(s.outlineWidth), style: s.outlineStyle, visible: el.matches(":focus-visible") };
        });
        if (!(outline.visible && outline.style !== "none" && outline.width > 0)) missing.push(`${await focused(page)} ${JSON.stringify(outline)}`);
      }
      expect(missing, `${scheme}: controls without a focus outline`).toEqual([]);
      await page.getByRole("button", { name: "Close", exact: true }).press("Enter");
    }
  });

  // module-form §7.3: "Escape in the confirm group = Do not run", also from a button inside the group.
  test("Escape in the confirm group is Do not run", async ({ page }) => {
    await tabTo(page, "button:New prior...", 10);
    await page.keyboard.press("Enter");
    await expect(page.getByRole("heading", { name: /^New prior/ })).toBeFocused();
    await tabTo(page, "input:N");
    await retype(page, "2000000");
    await page.keyboard.press("Tab");
    await expect(page.getByRole("group", { name: "Run" })).toContainText(/About .+, file about/, { timeout: 60_000 });
    await page.keyboard.press(RUN);
    const confirm = page.getByRole("group", { name: "Cost estimate" });
    await expect(confirm).toBeVisible();
    await tabTo(page, "button:Run anyway");
    await page.keyboard.press("Escape");
    await expect(confirm).toBeHidden({ timeout: 2_000 });
    await expect(page.getByRole("group", { name: "Run" })).not.toContainText(/Running/);
    await expect(page.getByRole("button", { name: "Run", exact: true })).toBeFocused();
  });

  // The focused Run button unmounts when the confirm group appears, and Run anyway unmounts when the run starts; the
  // focus must not fall back to <body> (WCAG 2.4.3): it goes to the confirm group, then to Cancel.
  test("Run and Run anyway keep the focus in the run bar", async ({ page }) => {
    await tabTo(page, "button:New prior...", 10);
    await page.keyboard.press("Enter");
    await expect(page.getByRole("heading", { name: /^New prior/ })).toBeFocused();
    await tabTo(page, "input:N");
    await retype(page, "2000000");
    await page.keyboard.press("Tab");
    const bar = page.getByRole("group", { name: "Run" });
    await expect(bar).toContainText(/About .+, file about/, { timeout: 60_000 });
    await tabTo(page, "button:Run");
    await page.keyboard.press("Enter");
    await expect(page.getByRole("group", { name: "Cost estimate" })).toBeVisible();
    expect(await bar.evaluate((el) => el.contains(document.activeElement)), "focus after Run opened the confirm").toBe(true);
    await expect(page.getByRole("group", { name: "Cost estimate" })).toBeFocused();
    await tabTo(page, "button:Run anyway");
    await page.keyboard.press("Enter");
    await expect(bar).toContainText(/Running/, { timeout: 30_000 });
    expect(await bar.evaluate((el) => el.contains(document.activeElement)), "focus after Run anyway").toBe(true);
    await expect(page.getByRole("button", { name: "Cancel", exact: true })).toBeFocused();
  });
});
