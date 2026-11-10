// Vitest config of the browser-side performance budgets under tests/perf (owner: qa; AGENT.md section 6). They time
// the viz code of src/web with wall-clock budgets, so they run apart from the unit suite (`npm --prefix src/web run
// test` runs its files in parallel, and a budget measured under that load flakes) and one file at a time. Run from
// the project root:
//
//   npm --prefix src/web exec -- vitest run --config tests/perf/vitest.config.mjs
//
// Plain object, no `vitest/config` import: this file sits outside src/web, where node_modules is not resolvable.
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));

export default {
  root: here,
  // the tests import ../../src/web/src/viz/**
  server: { fs: { allow: [resolve(here, "../..")] } },
  test: {
    include: ["**/*.perf.test.ts"],
    environment: "node",
    // one file at a time, in one worker: a budget is measured on an otherwise idle runner
    fileParallelism: false,
    maxWorkers: 1,
    testTimeout: 120_000,
  },
};
