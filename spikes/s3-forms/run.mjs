// Spike S3 harness: bundle sizes (esbuild) + behaviour/a11y checks of both renderers in jsdom with axe-core.
// Run: node run.mjs   (after: uv run python specs.py   and   npm install)
import { build } from "esbuild";
import { gzipSync } from "node:zlib";
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { JSDOM } from "jsdom";
import { pathToFileURL } from "node:url";

mkdirSync("dist", { recursive: true });
const common = { bundle: true, write: false, jsx: "automatic", loader: { ".jsx": "jsx" },
  define: { "process.env.NODE_ENV": '"production"' }, minify: true, format: "esm", platform: "browser", logLevel: "error" };
const report = { sizes: {}, checks: {} };

// ---- sizes -------------------------------------------------------------------------------
for (const name of ["baseline", "custom", "rjsf"]) {
  for (const reactExternal of [false, true]) {
    const r = await build({ ...common, entryPoints: [`src/entry-${name}.jsx`],
      external: reactExternal ? ["react", "react-dom", "react-dom/client", "react/jsx-runtime"] : [] });
    const bytes = r.outputFiles[0].contents;
    report.sizes[`${name}${reactExternal ? " (react external)" : " (standalone)"}`] =
      { min_kB: +(bytes.length / 1024).toFixed(1), gzip_kB: +(gzipSync(bytes).length / 1024).toFixed(1) };
  }
}

