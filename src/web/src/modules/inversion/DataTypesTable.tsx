// The data types table (`x-widget: "data_types"`, docs/design/inversion-rejection.md §2.1, §2.2, §10; ADR-0006
// amendment 2026-11-11): one row per `/D{i}` of the DATA file with the use checkbox (`id_use`), the read-only noise,
// the number of values and the PRIOR match (cross-file facts served by the backend, not rules), and the temperature
// cells. With two or more data types a switch `Separate temperature per data type` (default off) shows the per-row
// `Temperature` / `T_base` columns, which are the `x-per-type` lists `autoT_types` / `T_base_types` in `id_use`
// order; with one data type the row's cells are the scalars `autoT` / `T_base`.
import { useId, useRef } from "react";
import type { Draft } from "../formState";
import { numberText, parseNumberText } from "../formState";
import type { WidgetProps } from "../widgets";
import type { InversionDataType } from "./context";
import {
  AUTO_HINT,
  FIXED_GAUSSIAN_HINT,
  FIXED_MULTINOMIAL_HINT,
  NOISE_HINT,
  SWITCH_LABEL,
  SWITCH_OFF_HINT,
  SWITCH_ON_HINT,
  dataTypesCaption,
  fixedLiveText,
  matchText,
  valuesText,
} from "./texts";

const list = (d: Draft | undefined): readonly (string | number | boolean | null)[] => (Array.isArray(d) ? d : []);
const typeLabel = (t: InversionDataType): string => `/D${t.id}${t.name === null || t.name === "" ? "" : ` ${t.name}`}`;
const textOf = (v: unknown): string => (typeof v === "string" ? v : typeof v === "number" ? numberText(v) : "");

/** The per-row message of a list error (`Value 2: Must be greater than 0.` is row 2's `Must be greater than 0.`). */
export function rowMessages(messages: readonly string[], k: number): string[] {
  const out: string[] = [];
  for (const m of messages) {
    const hit = /^Value (\d+): (.*)$/.exec(m);
    if (hit !== null && Number(hit[1]) === k + 1) out.push(hit[2] ?? "");
  }
  return out;
}

function fixedHint(t: InversionDataType, tBase: string): string {
  if (t.noise === "multinomial") return FIXED_MULTINOMIAL_HINT;
  const v = parseNumberText(tBase);
  return typeof v === "number" && v > 0 && v !== 1 ? `${FIXED_GAUSSIAN_HINT} ${fixedLiveText(v)}` : FIXED_GAUSSIAN_HINT;
}

