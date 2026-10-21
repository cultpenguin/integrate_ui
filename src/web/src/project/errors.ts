// Error text is chosen by the UI from the HTTP status (R67). The API bodies are constant and carry
// nothing useful, so no response body and no exception text is ever shown.

export type RequestKind = "open" | "project" | "scan" | "h5" | "figure" | "python" | "browse" | "close";

/** `status` is the HTTP status, or `null` when no response arrived (network failure). */
export function statusMessage(kind: RequestKind, status: number | null): string {
  if (status === null) return "Backend unavailable";
  switch (status) {
    case 400:
      return "That path is not valid";
    case 403:
      return "Permission denied";
    case 404:
      return kind === "project" || kind === "scan" ? "No project is open" : "Not found";
    case 409:
      if (kind === "h5") return "The file cannot be read as HDF5";
      if (kind === "figure") return "The figure could not be rendered (missing or incompatible files)";
      if (kind === "python") return "No Python is available for this selection";
      return `Unexpected response (HTTP ${status})`;
    case 415:
      if (kind === "figure") return "No figure for this file type";
      return kind === "python" ? "No Python is available for this file type" : "Not an HDF5 file";
    case 422:
      return "Invalid request";
    case 500:
      return "The backend reported an error";
    case 504:
      return "Rendering took too long";
    case 503:
      return "The INTEGRATE library is not available";
    default:
      return `Unexpected response (HTTP ${status})`;
  }
}
