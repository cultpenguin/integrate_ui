import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [react()],
  // Vite's CORS middleware would answer preflights and add allow-origin for any loopback origin, which
  // would let a page on another local origin call the API. `cors: false` passes preflights through to
  // the backend, which has no CORS (ADR-0009).
  server: {
    cors: false,
    proxy: {
      "/api": { target: "http://127.0.0.1:8000" },
    },
  },
  preview: { cors: false },
  test: {
    environment: "jsdom",
    setupFiles: ["./src/test/setup.ts"],
    unstubGlobals: true,
    // Generous under parallel load (CI, many workers); a test that needs longer says so itself.
    testTimeout: 15_000,
  },
});
