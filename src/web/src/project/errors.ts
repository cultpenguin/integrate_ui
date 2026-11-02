// Error text is chosen by the UI from the HTTP status (R67). The API bodies are constant and carry
// nothing useful, so no response body and no exception text is ever shown.

export const JOBS_DISABLED = "Jobs are disabled on this server";
export const RESULT_EXPIRED = "This result expired: run the question again";

/** Constant texts for a finished job that did not succeed (`JobStatus.error_code`). */
export const JOB_FAILURE: Record<string, string> = {
  library_error: "The library could not answer this question",
  timed_out: "The run took too long and was stopped",
  out_of_memory: "The run needed more memory than this machine allows",
  cancelled: "The run was cancelled",
  seed_not_usable: "That sounding cannot be used as a seed (edge of the survey): choose another",
};

export type RequestKind =
  | "open"
  | "project"
  | "scan"
  | "h5"
  | "figure"
  | "browse"
  | "explore"
  | "sounding"
  | "job"
  | "decision"
  | "voronoi3d"
  | "vtu"
  | "close";

// ---- the 3D tab (docs/design/view-3d.md §5) ----
export const VORONOI3D_CANNOT_BUILD =
  "The 3D model cannot be built from this file (the coordinates, the elevation in the DATA file or the depth grid of the PRIOR are missing, or the files changed).";
export const VORONOI3D_EXPIRED = "This 3D model expired: build it again.";
export const VORONOI3D_BROWSER_MEMORY =
  'The browser could not draw this many prisms: use a larger "Every n-th sounding" or "Every n-th layer".';
export const VTU_TOO_LARGE = 'Too many cells for a .vtu export: use a larger "Every n-th sounding" or "Every n-th layer" and build again.';
/** Failure texts of a `voronoi3d` job by `JobStatus.error_code` (codes the server does not send yet are listed for when it does). */
export const VORONOI3D_FAILURE: Record<string, string> = {
  ...JOB_FAILURE,
  library_error: "The library could not build the 3D model.",
  duplicate_locations: 'Some soundings share one location: choose another "Every n-th sounding".',
  all_nan: "The statistic has no values for the chosen soundings.",
};

/** `status` is the HTTP status, or `null` when no response arrived (network failure). */
export function statusMessage(kind: RequestKind, status: number | null): string {
  if (status === null) return "Backend unavailable";
  switch (status) {
    case 400:
      return "That path is not valid";
    case 403:
      return "Permission denied";
    case 404:
      if (kind === "job" || kind === "voronoi3d") return JOBS_DISABLED;
      if (kind === "vtu") return VORONOI3D_EXPIRED;
      if (kind === "decision") return RESULT_EXPIRED;
      return kind === "project" || kind === "scan" ? "No project is open" : "Not found";
    case 409:
      if (kind === "h5") return "The file cannot be read as HDF5";
      if (kind === "figure") return "The figure could not be rendered (missing or incompatible files)";
      if (kind === "explore") return "This file has no posterior statistics (or the needed arrays)";
      if (kind === "job") return "This question cannot be run on this file (the posterior or the PRIOR lacks what it needs, the prior model is too large for a query on this machine, or the files changed)";
      if (kind === "decision") return "The results are not finished or do not belong together";
      if (kind === "voronoi3d") return VORONOI3D_CANNOT_BUILD;
      if (kind === "vtu") return VTU_TOO_LARGE;
      if (kind === "sounding") return "This sounding is not available (no such sounding, or the arrays are missing)";
      return `Unexpected response (HTTP ${status})`;
    case 415:
      return kind === "figure" ? "No figure for this file type" : "Not an HDF5 file";
    case 422:
      if (kind === "voronoi3d") return "The settings are not valid";
      return kind === "job" ? "The question is not valid" : "Invalid request";
    case 429:
      return "Too many jobs are running or kept: wait for one to finish or cancel one";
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
