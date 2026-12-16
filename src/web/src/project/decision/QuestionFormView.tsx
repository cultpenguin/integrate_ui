import { useId } from "react";
import { safeText } from "../format";
import {
  MAX_CONSTRAINTS,
  asComparison,
  asThicknessMode,
  className,
  modelLabel,
  modelOf,
  type ConstraintForm,
  type FieldErrors,
  type QuestionForm,
  type SummaryModel,
} from "./question";

interface Props {
  models: readonly SummaryModel[];
  form: QuestionForm;
  errors: readonly FieldErrors[];
  sentence: string;
  disabled: boolean;
  onChange: (index: number, patch: Partial<ConstraintForm>) => void;
  onAdd: () => void;
  onRemove: (index: number) => void;
}

function FieldError({ id, text }: { id: string; text: string | undefined }) {
  if (text === undefined) return null;
  return (
    <span id={id} role="alert" className="field-error">
      {text}
    </span>
  );
}

function ConstraintFields({
  index,
  total,
  models,
  c,
  errors,
  disabled,
  onChange,
  onRemove,
  metric = false,
}: {
  index: number;
  total: number;
  models: readonly SummaryModel[];
  c: ConstraintForm;
  errors: FieldErrors;
  disabled: boolean;
  onChange: (patch: Partial<ConstraintForm>) => void;
  onRemove: () => void;
  /** The volume question (step 2): what to measure only, no thickness comparison and no "Not". */
  metric?: boolean;
}) {
  const ids = {
    model: useId(),
    cmp: useId(),
    value: useId(),
    valueErr: useId(),
    mode: useId(),
    tcmp: useId(),
    thick: useId(),
    thickErr: useId(),
    dmin: useId(),
    dminErr: useId(),
    dmax: useId(),
    dmaxErr: useId(),
    classesErr: useId(),
  };
  const model = modelOf(models, c.model);
  const discrete = model?.is_discrete === true;

  function pickModel(value: number) {
    const next = modelOf(models, value);
    onChange({ model: value, classIds: next?.is_discrete === true && next.class_ids[0] !== undefined ? [next.class_ids[0]] : [] });
  }

  return (
    <fieldset className="constraint" disabled={disabled}>
      <legend>{metric ? "Material to sum up" : `Condition ${index + 1}`}</legend>
      <div className="field field--row">
        <label htmlFor={ids.model}>Model</label>
        <select id={ids.model} value={c.model} onChange={(e) => pickModel(Number(e.target.value))}>
          {models.map((m) => (
            <option key={m.index} value={m.index}>
              {`${modelLabel(m, m.index)}${m.is_discrete ? " (classes)" : ""}`}
            </option>
          ))}
        </select>
      </div>

      {discrete ? (
        <fieldset className="constraint-classes" aria-describedby={errors.classes === undefined ? undefined : ids.classesErr}>
          <legend>Classes (any of)</legend>
          <div className="class-checks">
            {(model?.class_ids ?? []).map((id) => (
              <label key={id} className="check">
                <input
                  type="checkbox"
                  checked={c.classIds.includes(id)}
                  onChange={(e) =>
                    onChange({ classIds: e.target.checked ? [...c.classIds, id] : c.classIds.filter((x) => x !== id) })
                  }
                />
                {className(model, id)}
              </label>
            ))}
          </div>
          <FieldError id={ids.classesErr} text={errors.classes} />
        </fieldset>
      ) : (
        <div className="field field--row">
          <label htmlFor={ids.cmp}>Model value is</label>
          <select id={ids.cmp} value={c.valueComparison} onChange={(e) => onChange({ valueComparison: asComparison(e.target.value) })}>
            <option value="<">below (&lt;)</option>
            <option value="<=">at most (&lt;=)</option>
            <option value=">">above (&gt;)</option>
            <option value=">=">at least (&gt;=)</option>
          </select>
          <label htmlFor={ids.value}>Value (model units)</label>
          <input
            id={ids.value}
            type="text"
            inputMode="decimal"
            value={c.valueThreshold}
            onChange={(e) => onChange({ valueThreshold: e.target.value })}
            aria-invalid={errors.valueThreshold !== undefined}
            aria-describedby={errors.valueThreshold === undefined ? undefined : ids.valueErr}
          />
          <FieldError id={ids.valueErr} text={errors.valueThreshold} />
        </div>
      )}

      <div className="field field--row">
        <label htmlFor={ids.mode}>Thickness is measured as</label>
        <select
          id={ids.mode}
          value={c.thicknessMode}
          onChange={(e) => onChange({ thicknessMode: asThicknessMode(e.target.value) })}
        >
          <option value="cumulative">cumulative (all layers added up)</option>
          <option value="from_surface">top layer (the body that starts at the surface)</option>
          <option value="first_occurrence">first occurrence (the first continuous body, at any depth)</option>
        </select>
      </div>
      {c.thicknessMode === "from_surface" && (
        <p className="hint">Use this for overburden. It is 0 m where something else is on top; with a top depth, the body must start there.</p>
      )}
      {c.thicknessMode === "first_occurrence" && (
        <p className="hint">First occurrence is slower: it can take a minute or more on a large file.</p>
      )}

      {!metric && (
        <div className="field field--row">
          <label htmlFor={ids.tcmp}>Thickness is</label>
          <select
            id={ids.tcmp}
            value={c.thicknessComparison}
            onChange={(e) => onChange({ thicknessComparison: asComparison(e.target.value) })}
          >
            <option value=">">more than (&gt;)</option>
            <option value=">=">at least (&gt;=)</option>
            <option value="<">less than (&lt;)</option>
            <option value="<=">at most (&lt;=)</option>
          </select>
          <label htmlFor={ids.thick}>Thickness [m]</label>
          <input
            id={ids.thick}
            type="text"
            inputMode="decimal"
            value={c.thicknessThreshold}
            onChange={(e) => onChange({ thicknessThreshold: e.target.value })}
            aria-invalid={errors.thicknessThreshold !== undefined}
            aria-describedby={errors.thicknessThreshold === undefined ? undefined : ids.thickErr}
          />
          <FieldError id={ids.thickErr} text={errors.thicknessThreshold} />
        </div>
      )}

      <div className="field field--row">
        <label htmlFor={ids.dmin}>Depth from [m]</label>
        <input
          id={ids.dmin}
          type="text"
          inputMode="decimal"
          value={c.depthMin}
          onChange={(e) => onChange({ depthMin: e.target.value })}
          aria-invalid={errors.depthMin !== undefined}
          aria-describedby={errors.depthMin === undefined ? undefined : ids.dminErr}
        />
        <FieldError id={ids.dminErr} text={errors.depthMin} />
        <label htmlFor={ids.dmax}>to [m]</label>
        <input
          id={ids.dmax}
          type="text"
          inputMode="decimal"
          value={c.depthMax}
          placeholder="no limit"
          onChange={(e) => onChange({ depthMax: e.target.value })}
          aria-invalid={errors.depthMax !== undefined}
          aria-describedby={errors.depthMax === undefined ? undefined : ids.dmaxErr}
        />
        <FieldError id={ids.dmaxErr} text={errors.depthMax} />
      </div>

      {!metric && (
        <div className="field field--row">
          <label className="check">
            <input type="checkbox" checked={c.negate} onChange={(e) => onChange({ negate: e.target.checked })} />
            Not: the opposite of this condition
          </label>
          {total > 1 && (
            <button type="button" className="button" onClick={onRemove}>
              {`Remove condition ${index + 1}`}
            </button>
          )}
        </div>
      )}
    </fieldset>
  );
}

