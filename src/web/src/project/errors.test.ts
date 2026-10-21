import { describe, expect, it } from "vitest";
import { statusMessage } from "./errors";

describe("statusMessage (R67)", () => {
  it("maps the statuses of project open", () => {
    expect(statusMessage("open", 400)).toBe("That path is not valid");
    expect(statusMessage("open", 403)).toBe("Permission denied");
    expect(statusMessage("open", 404)).toBe("Not found");
    expect(statusMessage("open", 422)).toBe("Invalid request");
  });

  it("maps the statuses of the project summary and the folder scan", () => {
    expect(statusMessage("project", 404)).toBe("No project is open");
    expect(statusMessage("scan", 404)).toBe("No project is open");
    expect(statusMessage("scan", 503)).toBe("The INTEGRATE library is not available");
    expect(statusMessage("scan", 500)).toBe("The backend reported an error");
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

  it("maps the statuses of the library figure", () => {
    expect(statusMessage("figure", 409)).toBe("The figure could not be rendered (missing or incompatible files)");
    expect(statusMessage("figure", 415)).toBe("No figure for this file type");
    expect(statusMessage("figure", 504)).toBe("Rendering took too long");
    expect(statusMessage("figure", 503)).toBe("The INTEGRATE library is not available");
    expect(statusMessage("figure", 500)).toBe("The backend reported an error");
  });

  it("maps the statuses of the explore routes", () => {
    expect(statusMessage("explore", 409)).toBe("This file has no posterior statistics (or the needed arrays)");
    expect(statusMessage("explore", 415)).toBe("Not an HDF5 file");
    expect(statusMessage("explore", 422)).toBe("Invalid request");
    expect(statusMessage("explore", 503)).toBe("The INTEGRATE library is not available");
    expect(statusMessage("explore", null)).toBe("Backend unavailable");
  });

  it("maps the statuses of the sounding route", () => {
    expect(statusMessage("sounding", 409)).toBe("This sounding is not available (no such sounding, or the arrays are missing)");
    expect(statusMessage("sounding", 422)).toBe("Invalid request");
    expect(statusMessage("sounding", 503)).toBe("The INTEGRATE library is not available");
    expect(statusMessage("sounding", null)).toBe("Backend unavailable");
  });

  it("maps a network failure to Backend unavailable", () => {
    for (const kind of ["open", "project", "scan", "h5", "figure", "explore", "sounding", "close"] as const) {
      expect(statusMessage(kind, null)).toBe("Backend unavailable");
    }
  });

  it("has a constant text for any other status and never echoes a body", () => {
    expect(statusMessage("scan", 500)).toBe("The backend reported an error");
    expect(statusMessage("scan", 418)).toBe("Unexpected response (HTTP 418)");
    expect(statusMessage("close", 422)).toBe("Invalid request");
  });
});
