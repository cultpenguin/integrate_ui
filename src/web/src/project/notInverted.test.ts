import { describe, expect, it } from "vitest";
import {
  decisionRefusal,
  leftOut,
  NONE_CHOSEN_INVERTED,
  notInvertedEstimateSentence,
  postNameOf,
  SEED_NOT_INVERTED,
  voronoi3dRefusal,
} from "./notInverted";

describe("not inverted in this run: the page side (inversion-rejection §8)", () => {
  it("names the POST by the last part of its project path", () => {
    expect(postNameOf("runs/a/POST.h5")).toBe("POST.h5");
    expect(postNameOf("POST.h5")).toBe("POST.h5");
  });

  it("maps the two subset-run 409 details to the §8 texts and leaves everything else to the step", () => {
    const decision = decisionRefusal("POST.h5");
    expect(decision(409, "no sounding was inverted in this run")).toBe(
      "No sounding of POST.h5 was inverted in this run, so there is no posterior to ask.",
    );
    expect(decision(409, "the seed was not inverted in this run")).toBe(SEED_NOT_INVERTED);
    expect(decision(409, "not a posterior file with the needed arrays")).toBeUndefined();
    expect(decision(422, "no sounding was inverted in this run")).toBeUndefined();
    expect(decision(null, null)).toBeUndefined();
    expect(voronoi3dRefusal(409, "no sounding was inverted in this run")).toBe(NONE_CHOSEN_INVERTED);
    expect(voronoi3dRefusal(409, "the seed was not inverted in this run")).toBeUndefined();
    expect(voronoi3dRefusal(409, null)).toBeUndefined();
  });

  it("says before a run how many soundings will be left out, only when there are some", () => {
    expect(notInvertedEstimateSentence(undefined)).toBeNull();
    expect(notInvertedEstimateSentence(0)).toBeNull();
    expect(notInvertedEstimateSentence(1)).toBe("1 sounding was not inverted in this run and will be left out.");
    expect(notInvertedEstimateSentence(150534)).toBe("150,534 soundings were not inverted in this run and will be left out.");
  });

  it("gives a result's left-out sentence only for k > 0", () => {
    const sentence = (k: number) => `k=${k}`;
    expect(leftOut(undefined, sentence)).toBeNull();
    expect(leftOut(0, sentence)).toBeNull();
    expect(leftOut(3, sentence)).toBe("k=3");
  });
});
