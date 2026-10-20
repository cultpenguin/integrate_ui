import { describe, expect, it } from "vitest";
import { statusMessage } from "./errors";

describe("statusMessage (R67)", () => {
  it("maps the statuses of project open", () => {
    expect(statusMessage("open", 400)).toBe("That path is not valid");
    expect(statusMessage("open", 403)).toBe("Permission denied");
    expect(statusMessage("open", 404)).toBe("Not found");
    expect(statusMessage("open", 409)).toBe("Not an integrate-ui project (tick Create to make one here)");
    expect(statusMessage("open", 422)).toBe("Invalid request");
  });

  it("maps the statuses of the project summary and the file listing", () => {
    expect(statusMessage("project", 404)).toBe("No project is open");
    expect(statusMessage("files", 400)).toBe("That path is not valid");
    expect(statusMessage("files", 403)).toBe("Permission denied");
    expect(statusMessage("files", 404)).toBe("Not found");
    expect(statusMessage("files", 422)).toBe("Invalid request");
  });

  it("maps the statuses of the HDF5 inspection", () => {
    expect(statusMessage("h5", 400)).toBe("That path is not valid");
    expect(statusMessage("h5", 403)).toBe("Permission denied");
    expect(statusMessage("h5", 404)).toBe("Not found");
    expect(statusMessage("h5", 409)).toBe("The file cannot be read as HDF5");
    expect(statusMessage("h5", 415)).toBe("Not an HDF5 file");
    expect(statusMessage("h5", 422)).toBe("Invalid request");
    expect(statusMessage("h5", 503)).toBe("The INTEGRATE library is not available");
  });

  it("maps a network failure to Backend unavailable", () => {
    for (const kind of ["open", "project", "files", "h5", "close"] as const) {
      expect(statusMessage(kind, null)).toBe("Backend unavailable");
    }
  });

  it("has a constant text for any other status and never echoes a body", () => {
    expect(statusMessage("files", 500)).toBe("The backend reported an error");
    expect(statusMessage("files", 418)).toBe("Unexpected response (HTTP 418)");
    expect(statusMessage("close", 422)).toBe("Invalid request");
  });
});
