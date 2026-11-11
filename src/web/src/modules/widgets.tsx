// The custom widgets of the module form (`x-widget`, docs/design/module-form.md §2): a registry, so a later module adds
// one by name and the renderer keeps no per-module code.
import { useEffect, useState, type ComponentType } from "react";
import { api } from "../api/client";
import type { components } from "../api/generated/schema";
import type { Draft, FormState } from "./formState";
import type { InversionWidgetContext } from "./inversion/context";
import type { FieldSpec } from "./spec";

type H5File = components["schemas"]["H5File"];
type H5Inspection = components["schemas"]["H5Inspection"];

/** What the output name field knows from the server's check (`POST /api/modules/{id}/call`). */
export interface OutputInfo {
  /** The name a run would write when the field is left as it is (`ModuleCallText.output`). */
  suggested: string | null;
  /** A file of that name exists in the project. */
  taken: boolean;
  /** The next free name (`_2`, `_3`, ...). */
  free: string | null;
}

export interface WidgetContext {
  /** The project's files (the file scan). */
  files: readonly H5File[];
  output: OutputInfo;
  /** Labels of file options by path (e.g. ` (no forward data)` added to a PRIOR without `/D{k}`). */
  fileLabel?: (path: string) => string;
  /** The inversion page's facts and soundings (only its widgets read it). */
  inversion?: InversionWidgetContext;
}

export interface WidgetProps {
  field: FieldSpec;
  id: string;
  value: Draft;
  state: FormState;
  onChange: (draft: Draft) => void;
  onBlur: () => void;
  describedBy: string | undefined;
  invalid: boolean;
  context: WidgetContext;
  /** Id of an extra note the widget renders below itself (the name-taken notice); add it to `aria-describedby`. */
  noteId: string;
  /** Set several fields at once (a widget that draws other fields too, e.g. the `x-per-type` columns of its rows). */
  setDrafts: (drafts: Readonly<Record<string, Draft>>) => void;
  /** Mark a field as left (its checks show from then on). */
  touch: (name: string) => void;
  /** The control id of any field (the error summary focuses it). */
  idOf: (name: string) => string;
  /** The messages shown for any field (for the columns a widget draws). */
  messagesOf: (name: string) => readonly string[];
}

export type Widget = ComponentType<WidgetProps>;
export type WidgetRegistry = Readonly<Record<string, Widget>>;

const newestFirst = (a: H5File, b: H5File): number => (b.modified ?? "").localeCompare(a.modified ?? "");

/** `x-widget: file`, `direction: in`: the project's files of a role; `direction: out`: a file name. */
function FileWidget(props: WidgetProps) {
  return props.field.file?.direction === "out" ? <OutputName {...props} /> : <FileChoice {...props} />;
}

function FileChoice({ field, id, value, onChange, onBlur, describedBy, invalid, context }: WidgetProps) {
  const role = field.file?.role ?? "";
  const files = context.files.filter((f) => f.file_type === role && f.error === null).slice().sort(newestFirst);
  const current = typeof value === "string" ? value : "";
  if (files.length === 0) {
    return (
      <select id={id} disabled aria-describedby={describedBy}>
        <option>{`No ${role} file in this project.`}</option>
      </select>
    );
  }
  return (
    <select
      id={id}
      value={current}
      aria-describedby={describedBy}
      aria-invalid={invalid || undefined}
      onBlur={onBlur}
      onChange={(e) => onChange(e.target.value === "" ? null : e.target.value)}
    >
      {(field.nullable || current === "") && <option value="">none</option>}
      {files.map((f) => (
        <option key={f.path} value={f.path}>
          {context.fileLabel?.(f.path) ?? f.path}
        </option>
      ))}
    </select>
  );
}

function OutputName({ id, value, onChange, onBlur, describedBy, invalid, context, field, noteId }: WidgetProps) {
  const shown = typeof value === "string" ? value : (context.output.suggested ?? "");
  const { taken, free } = context.output;
  const name = typeof value === "string" && value.trim() !== "" ? value.trim() : context.output.suggested;
  return (
    <>
      <input
        id={id}
        type="text"
        className="field-mono"
        value={shown}
        maxLength={field.maxLength ?? undefined}
        autoComplete="off"
        spellCheck={false}
        aria-describedby={describedBy}
        aria-invalid={invalid || undefined}
        onBlur={onBlur}
        onChange={(e) => onChange(e.target.value)}
      />
      {taken && name !== null && !invalid && (
        <p id={noteId} className="field-note">
          {`A file named ${name} already exists in this project.`}
          {free !== null && free !== name && (
            <>
              {" "}
              <button type="button" className="link-button" onClick={() => onChange(free)}>
                {`Use ${free}`}
              </button>
            </>
          )}
        </p>
      )}
    </>
  );
}

/** `/M{i}` -> a matcher of `/M1`, `/M2`, ... */
function patternRegex(pattern: string): RegExp {
  const escaped = pattern.replace(/[.*+?^$()|[\]\\]/g, "\\$&").split("{i}").join("(\\d+)");
  return new RegExp(`^${escaped}$`);
}

/** `x-widget: h5key`: the keys of the file chosen in `x-h5.file_field` that match `x-h5.pattern`. */
function H5KeyWidget({ field, id, value, onChange, onBlur, describedBy, invalid, state }: WidgetProps) {
  const fileField = field.h5?.fileField ?? "";
  const file = state.drafts[fileField];
  const path = typeof file === "string" && file !== "" ? file : null;
  const [keys, setKeys] = useState<{ path: string; keys: { key: string; label: string }[] } | null>(null);
  useEffect(() => {
    if (path === null) return;
    let live = true;
    const re = patternRegex(field.h5?.pattern ?? "");
    void (async () => {
      try {
        const r = await api.GET("/api/project/h5", { params: { query: { path } } });
        if (!live || r.data === undefined) return;
        const data: H5Inspection = r.data;
        const found = data.datasets
          .filter((d) => re.test(d.name.startsWith("/") ? d.name : `/${d.name}`))
          .map((d) => {
            const key = d.name.startsWith("/") ? d.name : `/${d.name}`;
            const label = typeof d.attributes.name === "string" ? `${key} ${d.attributes.name}` : key;
            return { key, label };
          });
        setKeys({ path, keys: found });
      } catch {
        if (live) setKeys({ path, keys: [] });
      }
    })();
    return () => {
      live = false;
    };
  }, [path, field.h5?.pattern]);
  if (path === null) {
    return (
      <select id={id} disabled aria-describedby={describedBy}>
        <option>Choose the file first.</option>
      </select>
    );
  }
  const options = keys?.path === path ? keys.keys : [];
  return (
    <select
      id={id}
      value={typeof value === "string" ? value : ""}
      aria-describedby={describedBy}
      aria-invalid={invalid || undefined}
      onBlur={onBlur}
      onChange={(e) => onChange(e.target.value === "" ? null : e.target.value)}
    >
      <option value="">{field.nullable ? "none" : "—"}</option>
      {options.map((o) => (
        <option key={o.key} value={o.key}>
          {o.label}
        </option>
      ))}
    </select>
  );
}

export const DEFAULT_WIDGETS: WidgetRegistry = { file: FileWidget, h5key: H5KeyWidget };
