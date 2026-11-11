// What the inversion page's two widgets (the data types table and the soundings chooser) read besides the form
// (docs/design/inversion-rejection.md §2.1, §4; ADR-0006 amendment 2026-11-11): the cross-file facts served by the
// backend and the soundings as they come from the shared selection.
import type { components } from "../../api/generated/schema";

export type InversionInputs = components["schemas"]["InversionInputs"];
export type InversionDataType = components["schemas"]["InversionDataType"];

export type SoundingsMode = "all" | "region" | "line" | "range";

/** The soundings option of the page (a form value, not a selection: the region and the line ARE the selection). */
export interface SoundingsChoice {
  mode: SoundingsMode;
  /** Index range texts (0-based file indices, inclusive). */
  first: string;
  last: string;
}

export const ALL_SOUNDINGS: SoundingsChoice = { mode: "all", first: "", last: "" };

export interface SoundingsFacts {
  /** Soundings of the DATA file (`null`: not known yet). */
  ndp: number | null;
  /** Soundings the shared region holds (`null`: no region valid for this DATA file's map). */
  regionCount: number | null;
  /** The map shows every `stride`-th sounding. */
  stride: number;
  /** The DATA file's LINE ids. */
  lines: readonly { id: number; count: number }[];
  /** The shared `line`. */
  line: number | null;
  /** Soundings of the current choice (`null`: not known). */
  chosen: number | null;
  /** The chosen line's soundings are being read (a decimated map). */
  lineLoading: boolean;
}

export interface InversionWidgetContext {
  inputs: InversionInputs | null;
  /** The chosen DATA file (project-relative). */
  dataFile: string | null;
  soundings: SoundingsChoice;
  setSoundings: (choice: SoundingsChoice) => void;
  facts: SoundingsFacts;
  /** `setLine` of the shared selection. */
  chooseLine: (line: number | null) => void;
  /** Which index range input is invalid. */
  rangeInvalid: { first: boolean; last: boolean };
}
