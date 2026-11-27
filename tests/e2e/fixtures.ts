// Shared Playwright fixtures (owner: qa). Every test gets its own server process and its own empty project folder:
// `uv run --no-sync integrate-ui serve <tmp> --port 0 [--read-only]`, serving the built UI (src/web/dist). Nothing is
// shared between tests: no job, preview cache or project state leaks from one test into the next.
import { test as base, expect, type Page } from "@playwright/test";
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const SERVING = /integrate-ui serving on (http:\/\/127\.0\.0\.1:\d+)/;

export interface Server {
  url: string;
  /** The project folder the server opened at startup (empty at first). */
  project: string;
  /** Everything the server printed so far (stdout and stderr). */
  log: () => string;
}

/** Start `integrate-ui serve` on a free port with `project` open; resolves once it prints its URL. */
export async function startServer(project: string, extra: string[] = []): Promise<{ server: Server; stop: () => Promise<void> }> {
  const command = process.env.INTEGRATE_UI_E2E_SERVE ?? "uv run --no-sync integrate-ui";
  const [bin, ...pre] = command.split(" ");
  const child: ChildProcess = spawn(bin!, [...pre, "serve", project, "--port", "0", ...extra], {
    cwd: REPO,
    // its own process group, so `uv run` and the server below it stop together
    detached: true,
    env: { ...process.env, OPENBLAS_NUM_THREADS: "1", OMP_NUM_THREADS: "1", MPLBACKEND: "Agg" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let out = "";
  const url = await new Promise<string>((ok, fail) => {
    const timer = setTimeout(() => fail(new Error(`the server did not start within 60 s:\n${out}`)), 60_000);
    const onData = (chunk: Buffer) => {
      out += chunk.toString();
      const m = SERVING.exec(out);
      if (m) {
        clearTimeout(timer);
        ok(m[1]!);
      }
    };
    child.stdout!.on("data", onData);
    child.stderr!.on("data", onData);
    child.on("exit", (code) => {
      clearTimeout(timer);
      fail(new Error(`the server exited with ${code}:\n${out}`));
    });
  });
  const stop = async () => {
    if (child.exitCode !== null || child.pid === undefined) return;
    const exited = new Promise<void>((ok) => child.once("exit", () => ok()));
    try {
      process.kill(-child.pid, "SIGTERM");
    } catch {
      return;
    }
    const timer = setTimeout(() => {
      try {
        process.kill(-child.pid!, "SIGKILL");
      } catch {
        /* gone */
      }
    }, 10_000);
    await exited;
    clearTimeout(timer);
  };
  return { server: { url, project, log: () => out }, stop };
}

/** The entries of a folder, hidden ones included, sorted. */
export function entries(folder: string): string[] {
  return readdirSync(folder).sort();
}

/**
 * `projectScript`: a Python script in tests/e2e run with the project folder as its argument before the server starts
 * (e.g. `make_explore_project.py`); null leaves the project empty. `projectArgs` follow the folder on its command line.
 */
type Options = { serverArgs: string[]; theme: "light" | "dark"; projectScript: string | null; projectArgs: string[] };
type Fixtures = { server: Server };

export const test = base.extend<Options & Fixtures>({
  serverArgs: [[], { option: true }],
  theme: ["light", { option: true }],
  projectScript: [null, { option: true }],
  projectArgs: [[], { option: true }],
  server: async ({ serverArgs, projectScript, projectArgs }, use) => {
    const project = mkdtempSync(join(tmpdir(), "integrate-ui-e2e-"));
    if (projectScript !== null) runPython(join(REPO, "tests/e2e", projectScript), project, ...projectArgs);
    const { server, stop } = await startServer(project, serverArgs);
    try {
      await use(server);
    } finally {
      await stop();
      rmSync(project, { recursive: true, force: true });
    }
  },
  page: async ({ page, server, theme }, use) => {
    await page.emulateMedia({ colorScheme: theme, reducedMotion: "reduce" });
    await page.goto(server.url);
    // the project the server opened at startup is shown (posterior-only UI: its file list heading is POSTERIOR files)
    await expect(page.getByRole("heading", { name: /^POSTERIOR files/ })).toBeVisible({ timeout: 30_000 });
    await use(page);
  },
});

// re-exported: the specs under tests/a11y and tests/visual cannot resolve @playwright/test themselves (it is
// installed in tests/e2e/node_modules), so every import of theirs goes through this file
export { expect, type Page };

/** Open the `New prior` page from the project header; waits until the form and its first preview are there. */
export async function openNewPrior(page: Page, { waitForPreview = true } = {}): Promise<void> {
  await page.getByRole("button", { name: "New prior..." }).first().click();
  await expect(page.getByRole("heading", { name: /^New prior/ })).toBeFocused();
  await expect(page.getByLabel("Generator")).toHaveValue("prior_model_layered");
  if (waitForPreview) await expect(previewImage(page)).toBeVisible({ timeout: 60_000 });
}

/**
 * Open the folded Python of `subject` (ADR-0016: `<details class="python-fold">` with the summary named
 * `Show Python for {subject}`) and wait until it is open.
 */
export async function showPython(page: Page, subject: "the run" | "the preview" | "the section" | "the 3D build" | "the figure"): Promise<void> {
  const summary = page.locator(`summary[aria-label="Show Python for ${subject}"]`);
  await summary.click();
  await expect(summary.locator("xpath=..")).toHaveAttribute("open", "");
}

export const previewImage = (page: Page) => page.getByRole("img", { name: /^Preview: the library figure of/ });

/** The form control of a library argument: its label is the argument name, plus ` [unit]` when it has one. */
export const field = (page: Page, name: string) =>
  page.locator(".module-form").getByLabel(new RegExp(`^${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}( \\[[^\\]]+\\])?$`));

export interface PriorFile {
  provenance: Record<string, unknown> | null;
  models: Record<string, { shape: number[]; dtype: string; sha256: string }>;
  attributes: string[];
}

/** The provenance and the `/M*` digests of a PRIOR the app wrote (read_prior.py, h5py). */
export function readPrior(path: string): PriorFile {
  return JSON.parse(runPython(join(REPO, "tests/e2e/read_prior.py"), path)) as PriorFile;
}

/** Run a qa Python script (`INTEGRATE_UI_E2E_PYTHON`, default `uv run --no-sync python`); returns its stdout. */
function runPython(script: string, ...args: string[]): string {
  const command = process.env.INTEGRATE_UI_E2E_PYTHON ?? "uv run --no-sync python";
  const [bin, ...pre] = command.split(" ");
  return execFileSync(bin!, [...pre, script, ...args], { cwd: REPO, encoding: "utf-8" });
}

/** Wait until `check()` holds (file-system state the page does not show). */
export async function until(check: () => boolean, what: string, timeout = 30_000): Promise<void> {
  await expect.poll(check, { message: what, timeout }).toBe(true);
}

/** A short name of the focused element: its label, aria-label or text (what a screen reader would start with). */
export async function focused(page: Page): Promise<string> {
  return page.evaluate(() => {
    const el = document.activeElement as HTMLElement | null;
    if (el === null || el === document.body) return "<body>";
    const labelled = el.getAttribute("aria-labelledby");
    const byId = labelled === null ? null : document.getElementById(labelled)?.textContent;
    const label = (el as HTMLInputElement).labels?.[0]?.textContent ?? el.getAttribute("aria-label") ?? byId ?? el.textContent ?? "";
    return `${el.tagName.toLowerCase()}:${label.replace(/\s+/g, " ").trim()}`;
  });
}

/** Press Tab (only Tab) until the focused element's short name matches; fails after `max` presses. */
export async function tabTo(page: Page, name: string | RegExp, max = 40): Promise<void> {
  const matches = (s: string) => (typeof name === "string" ? s === name : name.test(s));
  const seen: string[] = [];
  for (let i = 0; i < max; i++) {
    const now = await focused(page);
    if (matches(now)) return;
    seen.push(now);
    await page.keyboard.press("Tab");
  }
  throw new Error(`Tab never reached ${String(name)}; focus went through:\n${seen.join("\n")}`);
}

export { default as AxeBuilder } from "@axe-core/playwright";
