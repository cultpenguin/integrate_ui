// The page side of "not inverted in this run" (docs/design/inversion-rejection.md §8, ADR-0015): the POST name the
// texts use, the one memoised `notInvertedOf` per POST view, the 409 texts of subset runs (keyed on the backend's
// constant `detail`, never shown) and the sentence of a job estimate. Drawing and the other texts live in `viz`.
import { useMemo } from "react";
import { notInvertedOf, type NotInverted, type NotInvertedFields } from "../viz";
import { safeText } from "./format";

/** The POST file's name as the texts show it: the last part of its project path. */
export function postNameOf(path: string): string {
  const base = path.split("/").filter((p) => p !== "").pop() ?? path;
  return safeText(base, 120);
}

/** `notInvertedOf(summary, postName)` once per summary and path (null while the summary loads). */
export function useNotInverted(summary: NotInvertedFields | null | undefined, path: string | null): NotInverted | null {
  return useMemo(() => (summary === null || summary === undefined || path === null ? null : notInvertedOf(summary, postNameOf(path))), [summary, path]);
}

/** The backend's constant 409 `detail`s of subset runs (api/project.py). */
export const NOTHING_INVERTED_DETAIL = "no sounding was inverted in this run";
export const SEED_NOT_INVERTED_DETAIL = "the seed was not inverted in this run";

/** Decision probability / region / volume: the POST has no inverted sounding. */
export function nothingInvertedText(postName: string): string {
  return `No sounding of ${postName} was inverted in this run, so there is no posterior to ask.`;
}
/** 3D build (estimate or start): none of the stride's soundings was inverted. */
export const NONE_CHOSEN_INVERTED = "None of the chosen soundings was inverted in this run, so there is no model to build.";
/** Decision region (coherent area): the seed was not inverted. */
export const SEED_NOT_INVERTED = "The seed sounding was not inverted in this run: pick a seed among the inverted soundings (not the hollow rings).";

/** `useJobSlot`'s `refusal` for the Decision steps: the subset-run 409s; anything else falls back to the step's texts. */
export function decisionRefusal(postName: string): (status: number | null, detail: string | null) => string | undefined {
  return (status, detail) => {
    if (status !== 409) return undefined;
    if (detail === NOTHING_INVERTED_DETAIL) return nothingInvertedText(postName);
    if (detail === SEED_NOT_INVERTED_DETAIL) return SEED_NOT_INVERTED;
    return undefined;
  };
}

/** `useJobSlot`'s `refusal` for the 3D build. */
export function voronoi3dRefusal(status: number | null, detail: string | null): string | undefined {
  return status === 409 && detail === NOTHING_INVERTED_DETAIL ? NONE_CHOSEN_INVERTED : undefined;
}

/** A job result's left-out sentence (`sentence(k)` from viz), only when `k` > 0 (§8). */
export function leftOut(k: number | null | undefined, sentence: (k: number) => string): string | null {
  return typeof k === "number" && k > 0 ? sentence(k) : null;
}

/**
 * Before a run (`JobEstimate.n_not_inverted` > 0): the soundings the job will leave out. Not in design §8 yet
 * (web-dev's wording, the future tense of the result sentence; for ux-architect to confirm). Null for 0.
 */
export function notInvertedEstimateSentence(k: number | null | undefined): string | null {
  if (k === null || k === undefined || !(k > 0)) return null;
  const n = k.toLocaleString("en-US");
  return k === 1 ? "1 sounding was not inverted in this run and will be left out." : `${n} soundings were not inverted in this run and will be left out.`;
}
