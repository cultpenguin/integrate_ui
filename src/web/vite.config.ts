import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";

// Node globals are not typed here (no @types/node dependency); only the environment is used.
declare const process: { env: Record<string, string | undefined> };

// Dev only: the backend needs the launch token on every /api call (ADR-0009). When the same
// INTEGRATE_UI_TOKEN that fixes the backend token is set here, the proxy adds the header, so the
// dev page needs no #token fragment. The value is never printed.
function devProxyHeaders(): Record<string, string> {
  const token = process.env["INTEGRATE_UI_TOKEN"];
  if (token === undefined || token === "") return {};
  if (!/^[A-Za-z0-9._~-]{16,128}$/.test(token)) {
    throw new Error(
      "INTEGRATE_UI_TOKEN must be 16 to 128 characters from A-Z a-z 0-9 . _ ~ - (the value is not shown)",
    );
  }
  return { Authorization: `Bearer ${token}` };
}

export default defineConfig({
  plugins: [react()],
  // Vite installs its CORS middleware before the proxy, and its default answers preflights and adds
  // allow-origin for any loopback origin. With the token injected by the proxy that would let any page
  // on another local origin use the token. `cors: false` passes preflights through to the backend,
  // which has no CORS (ADR-0009).
  server: {
    cors: false,
    proxy: {
      "/api": { target: "http://127.0.0.1:8000", headers: devProxyHeaders() },
    },
  },
  preview: { cors: false },
  test: {
    environment: "jsdom",
    setupFiles: ["./src/test/setup.ts"],
    unstubGlobals: true,
  },
});