// ---- behaviour + a11y in jsdom -----------------------------------------------------------
await build({ entryPoints: ["src/test-entry.jsx"], bundle: true, outfile: "dist/test-bundle.mjs", jsx: "automatic",
  loader: { ".jsx": "jsx" }, define: { "process.env.NODE_ENV": '"development"' }, format: "esm", platform: "node",
  banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" }, logLevel: "error" });

const dom = new JSDOM("<!doctype html><html lang='en'><body></body></html>", { pretendToBeVisual: true, url: "http://localhost/" });
for (const k of Object.getOwnPropertyNames(dom.window)) if (!(k in globalThis)) { try { globalThis[k] = dom.window[k]; } catch {} }
globalThis.window = dom.window; globalThis.document = dom.window.document;
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const lib = await import(pathToFileURL("dist/test-bundle.mjs").href);
const { React, act, createRoot, CustomApp, RjsfApp } = lib;
const axeSource = readFileSync("node_modules/axe-core/axe.min.js", "utf8");
dom.window.eval(axeSource);

const specs = { prior: "schemas/prior_model_layered.json", rej: "schemas/integrate_rejection.json", plot: "schemas/plot_profile.json" };
const load = (p) => JSON.parse(readFileSync(p, "utf8"));
const $ = (root, sel) => root.querySelector(sel);
const text = (el) => (el ? el.textContent.replace(/\s+/g, " ").trim() : null);

async function setValue(el, v) {
  // rjsf encodes <option value> (index by default); choose by label so both renderers are driven identically.
  if (el.tagName === "SELECT") { const o = [...el.options].find((o) => o.textContent === String(v)); if (o) v = o.value; }
  await act(async () => {
    const proto = el.tagName === "SELECT" ? dom.window.HTMLSelectElement.prototype : dom.window.HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, "value").set.call(el, String(v));
    el.dispatchEvent(new dom.window.Event(el.tagName === "SELECT" ? "change" : "input", { bubbles: true }));
  });
}
const click = (el) => act(async () => { el.click(); });

async function mount(renderer, name) {
  const host = document.createElement("div"); document.body.appendChild(host);
  const root = createRoot(host);
  const spec = load(specs[name]);
  await act(async () => { root.render(renderer === "custom" ? React.createElement(CustomApp, { schema: spec }) : React.createElement(RjsfApp, { spec })); });
  return { host, root, spec };
}
const unmount = async ({ host, root }) => { await act(async () => root.unmount()); host.remove(); };

const controls = (h) => [...h.querySelectorAll("input,select,textarea")];
const fieldCount = (h) => h.querySelectorAll("[data-field]").length;

for (const renderer of ["custom", "rjsf"]) {
  const R = (report.checks[renderer] = {});
  // default state per spec
  for (const name of Object.keys(specs)) {
    const m = await mount(renderer, name);
    const h = m.host, total = Object.keys(m.spec.properties).length;
    const details = [...h.querySelectorAll("details")];
    R[`${name}: fields in DOM / schema fields`] = `${fieldCount(h)} / ${total}`;
    R[`${name}: details count, open by default`] = `${details.length}, ${details.filter((d) => d.open).length}`;
    R[`${name}: advanced controls inside <details>`] = details.reduce((n, d) => n + d.querySelectorAll("[data-field]").length, 0);
    R[`${name}: schema fields with x-advanced / x-visible-if`] =
      `${Object.values(m.spec.properties).filter((p) => p["x-advanced"]).length} / ${Object.values(m.spec.properties).filter((p) => p["x-visible-if"]).length}`;
    await unmount(m);
  }
  // prior: visible-if, units, cross-field
  {
    const m = await mount(renderer, "prior"); const h = m.host;
    R["prior: NLAY_deg hidden while lay_dist=uniform"] = !$(h, "[data-field=NLAY_deg]");
    await setValue(h.querySelector("[data-field=lay_dist] select"), "chi2");
    R["prior: NLAY_deg shown after lay_dist=chi2"] = !!$(h, "[data-field=NLAY_deg]");
    R["prior: unit text next to RHO_min / dz"] = `${text($(h, "[data-field=RHO_min] .unit"))} / ${text($(h, "[data-field=dz] .unit"))}`;
    await setValue($(h, "[data-field=NLAY_min] input"), 5);
    await setValue($(h, "[data-field=NLAY_max] input"), 3);
    R["prior: cross-field error (NLAY_min=5 > NLAY_max=3)"] = text($(h, "[data-field=NLAY_max] .err"));
    const inv = $(h, "[data-field=NLAY_max] input");
    R["prior: invalid input has aria-invalid=true"] = inv.getAttribute("aria-invalid") === "true";
    R["prior: error list has role=alert"] = $(h, "[data-field=NLAY_max] .err")?.getAttribute("role") === "alert";
    await setValue($(h, "[data-field=NLAY_max] input"), 8);
    R["prior: cross-field error cleared after NLAY_max=8"] = !$(h, "[data-field=NLAY_max] .err");
    await unmount(m);
  }
  // rejection: single-field N_use, file widget, visible-if autoT
  {
    const m = await mount(renderer, "rej"); const h = m.host;
    await setValue($(h, "[data-field=N_use] input"), 0);
    R["rej: N_use=0 error"] = text($(h, "[data-field=N_use] .err"));
    R["rej: T_base hidden while autoT=1"] = !$(h, "[data-field=T_base]");
    await setValue($(h, "[data-field=autoT] select"), "0");
    R["rej: T_base shown after autoT=0"] = !!$(h, "[data-field=T_base]");
    const b = $(h, "[data-field=f_prior_h5] button");
    R["rej: file widget has Browse button"] = !!b;
    if (b) { await click(b); R["rej: file widget value after Browse click"] = $(h, "[data-field=f_prior_h5] input").value; }
    await unmount(m);
  }
  // plot: h5key widget, i1/i2 rule, panels multi-choice, hardcopy -> f_png
  {
    const m = await mount(renderer, "plot"); const h = m.host;
    const sel = $(h, "[data-field=im] select");
    R["plot: im renders as <select> with options (h5key widget)"] = sel ? sel.options.length : null;
    await setValue($(h, "[data-field=i1] input"), 10);
    await setValue($(h, "[data-field=i2] input"), 5);
    R["plot: cross-field error (i1=10 > i2=5)"] = text($(h, "[data-field=i2] .err"));
    R["plot: panels renders N checkboxes"] = h.querySelectorAll("[data-field=panels] input[type=checkbox]").length;
    R["plot: f_png hidden while hardcopy=false"] = !$(h, "[data-field=f_png]");
    const hc = $(h, "[data-field=hardcopy] input");
    if (hc) { await click(hc); R["plot: f_png shown after hardcopy=true"] = !!$(h, "[data-field=f_png]"); }
    await unmount(m);
  }
  // a11y: axe on each spec with all <details> opened; describedby resolution; focusable order
  for (const name of Object.keys(specs)) {
    const m = await mount(renderer, name); const h = m.host;
    h.querySelectorAll("details").forEach((d) => (d.open = true));
    const ax = await dom.window.axe.run(h, { rules: { "color-contrast": { enabled: false } } });
    R[`${name}: axe violations (color-contrast off, details opened)`] =
      ax.violations.map((v) => `${v.id}[${v.impact}] x${v.nodes.length}`).join("; ") || "none";
    const cs = controls(h);
    let dangling = 0;
    for (const c of cs) for (const id of (c.getAttribute("aria-describedby") || "").split(/\s+/).filter(Boolean)) if (!document.getElementById(id)) dangling++;
    R[`${name}: controls / dangling aria-describedby ids`] = `${cs.length} / ${dangling}`;
    const focusable = [...h.querySelectorAll("input,select,textarea,button,summary")];
    R[`${name}: focusable elements in DOM order (count)`] = focusable.length;
    await unmount(m);
  }
}
report.lines = {
  "custom.jsx (non-blank)": readFileSync("src/custom.jsx", "utf8").split("\n").filter((l) => l.trim()).length,
  "rules.js (non-blank, shared)": readFileSync("src/rules.js", "utf8").split("\n").filter((l) => l.trim()).length,
  "rjsf.jsx glue (non-blank)": readFileSync("src/rjsf.jsx", "utf8").split("\n").filter((l) => l.trim()).length,
};
writeFileSync("results.json", JSON.stringify(report, null, 2) + "\n");
console.log(JSON.stringify(report, null, 2));
process.exit(0); // jsdom keeps timers alive otherwise
