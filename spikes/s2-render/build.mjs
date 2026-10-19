// Bundles each candidate (own entry, own page) into dist/. Sizes go to dist/bundle_sizes.json; pass --record to
// also write results/bundle_sizes.json (the committed evidence is not overwritten by a plain build).
import { build } from "esbuild";
import { mkdirSync, writeFileSync, readFileSync, statSync } from "node:fs";
import { gzipSync } from "node:zlib";

mkdirSync("dist", { recursive: true });
mkdirSync("results", { recursive: true });
const sizes = {};
for (const c of ["deck", "canvas2d", "webgl"]) {
  await build({
    entryPoints: [`src/entry_${c}.js`], bundle: true, minify: true, format: "iife", target: "chrome120",
    outfile: `dist/${c}.js`, define: { "process.env.NODE_ENV": '"production"' }, logLevel: "warning", legalComments: "none",
  });
  const buf = readFileSync(`dist/${c}.js`);
  sizes[c] = { bytes: statSync(`dist/${c}.js`).size, gzip_bytes: gzipSync(buf).length };
  writeFileSync(`dist/${c}.html`, `<!doctype html><html><head><meta charset="utf-8"><title>s2 ${c}</title>
<style>html,body{margin:0;background:#fff;overflow:hidden}#host{position:absolute;left:0;top:0;width:1200px;height:800px}</style>
</head><body><div id="host"></div><script src="${c}.js"></script></body></html>`);
}
writeFileSync("dist/bundle_sizes.json", JSON.stringify(sizes, null, 1) + "\n");
if (process.argv.includes("--record")) writeFileSync("results/bundle_sizes.json", JSON.stringify(sizes, null, 1) + "\n");
console.log(sizes);
