// The 3D tab's "Transparency from uncertainty" (docs/design/view-3d.md §3.1, §2 caption note and overlay, §3 hover
// readout, §4 summary, §5 rebuild rules, §7 view state) end to end: the real voronoi3d job builds post.h5 of
// make_view3d_project.py (80 soundings; /M1 log-scale Resistivity with LogStd and Std and 7 cells without an
// uncertainty, /M2 discrete with Entropy), the browser draws it with WebGL, and every text is read from the page.
// The expected p5 / p95 come from the fixture's own numpy (`--expect`), not from the app.
import { expect, test, type Page } from "./fixtures";
import { build3d, canvasGroup, expectedOf, fmt3, hover, hoverPrism, panel, setSlider, summary, unc, VIEW3D_PROJECT, type Expected } from "./view3d";

test.use({ projectScript: VIEW3D_PROJECT, permissions: ["clipboard-read", "clipboard-write"] });

const NOTE = (stat: string, im: number) =>
  `Transparency from ${stat} (/M${im}/${stat}, integrate_posterior_stats) is a display option of this app: plot_voronoi_3d ` +
  "has no such option, so this picture is not the library figure. Faded colours mix with what is behind them; read values " +
  "from the hover readout.";
const LABEL = "M1 Resistivity Median";
const MISSING = (n: number, stat: string) => `${n} cells have no ${stat} value and are never faded.`;

interface ViewState {
  kind: string;
  version: number;
  grid: { im: number; key: string; stride: number };
  uncertainty_opacity?: { on: boolean; stat: string; range: [number, number] | null; strength: number };
}

/** "Copy view state", then the clipboard's JSON (§6, §7). */
async function copiedState(page: Page): Promise<ViewState> {
  await page.evaluate(() => navigator.clipboard.writeText(""));
  await panel(page).getByRole("button", { name: "Copy view state" }).click();
  await expect(panel(page).locator(".view3d-downloads [role=status]").first()).toHaveText("Copied.");
  return JSON.parse(await page.evaluate(() => navigator.clipboard.readText())) as ViewState;
}

// The number of opacity levels the renderer quantises u into (UNCERTAINTY_LEVELS in src/web/src/viz/voronoi3d/uncertainty.ts).
const K = 16;

/**
 * The readout's drawn opacity is the §3.1 rule on the readout's own σ, quantised: `1 - s j / (K - 1)` with
 * `j = round(u (K - 1))`, `u = clamp((σ - lo) / (hi - lo), 0, 1)`. The readout shows σ to 3 significant digits, so
 * every j the rounded σ allows is accepted. A NaN uncertainty reads `no value (drawn opaque)` instead.
 */
function ruleOpacityHolds(text: string, range: [number, number], s: number): boolean {
  if (/; uncertainty \((LogStd|Std)\): no value \(drawn opaque\)$/.test(text)) return true;
  const m = /; (?:LogStd|Std) ([\d.e+-]+)(?: decades)?, opacity ([01]\.\d\d)$/.exec(text);
  if (m === null) return false;
  const sigma = Number(m[1]);
  const alpha = Number(m[2]);
  const half = 0.5 * 10 ** (Math.floor(Math.log10(Math.abs(sigma))) - 2);
  const level = (v: number) => Math.round(Math.min(1, Math.max(0, (v - range[0]) / (range[1] - range[0]))) * (K - 1));
  for (let j = level(sigma - half); j <= level(sigma + half); j++) if (Math.abs(1 - (s * j) / (K - 1) - alpha) <= 0.0051) return true;
  return false;
}

function expectRuleOpacity(text: string, range: [number, number], s: number): void {
  expect(ruleOpacityHolds(text, range, s), `the drawn opacity of "${text}" at strength ${s}`).toBe(true);
}

const badge = (page: Page) => canvasGroup(page).locator(".viz3d__badge");
const note = (page: Page) => panel(page).locator(".view3d-uncertainty-note");

