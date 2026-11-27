// "Try:" example questions and the "What can I ask about?" table (docs/design/ask.md §3.2, §3.4), built in the browser
// from the POST's explore summary with fixed sentence templates: no AI call, no statistic.
import type { SummaryModel } from "../decision/question";

/** The depth of the examples: 30 m, or the deepest layer top (whole metres) of a shallower model. */
export const EXAMPLE_DEPTH_M = 30;
export const MAX_EXAMPLES = 3;

const CLAY = /clay|ler/i;
/** Sand or gravel: the volume step's coarse pattern plus `sand`. */
const COARSE_OR_SAND = /coarse|gravel|grus|stone|sten|groft|sand/i;
const RESISTIVITY = /resist|rho/i;

/** The layer tops of a model with depth, or null (no depth axis, one layer). */
function tops(m: SummaryModel): number[] | null {
  const z = m.depth.z;
  if (z === null || z.length === 0 || m.n_layers <= 1) return null;
  const finite = z.filter((v) => Number.isFinite(v));
  return finite.length === 0 ? null : finite;
}

function depthOf(m: SummaryModel): number {
  const z = tops(m) ?? [];
  const deepest = Math.max(...z);
  return deepest < EXAMPLE_DEPTH_M ? Math.max(0, Math.floor(deepest)) : EXAMPLE_DEPTH_M;
}

const lower = (name: string | undefined, id: number): string => (name === undefined || name.trim() === "" ? `class ${id}` : name.trim().toLowerCase());

export function modelName(m: SummaryModel): string {
  return m.name === null || m.name.trim() === "" ? `M${m.index}` : m.name.trim();
}

/** Up to three example questions for this file (none when no model has depth). */
export function exampleQuestions(models: readonly SummaryModel[]): string[] {
  const withDepth = models.filter((m) => tops(m) !== null);
  if (withDepth.length === 0) return [];
  const out: string[] = [];
  const discrete = withDepth.find((m) => m.is_discrete && m.class_ids.length > 0);
  if (discrete !== undefined) {
    const D = depthOf(discrete);
    const names = discrete.class_names;
    const ids = discrete.class_ids;
    const i1 = Math.max(0, names.findIndex((n) => CLAY.test(n)));
    out.push(`What is the probability of more than 10 m ${lower(names[i1], ids[i1] ?? 0)} in the top ${D} m?`);
    if (ids.length > 1) {
      const sand = names.findIndex((n, i) => i !== i1 && COARSE_OR_SAND.test(n));
      const i2 = sand >= 0 ? sand : i1 === 1 ? 0 : 1;
      out.push(`What is the median thickness of ${lower(names[i2], ids[i2] ?? 0)} in the top ${D} m?`);
    }
  }
  const rho = withDepth.find((m) => !m.is_discrete && RESISTIVITY.test(m.name ?? ""));
  if (rho !== undefined) {
    out.push(`What is the probability that ${modelName(rho)} is above 200 ohm-m over more than 10 m in the top ${depthOf(rho)} m?`);
  }
  if (out.length === 0) {
    const first = withDepth[0] as SummaryModel;
    out.push(`What is the median of ${modelName(first)} in the top ${depthOf(first)} m?`);
  }
  return out.slice(0, MAX_EXAMPLES);
}

export interface ModelRow {
  name: string;
  kind: "classes" | "values" | "one value per sounding";
  depth: string;
  classes: string;
}

function fmt(v: number): string {
  return String(Number(v.toFixed(1)));
}

/** One row of "Models in the prior of this file" per model. */
export function modelRows(models: readonly SummaryModel[]): ModelRow[] {
  return models.map((m) => {
    const z = tops(m);
    const kind: ModelRow["kind"] = m.is_discrete ? "classes" : m.n_layers <= 1 ? "one value per sounding" : "values";
    const depth = z === null ? "—" : `${fmt(Math.min(...z))} to ${fmt(Math.max(...z))} m, ${m.n_layers} layers`;
    const named = m.class_source === "prior";
    const classes = m.is_discrete && m.class_ids.length > 0 ? m.class_ids.map((id, i) => (named && (m.class_names[i] ?? "") !== "" ? `${id} ${m.class_names[i]}` : String(id))).join(" · ") : "—";
    return { name: m.name === null || m.name.trim() === "" ? `M${m.index}` : `M${m.index} ${m.name.trim()}`, kind, depth, classes };
  });
}

/** Some discrete model's class names are not in the PRIOR: ask by class number. */
export const classNamesMissing = (models: readonly SummaryModel[]): boolean => models.some((m) => m.is_discrete && m.class_source !== "prior");
