import { describe, expect, it } from "vitest";
import config from "../vite.config";

describe("vite config", () => {
  it("disables Vite's CORS handling next to the /api proxy", () => {
    expect(config.server?.cors).toBe(false);
    expect(config.preview?.cors).toBe(false);
  });

  it("keeps the /api proxy target and does not rewrite the Host header", () => {
    const proxy = config.server?.proxy?.["/api"];
    expect(proxy).toMatchObject({ target: "http://127.0.0.1:8000" });
    expect(proxy).not.toHaveProperty("changeOrigin");
    expect(proxy).not.toHaveProperty("headers");
  });
});
