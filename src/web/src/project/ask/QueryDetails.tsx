// Under the answer (docs/design/ask.md §5): how the AI model understood the question, the editable Query JSON (Run
// this JSON without the AI model, Save, Load) and the folded Python of the answer (ADR-0016; the job's own
// `library_calls`, never text built here).
import { useEffect, useId, useRef, useState, type KeyboardEvent, type RefObject } from "react";
import PythonFold from "../../ui/PythonFold";
import { safeText } from "../format";
import { usePersistentFold } from "./folds";
import { downloadText, fieldErrorLines, JSON_PLACEHOLDER, MAX_JSON_CHARS, queryFileName, readQueryFile, routeQueryJson } from "./queryJson";
import type { AskApi } from "./useAsk";

export const NOT_YOUR_EDITS = "(describes the original question, not your edits)";
export const NO_INTERPRETATION = "No interpretation: this query was not written by the AI model.";

export function Interpretation({ ask }: { ask: AskApi }) {
  const [open, setOpen] = usePersistentFold("interpretation");
  const t = ask.translation;
  if (t === null && ask.answer === null) return null;
  return (
    <details className="ask-fold" open={open} onToggle={(e) => e.currentTarget.open !== open && setOpen(e.currentTarget.open)}>
      <summary>{ask.notYourEdits ? `How the question was understood ${NOT_YOUR_EDITS}` : "How the question was understood"}</summary>
      <div className="ask-fold-body">
        {t === null ? (
          <p>{NO_INTERPRETATION}</p>
        ) : (
          <>
            <p>
              {ask.notYourEdits ? "Describes the original question, not your edits: " : ""}
              {safeText(t.result.interpretation, 1000)}
            </p>
            <p className="hint">{`Translated by ${safeText(t.model, 200)}.`}</p>
          </>
        )}
      </div>
    </details>
  );
}

export function QueryJson({
  ask,
  postPath,
  blocked,
  openBySelf,
  runRef,
}: {
  ask: AskApi;
  postPath: string;
  /** Run this JSON cannot be used (the PRIOR is missing, a run is going on). */
  blocked: boolean;
  /** Open without remembering (LiteLLM missing, an AI answer to fix by hand). */
  openBySelf: boolean;
  runRef: RefObject<HTMLButtonElement | null>;
}) {
  const ids = { field: useId(), hint: useId(), errors: useId() };
  const [open, setOpen] = usePersistentFold("json");
  const [fileError, setFileError] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const fieldRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    if (openBySelf) setOpen(true, false);
  }, [openBySelf, setOpen]);

  const e = ask.evaluate;
  const serverRefused = ask.lastRun === "json" && e.phase === "refused";
  const lines = serverRefused ? fieldErrorLines(e.fieldErrors) : [];
  const serverSentence = serverRefused && lines.length === 0 ? e.message : null;
  const invalid = ask.jsonCheck !== null || lines.length > 0 || serverSentence !== null;

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
      event.preventDefault();
      if (!blocked) ask.runJson();
    }
  };

  const save = () => {
    const routed = routeQueryJson(ask.json, postPath);
    if (!routed.ok && routed.message.startsWith("This is not valid JSON")) {
      setFileError(routed.message);
      return;
    }
    setFileError(null);
    downloadText(ask.json, queryFileName(postPath));
  };

  const load = async (file: File | undefined) => {
    if (fileRef.current !== null) fileRef.current.value = "";
    if (file === undefined) return;
    const read = await readQueryFile(file);
    if (!read.ok) {
      setFileError(read.message);
      return;
    }
    setFileError(null);
    ask.loadJson(file.name, read.text);
    setOpen(true);
    fieldRef.current?.focus();
  };

  return (
    <details className="ask-fold" open={open} onToggle={(ev) => ev.currentTarget.open !== open && setOpen(ev.currentTarget.open)}>
      <summary>Query JSON</summary>
      <div className="ask-fold-body">
        <div className="field">
          <label htmlFor={ids.field}>Query JSON (sent to integrate.query)</label>
          <textarea
            id={ids.field}
            ref={fieldRef}
            className="ask-json"
            rows={12}
            maxLength={MAX_JSON_CHARS}
            spellCheck={false}
            autoCapitalize="off"
            placeholder={JSON_PLACEHOLDER}
            value={ask.json}
            onChange={(ev) => ask.setJson(ev.target.value)}
            onKeyDown={onKeyDown}
            aria-invalid={invalid}
            aria-describedby={invalid ? `${ids.errors} ${ids.hint}` : ids.hint}
          />
        </div>
        {ask.jsonNotRun && <p className="hint">The AI model's answer is in the field above. It was not run: fix it and press Run this JSON.</p>}
        <div id={ids.errors}>
          {ask.jsonCheck !== null && (
            <p role="alert" className="field-error">
              {ask.jsonCheck}
            </p>
          )}
          {lines.length > 0 && (
            <div role="alert" className="field-error">
              <p>The server cannot run this JSON:</p>
              <ul>
                {lines.map((line, i) => (
                  <li key={i}>{line}</li>
                ))}
              </ul>
            </div>
          )}
          {serverSentence !== null && (
            <p role="alert" className="field-error">
              {serverSentence}
            </p>
          )}
        </div>
        <p id={ids.hint} className="hint">
          Edit it and press Run this JSON: no AI model is asked, so it costs nothing. Ctrl+Enter runs it.
        </p>
        <div className="button-row">
          <button ref={runRef} type="button" className="button" disabled={blocked || ask.json.trim() === ""} onClick={ask.runJson}>
            Run this JSON
          </button>
          <button type="button" className="button" disabled={ask.json.trim() === ""} onClick={save}>
            Save JSON...
          </button>
          <button type="button" className="button" onClick={() => fileRef.current?.click()}>
            Load JSON...
          </button>
          <input ref={fileRef} type="file" accept=".json,application/json" className="visually-hidden" tabIndex={-1} aria-hidden="true" onChange={(ev) => void load(ev.target.files?.[0])} />
        </div>
        {fileError !== null && (
          <p role="alert" className="field-error">
            {fileError}
          </p>
        )}
      </div>
    </details>
  );
}

export function AnswerPython({ ask }: { ask: AskApi }) {
  const answer = ask.answer;
  if (answer === null) return null;
  const calls = answer.status.library_calls;
  return <PythonFold code={calls.length === 0 ? null : calls.join("\n")} subject="the answer" copy={true} />;
}

export default function QueryDetails({
  ask,
  postPath,
  blocked,
  openJsonBySelf,
  runRef,
}: {
  ask: AskApi;
  postPath: string;
  blocked: boolean;
  openJsonBySelf: boolean;
  runRef: RefObject<HTMLButtonElement | null>;
}) {
  return (
    <>
      <Interpretation ask={ask} />
      <QueryJson ask={ask} postPath={postPath} blocked={blocked} openBySelf={openJsonBySelf} runRef={runRef} />
      <AnswerPython ask={ask} />
    </>
  );
}
