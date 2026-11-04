// Vitest config for the browser halves of the golden tests that live under tests/golden (owner: qa). The web app's
// own suite (`npm --prefix src/web run test`) only collects src/web; these tests import the viz code from there and
// compare it with the library references committed beside them. Run from the project root:
//
//   npm --prefix src/web exec -- vitest run --config tests/golden/vitest.config.mjs
//
// Plain object, no `vitest/config` import: this file sits outside src/web, where node_modules is not resolvable.
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));

export default {
  root: here,
  // the tests import ../../src/web/src/viz/*.ts and read the JSON next to them
  server: { fs: { allow: [resolve(here, "../..")] } },
  test: {
    include: ["**/*.golden.test.ts"],
    environment: "node",
  },
};