export default function DataTypesTable({ id, state, describedBy, context, setDrafts, touch, idOf, messagesOf }: WidgetProps) {
  const base = useId();
  const memory = useRef(new Map<number, { auto: number; tBase: string }>());
  const facts = context.inversion;
  const inputs = facts?.inputs ?? null;
  if (inputs === null || facts === undefined) return null;
  const types = inputs.data_types;
  const nTypes = types.length;
  const perType = nTypes >= 2 && state.drafts.per_type_T === true;
  const showTemp = nTypes === 1 || perType;
  const ids = list(state.drafts.id_use).filter((v): v is number => typeof v === "number");
  const autos = list(state.drafts.autoT_types);
  const tBases = list(state.drafts.T_base_types);
  const tableId = `${base}-table`;
  const switchHintId = `${base}-switch-hint`;
  const firstUsable = types.find((t) => t.usable)?.id ?? null;
  const listErrors = { auto: messagesOf("autoT_types"), tBase: messagesOf("T_base_types") };
  const firstBadRow = tBases.findIndex((_, k) => rowMessages(listErrors.tBase, k).length > 0);

  const setUse = (t: InversionDataType, on: boolean) => {
    const chosen = new Set(ids);
    if (on) chosen.add(t.id);
    else {
      const k = ids.indexOf(t.id);
      if (k >= 0) memory.current.set(t.id, { auto: autos[k] === 0 ? 0 : 1, tBase: textOf(tBases[k]) || "1" });
      chosen.delete(t.id);
    }
    const nextIds = types.filter((x) => chosen.has(x.id)).map((x) => x.id);
    const nextAutos = nextIds.map((i) => {
      const k = ids.indexOf(i);
      return k >= 0 ? (autos[k] === 0 ? 0 : 1) : (memory.current.get(i)?.auto ?? 1);
    });
    const nextTBases = nextIds.map((i) => {
      const k = ids.indexOf(i);
      return k >= 0 ? textOf(tBases[k]) : (memory.current.get(i)?.tBase ?? "1");
    });
    setDrafts({ id_use: nextIds, autoT_types: nextAutos, T_base_types: nextTBases });
  };
  const setRowAuto = (k: number, auto: number) => setDrafts({ autoT_types: ids.map((_, j) => (j === k ? auto : autos[j] === 0 ? 0 : 1)) });
  const setRowTBase = (k: number, text: string) => setDrafts({ T_base_types: ids.map((_, j) => (j === k ? text : textOf(tBases[j]))) });

  return (
    <div className="inversion-types">
      <p className="hint field-hint">{NOISE_HINT}</p>
      {nTypes >= 2 && (
        <>
          <span className="check">
            <input
              id={idOf("per_type_T")}
              type="checkbox"
              role="switch"
              checked={perType}
              aria-controls={tableId}
              aria-describedby={switchHintId}
              onChange={(e) => setDrafts({ per_type_T: e.target.checked })}
              onBlur={() => touch("per_type_T")}
            />
            <label htmlFor={idOf("per_type_T")}>{SWITCH_LABEL}</label>
          </span>
          <p id={switchHintId} className="hint field-hint">
            {perType ? SWITCH_ON_HINT : SWITCH_OFF_HINT}
          </p>
        </>
      )}
      <div className="table-scroll">
        <table id={tableId} className="data-table inversion-types-table">
          <caption>{dataTypesCaption(facts.dataFile ?? inputs.data, perType)}</caption>
          <thead>
            <tr>
              <th scope="col">Use</th>
              <th scope="col">Data type</th>
              <th scope="col">Noise</th>
              <th scope="col">Values</th>
              <th scope="col">PRIOR match</th>
              {showTemp && (
                <>
                  <th scope="col">Temperature</th>
                  <th scope="col">T_base</th>
                </>
              )}
            </tr>
          </thead>
          <tbody>
            {types.map((t) => {
              const k = ids.indexOf(t.id);
              const used = k >= 0 && t.usable;
              const reasonId = `${base}-reason-${t.id}`;
              const noiseReason = !t.usable && t.reason !== null && t.noise === "none";
              const matchReason = !t.usable && t.reason !== null && !noiseReason;
              const useDescribed = [t.usable ? null : t.reason !== null ? reasonId : null, describedBy ?? null].filter((x) => x !== null).join(" ") || undefined;
              // The temperature of this row: the scalars with one type, else the row's list entries.
              const single = nTypes === 1;
              const remembered = memory.current.get(t.id);
              const auto = single ? (state.drafts.autoT === 0 ? 0 : 1) : k >= 0 ? (autos[k] === 0 ? 0 : 1) : (remembered?.auto ?? 1);
              const tBase = single ? textOf(state.drafts.T_base) : k >= 0 ? textOf(tBases[k]) : (remembered?.tBase ?? "1");
              const tempOff = !(single ? t.usable : used);
              const tempHintId = `${base}-temp-${t.id}`;
              const tBaseErrId = `${base}-tbase-err-${t.id}`;
              const tBaseMessages = single ? messagesOf("T_base") : k >= 0 ? rowMessages(listErrors.tBase, k) : [];
              const autoMessages = single ? messagesOf("autoT") : k >= 0 ? rowMessages(listErrors.auto, k) : [];
              const tBaseId = single ? idOf("T_base") : k === (firstBadRow >= 0 ? firstBadRow : 0) ? idOf("T_base_types") : undefined;
              const autoId = single ? idOf("autoT") : k === 0 ? idOf("autoT_types") : undefined;
              return (
                <tr key={t.id} className={t.usable ? undefined : "inversion-type--off"}>
                  <td>
                    <input
                      id={t.id === firstUsable ? id : undefined}
                      type="checkbox"
                      checked={used}
                      disabled={!t.usable}
                      aria-label={`Use ${typeLabel(t)}`}
                      aria-describedby={useDescribed}
                      onChange={(e) => setUse(t, e.target.checked)}
                      onBlur={() => touch("id_use")}
                    />
                  </td>
                  <th scope="row" className="field-mono">
                    {typeLabel(t)}
                  </th>
                  <td>{noiseReason ? <span id={reasonId}>{t.reason}</span> : t.noise_text}</td>
                  <td>{valuesText(t, inputs.n_soundings)}</td>
                  <td>{matchReason ? <span id={reasonId}>{t.reason}</span> : t.prior_values === null && !t.usable ? "—" : matchText(t)}</td>
                  {showTemp && (
                    <>
                      <td>
                        <select
                          id={autoId}
                          value={String(auto)}
                          disabled={tempOff}
                          aria-label={`Temperature for /D${t.id}`}
                          aria-describedby={tempOff ? undefined : tempHintId}
                          aria-invalid={autoMessages.length > 0 || undefined}
                          onChange={(e) => (single ? setDrafts({ autoT: Number(e.target.value) }) : setRowAuto(k, Number(e.target.value)))}
                          onBlur={() => touch(single ? "autoT" : "autoT_types")}
                        >
                          <option value="1">Auto</option>
                          <option value="0">Fixed</option>
                        </select>
                        {!tempOff && (
                          <p id={tempHintId} className="hint field-hint">
                            {auto === 1 ? AUTO_HINT : fixedHint(t, tBase)}
                          </p>
                        )}
                      </td>
                      <td>
                        <input
                          id={tBaseId}
                          type="number"
                          className="field-number"
                          step="any"
                          min={0}
                          value={tBase}
                          disabled={tempOff || auto === 1}
                          aria-label={`T_base for /D${t.id}`}
                          aria-describedby={tBaseMessages.length > 0 ? tBaseErrId : undefined}
                          aria-invalid={tBaseMessages.length > 0 || undefined}
                          onChange={(e) => (single ? setDrafts({ T_base: e.target.value }) : setRowTBase(k, e.target.value))}
                          onBlur={() => touch(single ? "T_base" : "T_base_types")}
                        />
                        {tBaseMessages.length > 0 && (
                          <p id={tBaseErrId} className="field-error">
                            {tBaseMessages.join(" ")}
                          </p>
                        )}
                      </td>
                    </>
                  )}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}