/** The continuous rail at the default range of `stat` (outputs, aria-valuetext, hint, summary). */
async function atDefaultRange(page: Page, stat: "LogStd" | "Std", e: Expected, strength: string): Promise<void> {
  const u = unc(page);
  const [p5, p95] = e[stat].percentiles;
  const unit = stat === "LogStd" ? " decades" : "";
  await expect(u.output("Solid below")).toHaveText(fmt3(p5));
  await expect(u.output("Faded above")).toHaveText(fmt3(p95));
  await expect(u.low).toHaveAttribute("aria-valuetext", `${stat} ${fmt3(p5)}${unit}`);
  await expect(u.high).toHaveAttribute("aria-valuetext", `${stat} ${fmt3(p95)}${unit}`);
  await expect(u.strength).toHaveAttribute("aria-valuetext", `strength ${strength}`);
  const opacity = (1 - Number(strength)).toFixed(2);
  await expect(u.hint).toHaveText(
    `Solid at ${stat} ${fmt3(p5)}${unit} or less; opacity ${opacity} at ${fmt3(p95)}${unit} or more. ${MISSING(e.n_unc_missing, stat)}`,
  );
  await expect(summary(page)).toContainText(
    `; outside opacity 0.05. Transparency from ${stat} ${fmt3(p5)} to ${fmt3(p95)}${unit}, strength ${strength}. ${MISSING(e.n_unc_missing, stat)} Vertical exaggeration 10×.`,
  );
}

