// Error text is chosen by the UI from the HTTP status (R67). The API bodies are constant and carry
// nothing useful, so no response body and no exception text is ever shown.

export type RequestKind = "open" | "project" | "files" | "h5" | "close";

/** `status` is the HTTP status, or `null` when no response arrived (network failure). */
export function statusMessage(kind: RequestKind, status: number | null): string {
  if (status === null) return "Backend unavailable";
  switch (status) {
    case 400:
      return "That path is not valid";
    case 403:
      return "Permission denied";
    case 404:
      return kind === "project" ? "No project is open" : "Not found";
    case 409:
      if (kind === "open") return "Not an integrate-ui project (tick Create to make one here)";
      if (kind === "h5") return "The file cannot be read as HDF5";
      return "The project manifest cannot be read";
    case 415:
      return "Not an HDF5 file";
    case 422:
      return "Invalid request";
    case 500:
      return "The backend reported an error";
    case 503:
      return "The INTEGRATE library is not available";
    default:
      return `Unexpected response (HTTP ${status})`;
  }
}
