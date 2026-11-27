import { describe, expect, it } from "vitest";
import { presets } from "../project/ask/askFakes";
import { autoChoice, isCloudOllama, keySource, ollamaHost, sourceText, whereText, type LlmInfo } from "./choice";

const info = (over: Partial<LlmInfo> = {}): LlmInfo => ({
  litellm: true,
  env_keys: [],
  ollama: false,
  models: [],
  default_model: "anthropic/claude-opus-5-5",
  ollama_address: null,
  presets,
  ...over,
});

describe("autoChoice (design ask.md §2.1)", () => {
  it("uses the preset of the first provider whose key is in the server's environment, in the server's order", () => {
    expect(autoChoice(info({ env_keys: ["MISTRAL_API_KEY", "OPENAI_API_KEY"] }), null)).toEqual({ kind: "use", model: "openai/gpt-5" });
    expect(autoChoice(info({ env_keys: ["GEMINI_API_KEY"] }), null)).toEqual({ kind: "use", model: "gemini/gemini-2.5-pro" });
  });

  it("else the first local Ollama model, never a cloud one", () => {
    const i = info({ ollama: true, ollama_address: "http://localhost:11434", models: ["anthropic/claude-opus-5-5", "ollama/gpt-oss:120b-cloud", "ollama/kimi:cloud", "ollama/qwen3:latest"] });
    expect(autoChoice(i, null)).toEqual({ kind: "use", model: "ollama/qwen3:latest" });
    expect(autoChoice(info({ models: ["ollama/gpt-oss:120b-cloud"] }), null)).toEqual({ kind: "ask", model: null, keyAgain: false });
  });

  it("uses a remembered model when it needs no typed key, and asks for the key again otherwise", () => {
    const i = info({ env_keys: ["ANTHROPIC_API_KEY", "OPENAI_API_KEY"], models: ["ollama/qwen3:latest", "ollama/llama3:8b"] });
    expect(autoChoice(i, "openai/gpt-5-mini")).toEqual({ kind: "use", model: "openai/gpt-5-mini" });
    expect(autoChoice(i, "ollama/llama3:8b")).toEqual({ kind: "use", model: "ollama/llama3:8b" });
    // an Ollama model the server no longer lists: the next rule
    expect(autoChoice(i, "ollama/gone:latest")).toEqual({ kind: "use", model: "anthropic/claude-opus-5-5" });
    expect(autoChoice(i, "mistral/mistral-small")).toEqual({ kind: "ask", model: "mistral/mistral-small", keyAgain: true });
  });

  it("asks when nothing can be chosen, and gives up when LiteLLM is missing", () => {
    expect(autoChoice(info(), null)).toEqual({ kind: "ask", model: null, keyAgain: false });
    expect(autoChoice(info({ litellm: false, env_keys: ["ANTHROPIC_API_KEY"] }), null)).toEqual({ kind: "unavailable" });
  });
});

describe("the folded line and where the text goes (design §2.2, §2.3)", () => {
  const local = info({ env_keys: ["ANTHROPIC_API_KEY"], ollama_address: "http://127.0.0.1:11434" });
  const remote = info({ ollama_address: "http://gpu-server:11434" });

  it("says where the key comes from, never the key", () => {
    expect(sourceText(local, keySource(local, "anthropic/claude-opus-5-5", false))).toBe("key from environment");
    expect(sourceText(local, keySource(local, "ollama/qwen3:latest", false))).toBe("local Ollama");
    expect(sourceText(remote, keySource(remote, "ollama/qwen3:latest", false))).toBe("Ollama at gpu-server:11434");
    expect(sourceText(local, keySource(local, "ollama/gpt-oss:120b-cloud", false))).toBe("Ollama cloud (your text leaves this computer)");
    expect(sourceText(local, keySource(local, "openai/gpt-5", true))).toBe("key entered (this session only)");
    expect(sourceText(local, keySource(local, "openrouter/some-model", false))).toBe("no key");
  });

  it("says where the question goes", () => {
    expect(whereText(local, "ollama/qwen3:latest")).toBe("Your question stays on this computer.");
    expect(whereText(remote, "ollama/qwen3:latest")).toBe("Your question and a list of this file's models go to the Ollama server at gpu-server:11434.");
    expect(whereText(local, "ollama/kimi:cloud")).toBe("Your question and a list of this file's models are sent to Ollama's cloud.");
    expect(whereText(local, "anthropic/claude-opus-5-5")).toBe("Your question and a list of this file's models (names, classes, depth ranges) are sent to Anthropic.");
  });

  it("reads the Ollama host for display and knows cloud models", () => {
    expect(ollamaHost("http://[::1]:11434")).toBe("[::1]:11434");
    expect(ollamaHost("gpu-server:11434")).toBe("gpu-server:11434");
    expect(ollamaHost(null)).toBeNull();
    expect(isCloudOllama("ollama/gpt-oss:120b-cloud")).toBe(true);
    expect(isCloudOllama("ollama/qwen3:latest")).toBe(false);
    expect(keySource(info({ ollama_address: "http://[::1]:11434" }), "ollama/qwen3:latest", false)).toBe("ollama-local");
  });
});
