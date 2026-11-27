// The one AI model setting of the app (docs/design/ask.md §2): mounted above the project view, so every POST file and
// every tab uses the same model and the same typed key, and switching files never asks again.
//
// Key rules (AGENT.md rule 12, design §2.4): a typed key lives only in this provider's React state for the life of the
// page. It is never written to localStorage, sessionStorage, the project, a URL or the DOM; it is handed out only by
// `keyFor` for the two requests that call a provider (`text_query`, `llm_test`). Only the model NAME is remembered.
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { api } from "../api/client";
import {
  autoChoice,
  envKeyFor,
  isOllama,
  keySource,
  providerOf,
  readRememberedModel,
  rememberModel,
  type KeySource,
  type LlmInfo,
} from "./choice";

/** The light of the AI model line: the state of the connection for the model and key in use. */
export type ConnectionState = "ok" | "testing" | "failed" | "none";
export interface Connection {
  state: ConnectionState;
  /** Plain words for "none" and "failed" (never a key); null for the others. */
  reason: string | null;
}
type Entry = { state: "ok" | "failed"; reason: string | null };

export const NO_CONNECTION_REASONS = {
  unavailable: "the server does not offer an AI model",
  litellm: "LiteLLM is not installed on the server",
  noModel: "no AI model chosen yet",
  untested: "not tested yet",
  failed: "the AI model did not answer",
  provider: "the provider did not answer",
} as const;

export interface LlmApi {
  /** `idle` until a view asks for it; `unavailable`: the server cannot say (jobs off, an old server). */
  status: "idle" | "loading" | "ready" | "unavailable";
  info: LlmInfo | null;
  /** The model in use (null: none chosen yet). */
  model: string | null;
  /** Where the key of the model in use comes from (null: no model). */
  source: KeySource | null;
  /** The setting must open and ask: nothing could be chosen by itself, or a remembered model needs its key again. */
  needsChoice: boolean;
  /** A remembered model whose key only the user can give (§2.1 step 1), to fill in; null otherwise. */
  keyAgainFor: string | null;
  /** The provider a typed key is held for in this session (the key itself is never exposed here), or null. */
  typedKeyProvider: string | null;
  /** The typed key for the provider of `model`, for the request body of `text_query` / `llm_test` only. */
  keyFor: (model: string) => string | undefined;
  /** A passed connection test: use `model` from now on (with `key`, when one was typed for it). */
  use: (model: string, key: string | null) => void;
  /** Drop the typed key from memory. A model that needed it is no longer in use. */
  forgetKey: () => void;
  /** The connection to the model in use, for the light (one answer for every view). */
  connection: Connection;
  /** A result is known for the model and key in use (tested, or a translation just worked). */
  tested: boolean;
  /** Set the light of a model and key (`keyed`: a key is used): a test runs (`"testing"`), has a result, or ended without one (null). */
  markConnection: (model: string, keyed: boolean, entry: "testing" | Entry | null) => void;
  /** A `text_query` ended: the connection worked (`ok`, also for an answer the app cannot use) or the provider failed. */
  reportTranslation: (model: string, ok: boolean) => void;
  /** Fetch what the server offers (once per page). */
  load: () => void;
  /** Bumped by `requestOpen`: the setting opens and takes the focus ("Change the AI model"). */
  openRequest: number;
  requestOpen: () => void;
}

const LlmContext = createContext<LlmApi | null>(null);

const connectionKey = (model: string, keyed: boolean): string => `${model}|${keyed ? "key" : "nokey"}`;

interface TypedKey {
  provider: string;
  key: string;
}