test("continuous model: tick, strength, range, Default range, Std <-> LogStd rebuild, hover, note, summary, view state", async ({ page, server }) => {
  test.setTimeout(240_000);
  const e = expectedOf(server.project);
  expect(e.n_unc_missing).toBe(7);
  await build3d(page, 1);
  const u = unc(page);

  // ---- off (the default): the rows are shown but disabled, nothing in the texts ----
  await expect(u.checkbox).not.toBeChecked();
  await expect(u.checkbox).toBeEnabled();
  for (const control of [u.stat, u.low, u.high, u.defaultRange, u.strength]) await expect(control).toBeDisabled();
  await expect(u.stat).toHaveValue("LogStd"); // auto: a log-scale model with LogStd
  await expect(u.legend).toHaveText("Uncertainty range (LogStd, decades)");
  await expect(badge(page)).toHaveText(["Vertical exaggeration 10×"]);
  await expect(note(page)).toHaveCount(0);
  await expect(summary(page)).toContainText("; outside opacity 0.05. Vertical exaggeration 10×.");
  await expect(summary(page)).not.toContainText("Transparency");
  const offHover = await hoverPrism(page);
  expect(offHover).toMatch(/^M1 Resistivity Median: [\d.]+ \(sounding #\d+, line \d+, layer \d+: depth .* m\)$/);
  // the Show Python fold holds both library calls, the uncertainty one with key="LogStd" (§2)
  await panel(page).locator('summary[aria-label="Show Python for the 3D build"]').click();
  const call = panel(page).locator(".view3d-call pre");
  await expect(call).toContainText('key="Median"');
  await expect(call).toContainText('key="LogStd"');
  const off = await copiedState(page);
  expect(off.uncertainty_opacity).toEqual({ on: false, stat: "LogStd", range: e.LogStd.percentiles, strength: 0.8 });

  // ---- on: overlay, caption note, hint, summary, outputs at the default range p5 / p95 ----
  await u.checkbox.check();
  for (const control of [u.stat, u.low, u.high, u.defaultRange, u.strength]) await expect(control).toBeEnabled();
  await expect(badge(page)).toHaveText(["Vertical exaggeration 10×", "Faded by LogStd (app option)"]);
  await expect(note(page)).toHaveText(NOTE("LogStd", 1));
  await expect(note(page).locator("code")).toHaveText("/M1/LogStd");
  await expect(u.output("Strength")).toHaveText("0.80");
  await atDefaultRange(page, "LogStd", e, "0.8");

  // hover readout: the cell's LogStd and its drawn opacity (or the explicit no-value text)
  await page.mouse.move(0, 0);
  await expect(hover(page)).toHaveText("Point at a prism to read its value.");
  const onHover = await hoverPrism(page);
  expect(onHover).toMatch(/^M1 Resistivity Median: [\d.]+ \(sounding #\d+, .* m\); (LogStd [\d.]+ decades, opacity [01]\.\d\d|uncertainty \(LogStd\): no value \(drawn opaque\))$/);
  expectRuleOpacity(onHover, e.LogStd.percentiles, 0.8);

  // ---- Strength: keyboard steps of 0.05, 0 (nothing fades) and 1 (hidden) ----
  await u.strength.focus();
  for (let i = 0; i < 3; i++) await page.keyboard.press("ArrowLeft");
  await expect(u.output("Strength")).toHaveText("0.65");
  await expect(u.strength).toHaveAttribute("aria-valuetext", "strength 0.65");
  await expect(u.hint).toContainText("; opacity 0.35 at ");
  await expect(summary(page)).toContainText(", strength 0.65. ");
  // the same cell is still under the pointer: its readout follows the strength (1 - 0.65 j / 15)
  await expect(hover(page)).toContainText(onHover.slice(0, onHover.indexOf(";")));
  await expect.poll(async () => ruleOpacityHolds((await hover(page).textContent()) ?? "", e.LogStd.percentiles, 0.65)).toBe(true);
  await page.keyboard.press("Home");
  await expect(u.output("Strength")).toHaveText("0.00");
  await expect(u.strength).toHaveAttribute("aria-valuetext", "0, no fading");
  await expect(u.hint).toHaveText(`Strength 0: nothing fades. ${MISSING(7, "LogStd")}`);
  await page.keyboard.press("End");
  await expect(u.output("Strength")).toHaveText("1.00");
  await expect(u.hint).toContainText(" or less; hidden at ");
  await setSlider(page, "Strength", 0.75);
  await expect(u.output("Strength")).toHaveText("0.75");
  await atDefaultRange(page, "LogStd", e, "0.75");

  // ---- the range: Solid below up, Faded above down to it (the handles cannot cross), Default range back ----
  await u.low.focus();
  for (let i = 0; i < 20; i++) await page.keyboard.press("ArrowRight");
  const raised = Number(await u.output("Solid below").textContent());
  expect(raised).toBeGreaterThan(Number(fmt3(e.LogStd.percentiles[0])));
  await expect(u.hint).toContainText(`Solid at LogStd ${fmt3(raised)} decades or less; `);
  await expect(u.low).toHaveAttribute("aria-valuetext", `LogStd ${fmt3(raised)} decades`);
  await u.high.focus();
  await page.keyboard.press("Home");
  await expect(u.output("Faded above")).toHaveText(await u.output("Solid below").textContent() as string);
  await expect(u.hint).toContainText(`Solid at LogStd ${fmt3(raised)} decades or less; opacity 0.25 at ${fmt3(raised)} decades or more.`);
  await expect(summary(page)).toContainText(`Transparency from LogStd ${fmt3(raised)} to ${fmt3(raised)} decades, strength 0.75.`);
  await page.keyboard.press("End");
  await expect(u.output("Faded above")).toHaveText(fmt3(e.LogStd.range[1]));
  const moved = await copiedState(page);
  expect(moved.uncertainty_opacity?.range?.[1]).toBeCloseTo(e.LogStd.range[1], 6);
  await u.defaultRange.click();
  await atDefaultRange(page, "LogStd", e, "0.75");
  const state = await copiedState(page);
  expect(state.kind).toBe("integrate_ui.voronoi3d_view");
  expect(state.version).toBe(1);
  expect(state.grid).toMatchObject({ im: 1, key: "Median", stride: 1 });
  expect(state.uncertainty_opacity).toEqual({ on: true, stat: "LogStd", range: e.LogStd.percentiles, strength: 0.75 });

  // ---- Std: a rebuild of the shown model; on and strength kept, the range reset to Std's p5 / p95 ----
  // with the keyboard, as §3.1 says "Focus stays on the select" (a closed select takes ArrowDown in Chromium on Linux)
  await u.stat.focus();
  await page.keyboard.press("ArrowDown");
  await expect(u.legend).toHaveText(`Uncertainty range (Std, unit of ${LABEL})`, { timeout: 90_000 });
  await expect(u.stat).toHaveValue("Std");
  await expect(u.stat).toBeFocused();
  await expect(u.checkbox).toBeChecked();
  await expect(u.output("Strength")).toHaveText("0.75");
  await atDefaultRange(page, "Std", e, "0.75");
  await expect(badge(page)).toHaveText(["Vertical exaggeration 10×", "Faded by Std (app option)"]);
  await expect(note(page)).toHaveText(NOTE("Std", 1));
  await expect(call).toContainText('key="Std"');
  await expect(panel(page).locator(".app-status", { hasText: "The settings changed" })).toHaveCount(0); // not stale
  expect((await copiedState(page)).uncertainty_opacity).toEqual({ on: true, stat: "Std", range: e.Std.percentiles, strength: 0.75 });
  // Std spans more than two decades here: its slider is log-spaced, both ends exact
  await u.low.focus();
  await page.keyboard.press("Home");
  await expect(u.output("Solid below")).toHaveText(fmt3(e.Std.range[0]));
  await u.high.focus();
  await page.keyboard.press("End");
  await expect(u.output("Faded above")).toHaveText(fmt3(e.Std.range[1]));
  await page.mouse.move(0, 0);
  expect(await hoverPrism(page)).toMatch(/; (Std [\d.]+, opacity [01]\.\d\d|uncertainty \(Std\): no value \(drawn opaque\))$/);

  // ---- back to LogStd (another rebuild): the range is LogStd's p5 / p95 again ----
  await u.stat.focus();
  await page.keyboard.press("ArrowUp");
  await expect(u.legend).toHaveText("Uncertainty range (LogStd, decades)", { timeout: 90_000 });
  await atDefaultRange(page, "LogStd", e, "0.75");

  // ---- off again: every addition is gone, the view state keeps the field with on: false ----
  await u.checkbox.uncheck();
  await expect(badge(page)).toHaveText(["Vertical exaggeration 10×"]);
  await expect(note(page)).toHaveCount(0);
  await expect(summary(page)).not.toContainText("Transparency");
  await page.mouse.move(0, 0);
  expect(await hoverPrism(page)).not.toContain("; LogStd");
  expect((await copiedState(page)).uncertainty_opacity).toEqual({ on: false, stat: "LogStd", range: e.LogStd.percentiles, strength: 0.75 });
});

test("discrete model: Entropy, no statistic or range, strength texts, hover, note, summary, view state", async ({ page }) => {
  test.setTimeout(180_000);
  await build3d(page, 2);
  const u = unc(page);
  await expect(u.checkbox).not.toBeChecked();
  await expect(u.stat).toHaveCount(0);
  await expect(u.low).toHaveCount(0);
  await expect(u.high).toHaveCount(0);
  await expect(u.defaultRange).toHaveCount(0);

  await u.checkbox.check();
  await expect(u.output("Strength")).toHaveText("0.80");
  await expect(u.hint).toHaveText("Opacity 1 at entropy 0, down to 0.20 at entropy 1.");
  await expect(summary(page)).toContainText("; outside opacity 0.05. Transparency from Entropy, strength 0.8. Vertical exaggeration 10×.");
  await expect(badge(page)).toHaveText(["Vertical exaggeration 10×", "Faded by Entropy (app option)"]);
  await expect(note(page)).toHaveText(NOTE("Entropy", 2));
  expect(await hoverPrism(page)).toMatch(/^M2 Lithology Mode: \d \w+ \(sounding #\d+, .* m\); Entropy [01]\.\d\d, opacity [01]\.\d\d$/);

  await u.strength.focus();
  await page.keyboard.press("End");
  await expect(u.hint).toHaveText("Opacity 1 at entropy 0, down to hidden at entropy 1.");
  await page.keyboard.press("Home");
  await expect(u.hint).toHaveText("Strength 0: nothing fades.");
  await expect(summary(page)).toContainText("Transparency from Entropy, strength 0.");
  await setSlider(page, "Strength", 0.5);
  await expect(u.hint).toHaveText("Opacity 1 at entropy 0, down to 0.50 at entropy 1.");
  expect((await copiedState(page)).uncertainty_opacity).toEqual({ on: true, stat: "Entropy", range: null, strength: 0.5 });
});

test("a model without uncertainty: the checkbox is disabled and says why", async ({ page }) => {
  await build3d(page, 3);
  const u = unc(page);
  await expect(u.checkbox).toBeDisabled();
  await expect(u.checkbox).not.toBeChecked();
  await expect(u.reason).toHaveText("This posterior has no LogStd or Std for M3: run integrate_posterior_stats to add them.");
  await expect(u.checkbox).toHaveAttribute("aria-describedby", (await u.reason.getAttribute("id")) as string);
  await expect(u.strength).toHaveCount(0);
});
