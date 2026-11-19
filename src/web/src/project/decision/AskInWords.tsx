// "Write it in words": a question translated into the form by an LLM, the library's `query_from_text` run as a
// `text_query` job. The answer only FILLS the form (checked against the app's schema by the server, then here
// against the models of this file); the user reads the LLM's interpretation and the filled form before running.
// The model choice and the key are shared by both steps and live in memory only: the key is sent with the one
// request and never stored (AGENT.md rule 12).
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { api } from "../../api/client";
import type { components } from "../../api/generated/schema";
import { safeText } from "../format";
import JobStatusView from "./JobStatusView";
import type { QuestionForm, SummaryModel, TextQueryResult } from "./question";
import { useJobSlot } from "./useJobSlot";

type LlmInfo = components["schemas"]["LlmInfo"];

export interface LlmSettings {
  info: LlmInfo | null;
  /** The server could not say (jobs off, an old server): the feature is hidden. */
  unavailable: boolean;
  model: string;
  setModel: (model: string) => void;
  apiKey: string;
  setApiKey: (key: string) => void;
}

/** What the server offers, and the model and key of this session (memory only). */
export function useLlmSettings(): LlmSettings {
  const [info, setInfo] = useState<LlmInfo | null>(null);
  const [unavailable, setUnavailable] = useState(false);
  const [model, setModel] = useState<string | null>(null);
  const [apiKey, setApiKey] = useState("");
  useEffect(() => {
    let active = true;
    api.GET("/api/decision/llm").then(
      ({ data }) => {
        if (!active) return;
        if (data === undefined) setUnavailable(true);
        else setInfo(data);
      },
      () => {
        if (active) setUnavailable(true);
      },
    );
    return () => {
      active = false;
    };
  }, []);
  return { info, unavailable, model: model ?? info?.default_model ?? "", setModel, apiKey, setApiKey };
}

/** The provider part of a LiteLLM model string (`anthropic`, `ollama`, ...). */
const providerOf = (model: string): string => model.split("/")[0] ?? "";

function whereText(model: string): string {
  const provider = providerOf(model);
  if (provider === "ollama") {
    return model.endsWith(":cloud")
      ? "This Ollama model runs in Ollama's cloud: your text and the prior's model description leave this machine."
      : "This model runs on your Ollama server.";
  }
  return `Your text and the prior's model description (model names, class names, depth ranges) are sent to ${provider === "" ? "the provider" : provider}.`;
}

const LLM_FAILURES: Record<string, string> = {
  library_error: "The LLM could not turn this into a question the app can run",
  timed_out: "The LLM took too long and was stopped",
  out_of_memory: "The translation needed more memory than this machine allows",
  cancelled: "The translation was cancelled",
};

export default function AskInWords({
  path,
  models,
  llm,
  target,
  onForm,
}: {
  path: string;
  models: readonly SummaryModel[];
  llm: LlmSettings;
  /** `question`: the probability of step 1; `volume`: the material of step 2. */
  target: "question" | "volume";
  /** The answer as the form, or why it cannot be used (a text). */
  onForm: (result: TextQueryResult, models: readonly SummaryModel[]) => QuestionForm | string;
}) {
  const ids = { text: useId(), model: useId(), models: useId(), key: useId() };
  const [text, setText] = useState("");
  const [applied, setApplied] = useState<{ interpretation: string; problem: string | null } | null>(null);
  const slot = useJobSlot({ failures: LLM_FAILURES, needsConfirm: () => false });
  const busy = slot.phase === "estimating" || slot.phase === "starting" || slot.phase === "active";
  const result = slot.phase === "done" ? (slot.status?.text_query_result ?? null) : null;
  const seen = useRef<string | null>(null);
  const onFormRef = useRef(onForm);
  onFormRef.current = onForm;

  useEffect(() => {
    const id = slot.status?.id ?? null;
    if (result === null || id === null || seen.current === id) return;
    seen.current = id;
    const form = onFormRef.current(result, models);
    setApplied({ interpretation: result.interpretation, problem: typeof form === "string" ? form : null });
  }, [result, slot.status, models]);

  const translate = useCallback(() => {
    const trimmed = text.trim();
    if (trimmed === "" || llm.model === "") return;
    setApplied(null);
    const key = llm.apiKey.trim();
    slot.begin({ kind: "text_query", path, text: trimmed.slice(0, 2000), model: llm.model, ...(key === "" ? {} : { api_key: key }) });
  }, [llm.apiKey, llm.model, path, slot, text]);

  if (llm.unavailable) return null;
  if (llm.info !== null && !llm.info.litellm) {
    return <p className="hint">Questions in words need the LiteLLM package on the server (pip install litellm).</p>;
  }
  const placeholder =
    target === "question"
      ? "e.g. the probability that the total thickness of layers above 200 ohm-m is more than 10 m"
      : "e.g. the cumulative thickness of coarse sand and gravel";
  return (
    <details className="ask-words">
      <summary>{target === "question" ? "Write the question in words (LLM)" : "Write the material in words (LLM)"}</summary>
      <div className="ask-words-body">
        <div className="field">
          <label htmlFor={ids.text}>{target === "question" ? "Your question" : "What to sum up"}</label>
          <textarea id={ids.text} rows={2} maxLength={2000} value={text} placeholder={placeholder} onChange={(e) => setText(e.target.value)} />
        </div>
        <div className="field field--row">
          <label htmlFor={ids.model}>LLM model</label>
          <input id={ids.model} className="ask-words-model" type="text" list={ids.models} value={llm.model} onChange={(e) => llm.setModel(e.target.value.trim())} spellCheck={false} />
          <datalist id={ids.models}>
            {(llm.info?.models ?? []).map((m) => (
              <option key={m} value={m} />
            ))}
          </datalist>
          <label htmlFor={ids.key}>API key (optional)</label>
          <input id={ids.key} type="password" autoComplete="off" value={llm.apiKey} onChange={(e) => llm.setApiKey(e.target.value)} placeholder={providerOf(llm.model) === "ollama" ? "not needed" : "from the server's environment"} />
        </div>
        <p className="hint">
          {`${whereText(llm.model)} A key typed here is sent with this request only and never saved.`}
          {llm.info !== null && llm.info.env_keys.length > 0 ? ` The server has ${llm.info.env_keys.join(", ")}.` : ""}
        </p>
        <button type="button" className="button" disabled={busy || text.trim() === "" || llm.model === ""} onClick={translate}>
          Translate into the form
        </button>
        <JobStatusView slot={slot} label="translation" rerun="Change the words or the model and try again." />
        {applied !== null && (
          <div role="status" aria-live="polite" className="decision-summary">
            <p>
              <span className="hint">The LLM understood: </span>
              {safeText(applied.interpretation, 1000)}
            </p>
            <p className={applied.problem === null ? "hint" : "app-status app-status--unavailable"}>
              {applied.problem ?? "The form below is filled in: check it before you run it."}
            </p>
          </div>
        )}
      </div>
    </details>
  );
}
