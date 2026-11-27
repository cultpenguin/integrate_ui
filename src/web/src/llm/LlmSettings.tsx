// The folded "AI model" line and its panel (docs/design/ask.md §2.2, §2.3). The line names the model IN USE and where
// its key comes from (never the key). The panel chooses a local Ollama model or another provider and runs a short
// connection test ("Use this model", the library's `query_test_llm` as an `llm_test` job) before the model is used.
//
// The key field is an UNCONTROLLED password input: React would copy a controlled value into the `value` attribute,
// and a typed key must never be in a DOM attribute. Its value is read at the click and cleared once the model is used.
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { FailureDetail } from "../project/decision/JobStatusView";
import { useJobSlot } from "../project/decision/useJobSlot";
import {
  envKeyFor,
  isCloudOllama,
  isOllama,
  ollamaHost,
  ollamaModels,
  providerOf,
  sourceText,
  whereText,
  type LlmInfo,
} from "./choice";
import { ConnectionAnnouncer, ConnectionLight } from "./ConnectionLight";
import { NO_CONNECTION_REASONS, useLlm } from "./LlmContext";

export const LITELLM_MISSING_LINE = "AI model: not available (LiteLLM is not installed on the server)";
export const TEST_FAILED = "The AI model did not answer. Check the model name and the key.";
export const TEST_CANCELLED = "Test cancelled. The AI model in use did not change.";
export const KEY_AGAIN = "Enter the key again: a key you type is forgotten when the page is closed.";
const CUSTOM = "custom";

const TEST_FAILURES: Record<string, string> = {
  library_error: TEST_FAILED,
  timed_out: TEST_FAILED,
  out_of_memory: TEST_FAILED,
  cancelled: TEST_CANCELLED,
};

type Where = "local" | "other";

interface Draft {
  where: Where;
  ollama: string;
  provider: string;
  model: string;
}

function draftOf(info: LlmInfo, model: string | null): Draft {
  const local = ollamaModels(info);
  const firstLocal = local.find((m) => !isCloudOllama(m)) ?? local[0] ?? "";
  const presets = info.presets ?? [];
  if (model !== null && isOllama(model)) return { where: "local", ollama: model, provider: presets[0]?.provider ?? CUSTOM, model: presets[0]?.model ?? "" };
  if (model !== null && model !== "") {
    const preset = presets.find((p) => p.provider === providerOf(model));
    return { where: "other", ollama: firstLocal, provider: preset?.provider ?? CUSTOM, model };
  }
  const withKey = presets.find((p) => info.env_keys.includes(p.env_key));
  const first = withKey ?? presets[0];
  return { where: "other", ollama: firstLocal, provider: first?.provider ?? CUSTOM, model: first?.model ?? "" };
}

