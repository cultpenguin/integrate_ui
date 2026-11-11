import { describe, expect, it } from "vitest";
import { evaluate, initialState, requestParts, type FormState } from "../formState";
import { parseSpec } from "../spec";
import { moduleSpec } from "../testSpecs";
import { ALL_SOUNDINGS } from "./context";
import { effectiveState, notApplicable, soundingsOf, typesFor } from "./inversionState";
import { dataType, inversionInputs } from "./testInversion";

const spec = parseSpec(moduleSpec("integrate_rejection"));
const base = (drafts: FormState["drafts"] = {}): FormState => {
  const s = initialState(spec);
  return { ...s, drafts: { ...s.drafts, f_data_h5: "DATA.h5", f_prior_h5: "PRIOR.h5", ...drafts } };
};
const sent = (state: FormState, inputs = inversionInputs(), ip: number[] | null = null) =>
  requestParts(spec, evaluate(spec, effectiveState(spec, state, notApplicable(state, inputs), ip)).sent).params;

describe("what a request carries (design §2.2: one temperature by default)", () => {
  it("two types, switch off: scalar autoT=1, no lists, even after a fixed temperature on another file", () => {
    const p = sent(base({ id_use: [1, 2], autoT: 0, T_base: "9", autoT_types: [1, 0], T_base_types: ["1", "9"] }));
    expect(p).toMatchObject({ id_use: [1, 2], autoT: 1, per_type_T: false });
    expect(p).not.toHaveProperty("T_base");
    expect(p).not.toHaveProperty("autoT_types");
  });

  it("two types, switch on: the lists in id_use order, T_base texts as numbers", () => {
    const p = sent(base({ id_use: [1, 2], per_type_T: true, autoT_types: [1, 0], T_base_types: ["1", "9"] }));
    expect(p).toMatchObject({ per_type_T: true, autoT_types: [1, 0], T_base_types: [1, 9] });
    expect(p).not.toHaveProperty("autoT");
  });

  it("one type: no switch (per_type_T stays off), scalars Fixed 9", () => {
    const one = inversionInputs({ data_types: [dataType({ id: 1 })] });
    const p = sent(base({ id_use: [1], per_type_T: true, autoT: 0, T_base: "9" }), one);
    expect(p).toMatchObject({ per_type_T: false, autoT: 0, T_base: 9 });
  });

  it("a per-type T_base that is not a number is that row's error", () => {
    const state = base({ id_use: [1, 2], per_type_T: true, autoT_types: [1, 0], T_base_types: ["1", "-2"] });
    const e = evaluate(spec, effectiveState(spec, state, notApplicable(state, inversionInputs()), null));
    expect(e.errors).toEqual([{ field: "T_base_types", message: "Value 2: Must be greater than 0." }]);
  });

  it("the soundings go as ip_range", () => {
    expect(sent(base({ id_use: [1, 2] }), inversionInputs(), [3, 4, 5])).toMatchObject({ ip_range: [3, 4, 5] });
    expect(sent(base({ id_use: [1, 2] }))).not.toHaveProperty("ip_range");
  });
});

describe("notApplicable (fields of the other backend, temperature fields without Auto)", () => {
  it("numpy: Nbatch is not used; jax: Repeatable, Ncpu, dtype, use_N_best are not", () => {
    expect([...notApplicable(base(), inversionInputs({ backend: "numpy" }))].sort()).toEqual(["Nbatch", "T_base", "autoT"]);
    const jax = notApplicable(base(), inversionInputs({ backend: "jax" }));
    for (const f of ["repeatable", "Ncpu", "dtype", "use_N_best"]) expect(jax.has(f)).toBe(true);
    expect(jax.has("Nbatch")).toBe(false);
  });

  it("T_N_above and T_P_acc_level only while some temperature is Auto", () => {
    const one = inversionInputs({ data_types: [dataType({ id: 1 })] });
    expect(notApplicable(base({ autoT: 0 }), one).has("T_N_above")).toBe(true);
    expect(notApplicable(base({ autoT: 1 }), one).has("T_N_above")).toBe(false);
    expect(notApplicable(base({ per_type_T: true, autoT_types: [0, 0] }), inversionInputs()).has("T_P_acc_level")).toBe(true);
    expect(notApplicable(base({ per_type_T: true, autoT_types: [0, 1] }), inversionInputs()).has("T_P_acc_level")).toBe(false);
  });

  it("nothing before the files are read", () => {
    expect(notApplicable(base(), null).size).toBe(0);
  });
});

describe("typesFor (new files)", () => {
  it("every usable type, temperatures kept by data id for the same DATA file", () => {
    const state = base({ id_use: [2], autoT_types: [0], T_base_types: ["4"] });
    expect(typesFor(state, inversionInputs(), true)).toEqual({ id_use: [1, 2], autoT_types: [1, 0], T_base_types: ["1", "4"] });
    expect(typesFor(state, inversionInputs(), false)).toEqual({ id_use: [1, 2], autoT_types: [1, 1], T_base_types: ["1", "1"] });
  });

  it("unusable types are left out", () => {
    const inputs = inversionInputs({ data_types: [dataType({ id: 1 }), dataType({ id: 2, usable: false, reason: "PRIOR has no /D2." })] });
    expect(typesFor(base(), inputs, false).id_use).toEqual([1]);
  });
});

describe("soundingsOf (§4)", () => {
  it("all: no ip_range", () => {
    expect(soundingsOf(ALL_SOUNDINGS, 24, null, null)).toEqual({ indices: null, error: null, invalid: { first: false, last: false } });
  });

  it("region: its file indices, sorted; none: draw one", () => {
    expect(soundingsOf({ ...ALL_SOUNDINGS, mode: "region" }, 24, Int32Array.from([9, 3]), null).indices).toEqual([3, 9]);
    expect(soundingsOf({ ...ALL_SOUNDINGS, mode: "region" }, 24, null, null).error).toBe("Draw a lasso or box on the map.");
  });

  it("line: its soundings; none chosen yet: choose one", () => {
    expect(soundingsOf({ ...ALL_SOUNDINGS, mode: "line" }, 24, null, [12, 13]).indices).toEqual([12, 13]);
    expect(soundingsOf({ ...ALL_SOUNDINGS, mode: "line" }, 24, null, null).error).toBe("Choose a line.");
  });

  it.each([
    ["0", "9", null, 10],
    ["", "9", "first: Required.", null],
    ["1.5", "9", "first: Enter a whole number.", null],
    ["-1", "9", "first: Must be at least 0.", null],
    ["0", "24", "last: Must be less than 24.", null],
    ["9", "3", "last: Must be at least 9.", null],
  ] as const)("index range %s..%s", (first, last, error, n) => {
    const r = soundingsOf({ mode: "range", first, last }, 24, null, null);
    expect(r.error).toBe(error);
    expect(r.indices?.length ?? null).toBe(n);
  });
});
