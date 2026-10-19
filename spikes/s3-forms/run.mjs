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
const report = { sizes: {}, checks: {}, assertions: [] };
// Assertions: every claim in ADR-0006 that says "both renderers ..." is asserted here; failures give a nonzero exit.
const failures = [];
function assert(label, cond, detail) {
  const ok = !!cond;
  report.assertions.push({ label, ok, detail: detail ?? null });
  if (!ok) failures.push(`${label}${detail !== undefined ? ` (got: ${JSON.stringify(detail)})` : ""}`);
}
try {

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

// Extra size rows: the entries above import the three schema JSONs, so those bytes are in every row.
// "no schemas" stubs the JSON imports; "schemas only" bundles just the JSONs; "ajv8 only" is @rjsf/validator-ajv8 alone.
const stubJson = { name: "stub-json", setup(b) { b.onLoad({ filter: /\.json$/ }, () => ({ contents: 'export default { "properties": {} }', loader: "js" })); } };
const REACT_EXT = ["react", "react-dom", "react-dom/client", "react/jsx-runtime"];
const size = (r) => ({ min_kB: +(r.outputFiles[0].contents.length / 1024).toFixed(1), gzip_kB: +(gzipSync(r.outputFiles[0].contents).length / 1024).toFixed(1) });
for (const name of ["custom", "rjsf"])
  report.sizes[`${name} (react external, no schemas)`] = size(await build({ ...common, entryPoints: [`src/entry-${name}.jsx`], external: REACT_EXT, plugins: [stubJson] }));
report.sizes["three schemas only"] = size(await build({ ...common, stdin: { contents: 'import a from "./schemas/prior_model_layered.json"; import b from "./schemas/integrate_rejection.json"; import c from "./schemas/plot_profile.json"; console.log(a, b, c);', resolveDir: ".", loader: "js" } }));
report.sizes["@rjsf/validator-ajv8 only (react external)"] = size(await build({ ...common, external: REACT_EXT, stdin: { contents: 'import v from "@rjsf/validator-ajv8"; console.log(v);', resolveDir: ".", loader: "js" } }));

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
// rjsf also calls FieldTemplate for the root object (data-field="root"); not a form field, so excluded for both.
const fieldCount = (h) => h.querySelectorAll("[data-field]:not([data-field=root])").length;

const EXPECT = { prior: { dom: 13, adv: 4, total: 16 }, rej: { dom: 17, adv: 11, total: 19 }, plot: { dom: 14, adv: 9, total: 15 } };
const must = (el, what) => { if (!el) throw new Error(`harness: element not found: ${what}`); return el; };

for (const renderer of ["custom", "rjsf"]) {
  const R = (report.checks[renderer] = {});
  const A = (label, cond, detail) => assert(`${renderer} ${label}`, cond, detail);
  // default state per spec
  for (const name of Object.keys(specs)) {
    const m = await mount(renderer, name);
    const h = m.host, total = Object.keys(m.spec.properties).length;
    const details = [...h.querySelectorAll("details")];
    const advCount = details.reduce((n, d) => n + d.querySelectorAll("[data-field]").length, 0);
    R[`${name}: fields in DOM / schema fields`] = `${fieldCount(h)} / ${total}`;
    R[`${name}: details count, open by default`] = `${details.length}, ${details.filter((d) => d.open).length}`;
    R[`${name}: advanced controls inside <details>`] = advCount;
    R[`${name}: schema fields with x-advanced / x-visible-if`] =
      `${Object.values(m.spec.properties).filter((p) => p["x-advanced"]).length} / ${Object.values(m.spec.properties).filter((p) => p["x-visible-if"]).length}`;
    A(`${name}: fields in DOM (visible-if hides the rest)`, fieldCount(h) === EXPECT[name].dom && total === EXPECT[name].total, `${fieldCount(h)} / ${total}`);
    A(`${name}: one <details>, closed by default`, details.length === 1 && !details[0].open, R[`${name}: details count, open by default`]);
    A(`${name}: advanced controls inside <details>`, advCount === EXPECT[name].adv, advCount);
    // expandable: toggle the summary and check the group is open
    const summary = must(h.querySelector("details > summary"), `${name} summary`);
    await click(summary);
    A(`${name}: clicking the summary opens the advanced group`, details[0].open === true, details[0].open);
    await unmount(m);
  }
  // prior: visible-if, units, cross-field
  {
    const m = await mount(renderer, "prior"); const h = m.host;
    R["prior: NLAY_deg hidden while lay_dist=uniform"] = !$(h, "[data-field=NLAY_deg]");
    await setValue(must(h.querySelector("[data-field=lay_dist] select"), "lay_dist select"), "chi2");
    R["prior: NLAY_deg shown after lay_dist=chi2"] = !!$(h, "[data-field=NLAY_deg]");
    A("prior: NLAY_deg hidden then shown by lay_dist=chi2", R["prior: NLAY_deg hidden while lay_dist=uniform"] && R["prior: NLAY_deg shown after lay_dist=chi2"]);
    R["prior: unit text next to RHO_min / dz"] = `${text($(h, "[data-field=RHO_min] .unit"))} / ${text($(h, "[data-field=dz] .unit"))}`;
    A("prior: units shown for RHO_min and dz", R["prior: unit text next to RHO_min / dz"] === "[Ω·m] / [m]", R["prior: unit text next to RHO_min / dz"]);
    await setValue(must($(h, "[data-field=NLAY_min] input"), "NLAY_min"), 5);
    await setValue(must($(h, "[data-field=NLAY_max] input"), "NLAY_max"), 3);
    R["prior: cross-field error (NLAY_min=5 > NLAY_max=3)"] = text($(h, "[data-field=NLAY_max] .err"));
    const inv = must($(h, "[data-field=NLAY_max] input"), "NLAY_max input");
    R["prior: invalid input has aria-invalid=true"] = inv.getAttribute("aria-invalid") === "true";
    R["prior: error list has role=alert"] = $(h, "[data-field=NLAY_max] .err")?.getAttribute("role") === "alert";
    A("prior: cross-field message shown", (R["prior: cross-field error (NLAY_min=5 > NLAY_max=3)"] || "").startsWith("NLAY_max must be at least NLAY_min"), R["prior: cross-field error (NLAY_min=5 > NLAY_max=3)"]);
    A("prior: error container has role=alert", R["prior: error list has role=alert"]);
    // aria-invalid on the invalid input: custom sets it; rjsf core does not (recorded, ADR says so)
    if (renderer === "custom") A("prior: invalid input has aria-invalid=true", R["prior: invalid input has aria-invalid=true"]);
    else A("prior: rjsf core does NOT set aria-invalid (documented limitation)", R["prior: invalid input has aria-invalid=true"] === false);
    await setValue($(h, "[data-field=NLAY_max] input"), 8);
    R["prior: cross-field error cleared after NLAY_max=8"] = !$(h, "[data-field=NLAY_max] .err");
    A("prior: cross-field error cleared after fix", R["prior: cross-field error cleared after NLAY_max=8"]);
    await unmount(m);
  }
  // rejection: single-field N_use, file widget, visible-if autoT
  {
    const m = await mount(renderer, "rej"); const h = m.host;
    await setValue(must($(h, "[data-field=N_use] input"), "N_use"), 0);
    R["rej: N_use=0 error"] = text($(h, "[data-field=N_use] .err"));
    A("rej: N_use=0 gives 'must be > 0'", R["rej: N_use=0 error"] === "must be > 0", R["rej: N_use=0 error"]);
    R["rej: T_base hidden while autoT=1"] = !$(h, "[data-field=T_base]");
    await setValue(must($(h, "[data-field=autoT] select"), "autoT"), "0");
    R["rej: T_base shown after autoT=0"] = !!$(h, "[data-field=T_base]");
    A("rej: T_base hidden then shown by autoT=0", R["rej: T_base hidden while autoT=1"] && R["rej: T_base shown after autoT=0"]);
    const b = must($(h, "[data-field=f_prior_h5] button"), "Browse button");
    R["rej: file widget has Browse button"] = true;
    await click(b);
    R["rej: file widget value after Browse click"] = must($(h, "[data-field=f_prior_h5] input"), "file input").value;
    A("rej: Browse stub fills the file field", R["rej: file widget value after Browse click"] === "/picked/PRIOR.h5", R["rej: file widget value after Browse click"]);
    await unmount(m);
  }
  // plot: h5key widget, i1/i2 rule, panels multi-choice, hardcopy -> f_png
  {
    const m = await mount(renderer, "plot"); const h = m.host;
    const sel = must($(h, "[data-field=im] select"), "im select");
    R["plot: im renders as <select> with options (h5key widget)"] = sel.options.length;
    A("plot: h5key widget is a select with 3 options", sel.options.length === 3, sel.options.length);
    await setValue(must($(h, "[data-field=i1] input"), "i1"), 10);
    await setValue(must($(h, "[data-field=i2] input"), "i2"), 5);
    R["plot: cross-field error (i1=10 > i2=5)"] = text($(h, "[data-field=i2] .err"));
    A("plot: cross-field message shown", R["plot: cross-field error (i1=10 > i2=5)"] === "i2 must be at least i1.", R["plot: cross-field error (i1=10 > i2=5)"]);
    R["plot: panels renders N checkboxes"] = h.querySelectorAll("[data-field=panels] input[type=checkbox]").length;
    A("plot: panels renders 6 checkboxes", R["plot: panels renders N checkboxes"] === 6, R["plot: panels renders N checkboxes"]);
    R["plot: f_png hidden while hardcopy=false"] = !$(h, "[data-field=f_png]");
    await click(must($(h, "[data-field=hardcopy] input"), "hardcopy"));
    R["plot: f_png shown after hardcopy=true"] = !!$(h, "[data-field=f_png]");
    A("plot: f_png hidden then shown by hardcopy=true", R["plot: f_png hidden while hardcopy=false"] && R["plot: f_png shown after hardcopy=true"]);
    await unmount(m);
  }
  // a11y: axe on each spec with all <details> opened; describedby resolution; focusable order
  for (const name of Object.keys(specs)) {
    const m = await mount(renderer, name); const h = m.host;
    h.querySelectorAll("details").forEach((d) => (d.open = true));
    const ax = await dom.window.axe.run(h, { rules: { "color-contrast": { enabled: false } } });
    R[`${name}: axe violations (color-contrast off, details opened)`] =
      ax.violations.map((v) => `${v.id}[${v.impact}] x${v.nodes.length}`).join("; ") || "none";
    A(`${name}: axe violations none`, R[`${name}: axe violations (color-contrast off, details opened)`] === "none", R[`${name}: axe violations (color-contrast off, details opened)`]);
    const cs = controls(h);
    let dangling = 0;
    for (const c of cs) for (const id of (c.getAttribute("aria-describedby") || "").split(/\s+/).filter(Boolean)) if (!document.getElementById(id)) dangling++;
    R[`${name}: controls / dangling aria-describedby ids`] = `${cs.length} / ${dangling}`;
    if (renderer === "custom") A(`${name}: no dangling aria-describedby`, dangling === 0, dangling);
    else A(`${name}: rjsf has dangling aria-describedby ids (documented noise)`, dangling > 0, dangling);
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
console.log(`ASSERTIONS: ${report.assertions.filter((a) => a.ok).length} passed, ${failures.length} failed`);
for (const f of failures) console.log(`FAILED: ${f}`);
process.exit(failures.length ? 1 : 0); // explicit exit: jsdom keeps timers alive otherwise
} catch (e) {
  console.error("HARNESS CRASH:", e);
  process.exit(2);
}
