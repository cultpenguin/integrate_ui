import { cleanup, configure } from "@testing-library/react";
import { afterEach } from "vitest";

// Browsers resolve relative request URLs against the document; Node's Request (what jsdom tests
// see) rejects them. Emulate the browser so the real client, bound to "/", can be exercised.
const NodeRequest = globalThis.Request;

class DocumentRelativeRequest extends NodeRequest {
  constructor(input: RequestInfo | URL, init?: RequestInit) {
    super(typeof input === "string" ? new URL(input, globalThis.location.href).href : input, init);
  }
}

globalThis.Request = DocumentRelativeRequest;

// findBy*/waitFor give up after 1 s by default, too short when many test files run in parallel.
configure({ asyncUtilTimeout: 3000 });

afterEach(() => {
  cleanup();
  // Remembered folders must not leak from one test into the next.
  globalThis.localStorage.clear();
});
