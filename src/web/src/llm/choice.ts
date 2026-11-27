// The AI model setting's rules (docs/design/ask.md §2), as pure functions: which model is chosen on load, where its
// key comes from, and the sentences that say so. Only names travel here: the server never sends a key value, and a
// key the user types is held by `LlmContext` alone.
import type { components } from "../api/generated/schema";

export type LlmInfo = components["schemas"]["LlmInfo"];
export type LlmPreset = components["schemas"]["LlmPreset"];

/** The one thing about the AI model that is remembered (localStorage): the name of the model in use. */
export const MODEL_STORAGE_KEY = "integrate-ui.llm.model";

/** The provider part of a LiteLLM model string (`anthropic`, `ollama`, ...; "" when there is none). */
export function providerOf(model: string): string {
  const i = model.indexOf("/");
  return i < 0 ? "" : model.slice(0, i);
}

export const isOllama = (model: string): boolean => /^ollama(_chat)?\//.test(model);

/** An Ollama model that runs in Ollama's cloud (`...:cloud`, `...-cloud`): never chosen by itself. */
export const isCloudOllama = (model: string): boolean => isOllama(model) && /[:-]cloud$/.test(model);

export function presetOf(info: LlmInfo, model: string): LlmPreset | undefined {
  const provider = providerOf(model);
  return (info.presets ?? []).find((p) => p.provider === provider);
}

/** The NAME of the server's environment key for the provider of `model`, or null when it has none. */
export function envKeyFor(info: LlmInfo, model: string): string | null {
  const preset = presetOf(info, model);
  return preset !== undefined && info.env_keys.includes(preset.env_key) ? preset.env_key : null;
}

export const ollamaModels = (info: LlmInfo): string[] => info.models.filter(isOllama);

/** `host:port` of the server's Ollama address for display (null when the server has none). */
export function ollamaHost(address: string | null | undefined): string | null {
  if (address === null || address === undefined || address.trim() === "") return null;
  const text = address.trim();
  try {
    const url = new URL(text.includes("://") ? text : `http://${text}`);
    return url.host === "" ? text : url.host;
  } catch {
    return text;
  }
}

/** The host part of `host:port` is this computer. */
export function isLocalHost(host: string | null): boolean {
  if (host === null) return true;
  const name = host.startsWith("[") ? host.slice(0, host.indexOf("]") + 1) : host.split(":")[0] ?? host;
  return ["localhost", "127.0.0.1", "[::1]", "::1"].includes(name.toLowerCase());
}

export type AutoChoice =
  /** Use this model at once (the setting stays folded). */
  | { kind: "use"; model: string }
  /** Open the setting; `model` is filled in when a remembered model needs the key again. */
  | { kind: "ask"; model: string | null; keyAgain: boolean }
  /** LiteLLM is not installed on the server: no model can be used. */
  | { kind: "unavailable" };

/**
 * The choice on page load (design §2.1): a model chosen before, when it can be used without asking; else the preset
 * of the first provider whose key is in the server's environment (the server gives them in order: Claude, OpenAI,
 * Gemini, Mistral); else the first local Ollama model (never a cloud one); else open and ask. No test runs here.
 */
export function autoChoice(info: LlmInfo, remembered: string | null): AutoChoice {
  if (!info.litellm) return { kind: "unavailable" };
  const before = remembered?.trim() ?? "";
  if (before !== "") {
    if (isOllama(before)) {
      if (ollamaModels(info).includes(before)) return { kind: "use", model: before };
    } else if (envKeyFor(info, before) !== null) {
      return { kind: "use", model: before };
    } else {
      return { kind: "ask", model: before, keyAgain: true };
    }
  }
  for (const preset of info.presets ?? []) {
    if (info.env_keys.includes(preset.env_key)) return { kind: "use", model: preset.model };
  }
  const local = ollamaModels(info).find((m) => !isCloudOllama(m));
  if (local !== undefined) return { kind: "use", model: local };
  return { kind: "ask", model: null, keyAgain: false };
}

export type KeySource = "env" | "typed" | "none" | "ollama-local" | "ollama-remote" | "ollama-cloud";

export function keySource(info: LlmInfo, model: string, typed: boolean): KeySource {
  if (isOllama(model)) {
    if (isCloudOllama(model)) return "ollama-cloud";
    return isLocalHost(ollamaHost(info.ollama_address)) ? "ollama-local" : "ollama-remote";
  }
  if (typed) return "typed";
  return envKeyFor(info, model) !== null ? "env" : "none";
}

/** The middle part of the folded line (design §2.2): where the key comes from, never the key. */
export function sourceText(info: LlmInfo, source: KeySource): string {
  switch (source) {
    case "env":
      return "key from environment";
    case "typed":
      return "key entered (this session only)";
    case "none":
      return "no key";
    case "ollama-local":
      return "local Ollama";
    case "ollama-remote":
      return `Ollama at ${ollamaHost(info.ollama_address) ?? ""}`;
    case "ollama-cloud":
      return "Ollama cloud (your text leaves this computer)";
  }
}

const COMPANY: Record<string, string> = { anthropic: "Anthropic", openai: "OpenAI", gemini: "Google", mistral: "Mistral" };

/** Who receives the question: the company of a known provider, else the provider part of the name. */
export function companyOf(model: string): string {
  const provider = providerOf(model);
  return COMPANY[provider] ?? (provider === "" ? "the provider" : provider);
}

/** The "where the text goes" sentence (design §2.3) for a model. */
export function whereText(info: LlmInfo, model: string): string {
  if (isOllama(model)) {
    if (isCloudOllama(model)) return "Your question and a list of this file's models are sent to Ollama's cloud.";
    const host = ollamaHost(info.ollama_address);
    return isLocalHost(host)
      ? "Your question stays on this computer."
      : `Your question and a list of this file's models go to the Ollama server at ${host ?? ""}.`;
  }
  return `Your question and a list of this file's models (names, classes, depth ranges) are sent to ${companyOf(model)}.`;
}

/** The remembered model name (null when there is none or storage is not available). */
export function readRememberedModel(): string | null {
  try {
    const v = globalThis.localStorage.getItem(MODEL_STORAGE_KEY);
    return typeof v === "string" && v.length <= 300 ? v : null;
  } catch {
    return null;
  }
}

export function rememberModel(model: string | null): void {
  try {
    if (model === null) globalThis.localStorage.removeItem(MODEL_STORAGE_KEY);
    else globalThis.localStorage.setItem(MODEL_STORAGE_KEY, model);
  } catch {
    // no storage: the choice is not remembered
  }
}
