import { build } from "esbuild";
await build({ entryPoints: ["src/client.js"], bundle: true, format: "esm", outfile: "dist/client.js", target: "chrome120", minify: false });
console.log("built dist/client.js");