export function LlmProvider({ children }: { children: ReactNode }) {
  const [status, setStatus] = useState<LlmApi["status"]>("idle");
  const [info, setInfo] = useState<LlmInfo | null>(null);
  const [model, setModel] = useState<string | null>(null);
  const [keyAgainFor, setKeyAgainFor] = useState<string | null>(null);
  const [typed, setTyped] = useState<TypedKey | null>(null);
  const [openRequest, setOpenRequest] = useState(0);
  // Results per model and "a typed key is in use" (yes/no): never the key itself. Kept for the life of the page.
  const [results, setResults] = useState<Record<string, Entry>>({});
  const [testingKey, setTestingKey] = useState<string | null>(null);
  const started = useRef(false);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const load = useCallback(() => {
    if (started.current) return;
    started.current = true;
    setStatus("loading");
    api.GET("/api/llm").then(
      ({ data }) => {
        if (!alive.current) return;
        if (data === undefined) {
          setStatus("unavailable");
          return;
        }
        const choice = autoChoice(data, readRememberedModel());
        setInfo(data);
        if (choice.kind === "use") setModel(choice.model);
        if (choice.kind === "ask" && choice.keyAgain) setKeyAgainFor(choice.model);
        setStatus("ready");
      },
      () => {
        if (alive.current) setStatus("unavailable");
      },
    );
  }, []);

  const keyFor = useCallback(
    (m: string): string | undefined => (typed !== null && typed.provider === providerOf(m) && !isOllama(m) ? typed.key : undefined),
    [typed],
  );

  const use = useCallback((m: string, key: string | null) => {
    const k = key?.trim() ?? "";
    if (k !== "") setTyped({ provider: providerOf(m), key: k });
    setModel(m);
    setKeyAgainFor(null);
    rememberModel(m);
  }, []);

  const forgetKey = useCallback(() => {
    const t = typed;
    setTyped(null);
    if (t !== null && model !== null && providerOf(model) === t.provider && !isOllama(model) && (info === null || envKeyFor(info, model) === null)) {
      setModel(null);
    }
  }, [info, model, typed]);

  const markConnection = useCallback((m: string, keyed: boolean, entry: "testing" | Entry | null) => {
    const k = connectionKey(m, keyed);
    if (entry === "testing") {
      setTestingKey(k);
      return;
    }
    setTestingKey((t) => (t === k ? null : t));
    if (entry !== null) setResults((r) => ({ ...r, [k]: entry }));
  }, []);

  const reportTranslation = useCallback(
    (m: string, ok: boolean) => {
      const keyed = typed !== null && typed.provider === providerOf(m) && !isOllama(m);
      setResults((r) => ({ ...r, [connectionKey(m, keyed)]: ok ? { state: "ok", reason: null } : { state: "failed", reason: NO_CONNECTION_REASONS.provider } }));
    },
    [typed],
  );

  const requestOpen = useCallback(() => setOpenRequest((n) => n + 1), []);

  const value = useMemo<LlmApi>(() => {
    const isTyped = model !== null && typed !== null && typed.provider === providerOf(model) && !isOllama(model);
    const key = model === null ? null : connectionKey(model, isTyped);
    const entry = key === null ? undefined : results[key];
    const none = (reason: string): Connection => ({ state: "none", reason });
    const connection: Connection =
      status !== "ready" || info === null
        ? none(NO_CONNECTION_REASONS.unavailable)
        : !info.litellm
          ? none(NO_CONNECTION_REASONS.litellm)
          : testingKey !== null
            ? { state: "testing", reason: null }
            : model === null
              ? none(NO_CONNECTION_REASONS.noModel)
              : entry === undefined
                ? none(NO_CONNECTION_REASONS.untested)
                : { state: entry.state, reason: entry.reason };
    return {
      connection,
      tested: entry !== undefined,
      markConnection,
      reportTranslation,
      status,
      info,
      model,
      source: info === null || model === null ? null : keySource(info, model, isTyped),
      needsChoice: status === "ready" && info !== null && info.litellm && model === null,
      keyAgainFor,
      typedKeyProvider: typed?.provider ?? null,
      keyFor,
      use,
      forgetKey,
      load,
      openRequest,
      requestOpen,
    };
  }, [forgetKey, info, keyAgainFor, keyFor, load, markConnection, model, openRequest, reportTranslation, requestOpen, results, status, testingKey, typed, use]);

  return <LlmContext.Provider value={value}>{children}</LlmContext.Provider>;
}

/** The app's AI model setting; fetches what the server offers on first use. Needs `LlmProvider` above. */
export function useLlm(): LlmApi {
  const ctx = useContext(LlmContext);
  if (ctx === null) throw new Error("useLlm needs an LlmProvider above it");
  const { load } = ctx;
  useEffect(() => load(), [load]);
  return ctx;
}
