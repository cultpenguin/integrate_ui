// The inversion page's form logic as pure functions (docs/design/inversion-rejection.md §2.2, §3, §4; ADR-0015):
// which fields apply to the DATA file and backend at hand, the values a request carries (the "effective" form: fields
// that do not apply go back to their spec defaults, the per-type T_base texts become numbers, `ip_range` comes from
// the soundings choice), the data types in use after a change of files, and the soundings of a choice.
import { formatNumber } from "../check";
import { initialState, parseNumberText, type Draft, type FormState } from "../formState";
import type { FormSpec } from "../spec";
import { CHOOSE_LINE, DRAW_REGION } from "./texts";
import type { InversionInputs, SoundingsChoice } from "./context";

/** Fields the data types table draws (the switch, and the single type's Temperature and T_base cells). */
export const DRAWN_BY_TABLE: readonly string[] = ["per_type_T", "autoT", "T_base"];
/** Only the numpy backend reads them (§3 "Visible if backend numpy"). */
export const NUMPY_ONLY: readonly string[] = ["repeatable", "Ncpu", "dtype", "use_N_best"];
/** Only the jax backend reads it. */
export const JAX_ONLY: readonly string[] = ["Nbatch"];
/** Fields of the `Inputs` group (left when the PRIOR cannot be used, §2.3). */
export const INPUT_FIELDS: readonly string[] = ["f_data_h5", "f_prior_h5"];

const asList = (d: Draft | undefined): readonly (string | number | boolean | null)[] | null => (Array.isArray(d) ? d : null);

/** Two or more data types with the switch on: autoT and T_base go as lists. */
export function isPerType(state: FormState, inputs: InversionInputs | null): boolean {
  return inputs !== null && inputs.data_types.length >= 2 && state.drafts.per_type_T === true;
}

/**
 * Fields that do not apply here: their values are not drawn and the request carries their spec defaults (the user's
 * values are kept for when they apply again). Nothing is left out before the files are read.
 */
export function notApplicable(state: FormState, inputs: InversionInputs | null): Set<string> {
  const na = new Set<string>();
  if (inputs === null) return na;
  const nTypes = inputs.data_types.length;
  const perType = isPerType(state, inputs);
  if (nTypes < 2) na.add("per_type_T");
  if (nTypes >= 2 && !perType) {
    na.add("autoT");
    na.add("T_base");
  }
  for (const name of inputs.backend === "jax" ? NUMPY_ONLY : JAX_ONLY) na.add(name);
  const autos = asList(state.drafts.autoT_types);
  const autoAnywhere = perType ? autos === null || autos.length === 0 || autos.some((a) => a === 1) : nTypes >= 2 || state.drafts.autoT !== 0;
  if (!autoAnywhere) {
    na.add("T_N_above");
    na.add("T_P_acc_level");
  }
  return na;
}

/** The form a request is made of (see the file header). */
export function effectiveState(spec: FormSpec, state: FormState, na: ReadonlySet<string>, ipRange: readonly number[] | null): FormState {
  const fresh = initialState(spec);
  const drafts: Record<string, Draft> = { ...state.drafts };
  const libDefault: Record<string, boolean> = { ...state.libDefault };
  for (const name of na) {
    drafts[name] = fresh.drafts[name] ?? null;
    if (name in fresh.libDefault) libDefault[name] = fresh.libDefault[name] === true;
  }
  const texts = asList(state.drafts.T_base_types);
  if (texts !== null) drafts.T_base_types = texts.map((v) => (typeof v === "string" ? parseNumberText(v) : v));
  drafts.ip_range = ipRange;
  return { ...state, drafts, libDefault };
}

const ones = (n: number): number[] => Array.from({ length: n }, () => 1);

/**
 * The data types in use after the files changed: every usable type (`default_id_use`, always sent explicitly), each
 * with the per-type temperature it had before when the DATA file is the same, else Auto and T_base 1.
 */
export function typesFor(state: FormState, inputs: InversionInputs, sameData: boolean): Record<string, Draft> {
  const ids = inputs.default_id_use;
  const before = asList(state.drafts.id_use) ?? [];
  const autos = asList(state.drafts.autoT_types) ?? [];
  const tbs = asList(state.drafts.T_base_types) ?? [];
  const autoT: number[] = [];
  const tBase: string[] = [];
  for (const id of ids) {
    const k = sameData ? before.indexOf(id) : -1;
    const a = k >= 0 ? autos[k] : undefined;
    const t = k >= 0 ? tbs[k] : undefined;
    autoT.push(a === 0 ? 0 : 1);
    tBase.push(typeof t === "string" ? t : typeof t === "number" ? String(t) : "1");
  }
  return { id_use: [...ids], autoT_types: autoT.length > 0 ? autoT : ones(0), T_base_types: tBase };
}

export interface SoundingsResult {
  /** File sounding indices, sorted (`null`: all soundings, `ip_range` not sent). */
  indices: number[] | null;
  /** Why the choice cannot be run (`null`: it can). */
  error: string | null;
  invalid: { first: boolean; last: boolean };
}

const WHOLE = /^\s*[+-]?\d+\s*$/;

function indexError(text: string, ndp: number | null): string | null {
  if (text.trim() === "") return "Required.";
  if (!WHOLE.test(text)) return "Enter a whole number.";
  const v = Number(text);
  if (v < 0) return "Must be at least 0.";
  if (ndp !== null && v >= ndp) return `Must be less than ${formatNumber(ndp)}.`;
  return null;
}

const range = (a: number, b: number): number[] => Array.from({ length: b - a + 1 }, (_, k) => a + k);

/**
 * The soundings of a choice (§4): all; the region's soundings (`regionIndices`, file indices); the chosen line's
 * (`lineIndices`, `null` while unknown); or the index range `first`..`last` (inclusive), checked with the module
 * form's range texts.
 */
export function soundingsOf(choice: SoundingsChoice, ndp: number | null, regionIndices: ArrayLike<number> | null, lineIndices: readonly number[] | null): SoundingsResult {
  const ok = { first: false, last: false };
  switch (choice.mode) {
    case "all":
      return { indices: null, error: null, invalid: ok };
    case "region":
      if (regionIndices === null || regionIndices.length === 0) return { indices: null, error: DRAW_REGION, invalid: ok };
      return { indices: Array.from(regionIndices).sort((a, b) => a - b), error: null, invalid: ok };
    case "line":
      if (lineIndices === null || lineIndices.length === 0) return { indices: null, error: CHOOSE_LINE, invalid: ok };
      return { indices: [...lineIndices].sort((a, b) => a - b), error: null, invalid: ok };
    case "range": {
      const first = indexError(choice.first, ndp);
      const last = indexError(choice.last, ndp);
      if (first !== null) return { indices: null, error: `first: ${first}`, invalid: { first: true, last: last !== null } };
      if (last !== null) return { indices: null, error: `last: ${last}`, invalid: { first: false, last: true } };
      const a = Number(choice.first);
      const b = Number(choice.last);
      if (b < a) return { indices: null, error: `last: Must be at least ${formatNumber(a)}.`, invalid: { first: false, last: true } };
      return { indices: range(a, b), error: null, invalid: ok };
    }
  }
}
