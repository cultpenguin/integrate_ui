import { describe, expect, it } from "vitest";
import { applyValues, carryOver, evaluate, initialState, isChanged, parseNumberText, requestParts, resetToDefaults, NAME_RULE } from "./formState";
import { parseSpec } from "./spec";
import { moduleSpec } from "./testSpecs";

const layered = parseSpec(moduleSpec("prior_model_layered"));
const smooth = parseSpec(moduleSpec("prior_model_smooth"));
const blocky = parseSpec(moduleSpec("prior_model_blocky"));

const field = (name: string) => {
  const f = layered.fields.find((x) => x.name === name);
  if (f === undefined) throw new Error(name);
  return f;
};

describe("number text", () => {
  it.each([
    ["", null],
    ["  ", null],
    ["12", 12],
    ["-0.5", -0.5],
    [".5", 0.5],
    ["1e3", 1000],
    ["0x10", "0x10"],
    ["abc", "abc"],
  ] as const)("%j -> %j", (text, value) => {
    expect(parseNumberText(text)).toBe(value);
  });
});

describe("the form state", () => {
  it("starts at the spec defaults and is valid; the seed is set by the page", () => {
    const state = initialState(layered, { seed: 42 });
    expect(state.drafts.N).toBe("100000");
    expect(state.drafts.seed).toBe("42");
    expect(state.drafts.lay_dist).toBe("uniform");
    const ev = evaluate(layered, state);
    expect(ev.errors).toEqual([]);
    const parts = requestParts(layered, ev.sent);
    expect(parts.output).toBeNull();
    expect(parts.params.seed).toBe(42);
    expect("output" in parts.params).toBe(false);
  });

  it("refuses an empty number (Required.) and text (Enter a number. / Enter a whole number.)", () => {
    const s = initialState(layered);
    const ev = evaluate(layered, { ...s, drafts: { ...s.drafts, z_max: "", N: "abc", RHO_min: "x" } });
    expect(ev.errors.map((e) => [e.field, e.message])).toEqual(
      expect.arrayContaining([
        ["z_max", "Required."],
        ["N", "Enter a whole number."],
        ["RHO_min", "Enter a number."],
      ]),
    );
  });

  it("checks the output name as the server does", () => {
    const s = initialState(layered);
    const bad = evaluate(layered, { ...s, drafts: { ...s.drafts, output: "../x" } });
    expect(bad.errors).toEqual([{ field: "output", message: NAME_RULE }]);
    const good = evaluate(layered, { ...s, drafts: { ...s.drafts, output: "my_prior-1.h5" } });
    expect(good.errors).toEqual([]);
    expect(requestParts(layered, good.sent).output).toBe("my_prior-1.h5");
    const empty = evaluate(layered, { ...s, drafts: { ...s.drafts, output: "  " } });
    expect(requestParts(layered, empty.sent).output).toBeNull();
  });

  it("presets change only their fields and count the changes", () => {
    const s = initialState(layered, { seed: 1 });
    const preset = layered.presets.find((p) => p.id === "chi2-3-dof");
    expect(preset).toBeDefined();
    const { state, changed } = applyValues(layered, s, preset?.values ?? {});
    expect(changed).toBe(4); // lay_dist, NLAY_deg, RHO_min, RHO_max
    expect(state.drafts.N).toBe("100000");
    expect(state.drafts.seed).toBe("1");
  });

  it("reset restores the library defaults and keeps the seed and the output name", () => {
    const s = initialState(layered, { seed: 9 });
    const edited = { ...s, drafts: { ...s.drafts, N: "5", output: "mine", RHO_max: "10" } };
    const back = resetToDefaults(layered, edited);
    expect(back.drafts.N).toBe("100000");
    expect(back.drafts.RHO_max).toBe("5000");
    expect(back.drafts.output).toBe("mine");
    expect(back.drafts.seed).toBe("9");
  });

  it("counts changes against the default, never for the app's own fields", () => {
    const s = initialState(layered, { seed: 3 });
    expect(isChanged(field("seed"), s)).toBe(false);
    expect(isChanged(field("dz"), s)).toBe(false);
    expect(isChanged(field("dz"), { ...s, drafts: { ...s.drafts, dz: "2" } })).toBe(true);
  });
});

describe("switching generator carries over same-named valid values", () => {
  it("keeps N, z_max, dz, RHO_* and the seed; others take the new defaults", () => {
    const s = initialState(layered, { seed: 5 });
    const edited = { ...s, drafts: { ...s.drafts, N: "2000", z_max: "120", RHO_min: "2", RHO_max: "800", lay_dist: "chi2" } };
    const moved = carryOver(layered, edited, smooth, initialState(smooth));
    expect(moved.state.drafts.N).toBe("2000");
    expect(moved.state.drafts.z_max).toBe("120");
    expect(moved.state.drafts.RHO_min).toBe("2");
    expect(moved.state.drafts.RHO_max).toBe("800");
    expect(moved.state.drafts.seed).toBe("5");
    // layered's 'log-uniform' is a valid RHO_dist of smooth too
    expect(moved.state.drafts.RHO_dist).toBe("log-uniform");
    expect(moved.state.drafts.corr_length).toBe("15");
    expect(moved.restored).toBe(0);
    const total = smooth.fields.filter((f) => !f.app).length;
    expect(moved.kept + moved.defaults).toBe(total);
    expect(evaluate(smooth, moved.state).errors).toEqual([]);
  });

  it("does not carry a value the new spec refuses (RHO_dist 'normal' is not offered by smooth)", () => {
    const s = initialState(layered);
    const moved = carryOver(layered, { ...s, drafts: { ...s.drafts, RHO_dist: "normal" } }, smooth, initialState(smooth));
    expect(moved.state.drafts.RHO_dist).toBe("lognormal");
  });

  it("restores the values a generator was left with earlier", () => {
    const base = initialState(blocky);
    const left = { ...base, drafts: { ...base.drafts, blocky_scale: "7" } };
    const moved = carryOver(layered, initialState(layered), blocky, left);
    expect(moved.state.drafts.blocky_scale).toBe("7");
    expect(moved.restored).toBe(1);
  });
});