/** Step 1: one to three conditions combined with AND, and the question in plain words. */
export default function QuestionFormView({ models, form, errors, sentence, disabled, onChange, onAdd, onRemove }: Props) {
  return (
    <div className="question-form">
      {form.constraints.map((c, i) => (
        <ConstraintFields
          key={i}
          index={i}
          total={form.constraints.length}
          models={models}
          c={c}
          errors={errors[i] ?? {}}
          disabled={disabled}
          onChange={(patch) => onChange(i, patch)}
          onRemove={() => onRemove(i)}
        />
      ))}
      {form.constraints.length < MAX_CONSTRAINTS && (
        <button type="button" className="button" disabled={disabled} onClick={onAdd}>
          Add a condition (AND)
        </button>
      )}
      <p className="question-sentence" aria-live="polite">
        <span className="hint">The question: </span>
        <strong>{safeText(sentence, 600)}</strong>
      </p>
    </div>
  );
}

/** Step 2: the one material whose thickness is summed into a volume, and the sentence. */
export function MetricFormView({
  models,
  form,
  errors,
  sentence,
  disabled,
  onChange,
}: {
  models: readonly SummaryModel[];
  form: QuestionForm;
  errors: readonly FieldErrors[];
  sentence: string;
  disabled: boolean;
  onChange: (patch: Partial<ConstraintForm>) => void;
}) {
  const c = form.constraints[0];
  if (c === undefined) return null;
  return (
    <div className="question-form">
      <ConstraintFields index={0} total={1} models={models} c={c} errors={errors[0] ?? {}} disabled={disabled} onChange={onChange} onRemove={() => undefined} metric />
      <p className="question-sentence" aria-live="polite">
        <span className="hint">Volume of the </span>
        <strong>{safeText(sentence, 600)}</strong>
      </p>
    </div>
  );
}