export default function LlmSettings() {
  const llm = useLlm();
  const ids = {
    where: useId(),
    ollama: useId(),
    provider: useId(),
    model: useId(),
    models: useId(),
    modelHint: useId(),
    key: useId(),
    detailLabel: `${useId()}-detail-label`,
    detail: useId(),
  };
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [replacing, setReplacing] = useState(false);
  const [connected, setConnected] = useState("");
  const summaryRef = useRef<HTMLElement>(null);
  const keyRef = useRef<HTMLInputElement>(null);
  const firstRadio = useRef<HTMLInputElement>(null);
  const applyButton = useRef<HTMLButtonElement>(null);
  const pending = useRef<{ model: string; key: string | null } | null>(null);
  const seen = useRef<string | null>(null);
  // What the running test is for (the light), and the last model tested by itself (so a cancel does not loop).
  const testingFor = useRef<{ model: string; keyed: boolean } | null>(null);
  const autoTried = useRef<string | null>(null);
  const test = useJobSlot({ failures: TEST_FAILURES, needsConfirm: () => false });
  const testing = test.phase === "starting" || test.phase === "active";

  const info = llm.info;
  // The panel starts from the model in use (or the remembered one that needs its key) each time it opens.
  useEffect(() => {
    if (open && info !== null) {
      setDraft(draftOf(info, llm.model ?? llm.keyAgainFor));
      setReplacing(false);
    }
    // only when the panel opens or the server's answer arrives
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, info]);

  // Opens by itself only when no model can be chosen (§2.1 step 4, or a remembered model needs its key).
  useEffect(() => {
    if (llm.needsChoice) setOpen(true);
  }, [llm.needsChoice]);

  // "Change the AI model" elsewhere on the page: open and move the focus into the panel.
  const lastRequest = useRef(llm.openRequest);
  useEffect(() => {
    if (llm.openRequest === lastRequest.current) return;
    lastRequest.current = llm.openRequest;
    setOpen(true);
    setTimeout(() => firstRadio.current?.focus(), 0);
  }, [llm.openRequest]);

  // The end of a connection test.
  const result = test.phase === "done" ? (test.status?.llm_test_result ?? null) : null;
  const applyModel = llm.use;
  const markConnection = llm.markConnection;
  useEffect(() => {
    const id = test.status?.id ?? null;
    if (result === null || id === null || seen.current === id) return;
    seen.current = id;
    const tried = pending.current;
    const forLight = testingFor.current;
    testingFor.current = null;
    if (forLight !== null) {
      markConnection(forLight.model, forLight.keyed, { state: result.ok ? "ok" : "failed", reason: result.ok ? null : NO_CONNECTION_REASONS.failed });
    }
    if (!result.ok || tried === null) return;
    applyModel(tried.model, tried.key);
    pending.current = null;
    if (keyRef.current !== null) keyRef.current.value = "";
    setOpen(false);
    setConnected(`Connected. Using ${tried.model}.`);
    summaryRef.current?.focus();
  }, [result, test.status, applyModel, markConnection]);

  // A test that ended without a result: failed (red) or cancelled (the light goes back to what is known, else none).
  useEffect(() => {
    const forLight = testingFor.current;
    if (forLight === null || testing) return;
    if (test.phase === "failed" && !test.cancelled) {
      testingFor.current = null;
      markConnection(forLight.model, forLight.keyed, { state: "failed", reason: NO_CONNECTION_REASONS.failed });
    } else if (test.phase === "refused" || test.phase === "failed" || test.phase === "idle") {
      testingFor.current = null;
      markConnection(forLight.model, forLight.keyed, null);
    }
  }, [test.phase, test.cancelled, testing, markConnection]);

  const update = (patch: Partial<Draft>) => setDraft((d) => (d === null ? d : { ...d, ...patch }));

  const chosenModel = draft === null ? "" : draft.where === "local" ? draft.ollama : draft.model.trim();
  const host = info === null ? null : ollamaHost(info.ollama_address);
  const localModels = info === null ? [] : ollamaModels(info);
  const preset = info === null || draft === null ? undefined : (info.presets ?? []).find((p) => p.provider === draft.provider);
  const custom = draft !== null && draft.provider === CUSTOM;
  const envKey = info === null || draft === null || draft.where === "local" || custom ? null : envKeyFor(info, chosenModel === "" ? `${draft.provider}/x` : chosenModel);
  const keyProvider = custom ? providerOf(chosenModel) : (draft?.provider ?? "");
  const hasSessionKey = llm.typedKeyProvider !== null && llm.typedKeyProvider === keyProvider && keyProvider !== "";
  const showKeyField = draft !== null && draft.where === "other" && envKey === null && (!hasSessionKey || replacing);
  const localBlocked = draft !== null && draft.where === "local" && (host === null || localModels.length === 0);

  // The one way a test starts: "Use this model" and the automatic test of a model chosen by itself.
  const startTest = useCallback(
    (model: string, key: string | null, apply: { key: string | null } | null) => {
      pending.current = apply === null ? null : { model, key: apply.key };
      testingFor.current = { model, keyed: key !== null };
      markConnection(model, key !== null, "testing");
      setConnected("");
      test.startNow({ kind: "llm_test", model, ...(key === null ? {} : { api_key: key }) });
    },
    [markConnection, test],
  );

  const runTest = useCallback(() => {
    if (draft === null || chosenModel === "" || localBlocked) return;
    const typedKey = showKeyField ? (keyRef.current?.value.trim() ?? "") : "";
    const sessionKey = hasSessionKey && !replacing ? llm.keyFor(chosenModel) : undefined;
    const key = typedKey !== "" ? typedKey : (sessionKey ?? null);
    startTest(chosenModel, key === null || draft.where === "local" ? null : key, { key: typedKey !== "" ? typedKey : null });
  }, [chosenModel, draft, hasSessionKey, llm, localBlocked, replacing, showKeyField, startTest]);

  // A model chosen by itself (environment key, Ollama, remembered): test it once in the background, so the light
  // turns green or red without the user doing anything. Not again for the same model and key (cached per page).
  const autoModel = llm.status === "ready" && info !== null && info.litellm && llm.keyAgainFor === null ? llm.model : null;
  const autoKeyed = autoModel !== null && llm.keyFor(autoModel) !== undefined;
  const autoKey = autoModel === null ? null : `${autoModel}|${autoKeyed ? "key" : "nokey"}`;
  const busyTesting = testing || llm.connection.state === "testing";
  useEffect(() => {
    if (autoModel === null || autoKey === null || llm.tested || busyTesting || autoTried.current === autoKey) return;
    autoTried.current = autoKey;
    startTest(autoModel, llm.keyFor(autoModel) ?? null, null);
  }, [autoModel, autoKey, llm, busyTesting, startTest]);

  if (llm.status !== "ready" || info === null) return null;
  if (!info.litellm) {
    return (
      <p className="ask-model-line">
        <ConnectionLight connection={llm.connection} />
        {LITELLM_MISSING_LINE}
      </p>
    );
  }

  const failedText =
    test.phase === "refused"
      ? test.message
      : (test.phase === "done" && result !== null && !result.ok) || (test.phase === "failed" && !test.cancelled)
        ? TEST_FAILED
        : null;
  const failedDetail =
    test.phase === "done" && result !== null && !result.ok
      ? (result.error ?? null)
      : test.phase === "failed" && !test.cancelled && typeof test.status?.error_detail === "string" && test.status.error_detail !== ""
        ? test.status.error_detail
        : null;

  return (
    <div className="ask-model">
      <ConnectionAnnouncer connection={llm.connection} />
      <details
        className="ask-model-fold"
        open={open}
        onToggle={(e) => {
          const now = e.currentTarget.open;
          if (now !== open) setOpen(now);
        }}
      >
        <summary ref={summaryRef}>
          <ConnectionLight connection={llm.connection} />
          {llm.model === null ? (
            "AI model: none chosen yet"
          ) : (
            <>
              {"AI model: "}
              <code className="ask-model-name">{llm.model}</code>
              {` · ${llm.source === null ? "" : sourceText(info, llm.source)} · `}
              <span className="ask-model-change">Change</span>
            </>
          )}
        </summary>
        {draft !== null && (
          <div className="ask-model-panel">
            {llm.keyAgainFor !== null && llm.model === null && <p className="hint">{KEY_AGAIN}</p>}
            <fieldset className="ask-model-where">
              <legend>Where the AI model runs</legend>
              <label className="check">
                <input ref={draft.where === "local" ? firstRadio : undefined} type="radio" name={ids.where} checked={draft.where === "local"} onChange={() => update({ where: "local" })} />
                Local (Ollama)
              </label>
              <label className="check">
                <input ref={draft.where === "other" ? firstRadio : undefined} type="radio" name={ids.where} checked={draft.where === "other"} onChange={() => update({ where: "other" })} />
                Other provider
              </label>
            </fieldset>
            {draft.where === "local" &&
              (host === null ? (
                <p className="hint">No Ollama server is set up. Start Ollama and set OLLAMA_HOST before starting integrate-ui.</p>
              ) : localModels.length === 0 ? (
                <p className="hint">{`Ollama at ${host} did not answer or has no models. Pull one with: ollama pull qwen3.`}</p>
              ) : (
                <>
                  <div className="field">
                    <label htmlFor={ids.ollama}>Model</label>
                    <select id={ids.ollama} value={draft.ollama} onChange={(e) => update({ ollama: e.target.value })}>
                      {localModels.map((m) => (
                        <option key={m} value={m}>
                          {isCloudOllama(m) ? `${m} (runs in Ollama's cloud)` : m}
                        </option>
                      ))}
                    </select>
                  </div>
                  <p className="hint">{`Ollama address: ${host} (set by OLLAMA_HOST on the server)`}</p>
                </>
              ))}
            {draft.where === "other" && (
              <>
                <div className="field">
                  <label htmlFor={ids.provider}>Provider</label>
                  <select
                    id={ids.provider}
                    value={draft.provider}
                    onChange={(e) => {
                      const p = (info.presets ?? []).find((x) => x.provider === e.target.value);
                      setReplacing(false);
                      update({ provider: e.target.value, model: p?.model ?? draft.model });
                    }}
                  >
                    {(info.presets ?? []).map((p) => (
                      <option key={p.provider} value={p.provider}>
                        {p.label}
                      </option>
                    ))}
                    <option value={CUSTOM}>Custom (any LiteLLM model name)</option>
                  </select>
                </div>
                <div className="field">
                  <label htmlFor={ids.model}>Model</label>
                  <input
                    id={ids.model}
                    className="ask-model-input"
                    type="text"
                    list={ids.models}
                    value={draft.model}
                    spellCheck={false}
                    autoCapitalize="off"
                    autoComplete="off"
                    aria-describedby={ids.modelHint}
                    onChange={(e) => update({ model: e.target.value })}
                  />
                  <datalist id={ids.models}>
                    {info.models.map((m) => (
                      <option key={m} value={m} />
                    ))}
                  </datalist>
                  <span id={ids.modelHint} className="hint">
                    The model name as LiteLLM writes it, e.g. openai/gpt-5.
                  </span>
                </div>
                {envKey !== null && <p className="hint">{`The server has a key for ${preset?.label ?? draft.provider} (${envKey}): it will be used.`}</p>}
                {envKey === null && hasSessionKey && !replacing && (
                  <div className="button-row">
                    <span className="hint">A key is entered for this session.</span>
                    <button type="button" className="button" onClick={() => setReplacing(true)}>
                      Replace the key
                    </button>
                    <button
                      type="button"
                      className="button"
                      onClick={() => {
                        llm.forgetKey();
                        setReplacing(true);
                      }}
                    >
                      Forget the key
                    </button>
                  </div>
                )}
                {showKeyField && (
                  <div className="field">
                    <label htmlFor={ids.key}>{custom ? "API key (optional)" : `API key for ${preset?.label ?? draft.provider}`}</label>
                    <input id={ids.key} ref={keyRef} className="ask-model-input" type="password" autoComplete="off" spellCheck={false} />
                    <span className="hint">
                      {custom ? "Leave empty if this provider needs no key. " : ""}Used for this session only. It is not saved and will not be shown again.
                    </span>
                  </div>
                )}
              </>
            )}
            {chosenModel !== "" && <p className="hint">{whereText(info, chosenModel)}</p>}
            <div className="button-row">
              <button ref={applyButton} type="button" className="button button--primary" disabled={testing || chosenModel === "" || localBlocked} onClick={runTest}>
                Use this model
              </button>
              {testing && (
                <>
                  <span role="status" aria-live="polite" className="hint">{`Testing the connection to ${chosenModel}...`}</span>
                  <button
                    type="button"
                    className="button"
                    onClick={() => {
                      test.cancel();
                      applyButton.current?.focus();
                    }}
                  >
                    Cancel
                  </button>
                </>
              )}
              {test.phase === "failed" && test.cancelled && <span className="hint">{TEST_CANCELLED}</span>}
            </div>
            {failedText !== null && (
              <p role="alert" className="app-status app-status--unavailable" aria-describedby={failedDetail === null ? undefined : ids.detail}>
                {failedText}
              </p>
            )}
            {failedText !== null && failedDetail !== null && <FailureDetail detail={failedDetail} labelId={ids.detailLabel} preId={ids.detail} />}
          </div>
        )}
      </details>
      <span role="status" aria-live="polite" className="hint ask-model-status">
        {connected}
      </span>
    </div>
  );
}
