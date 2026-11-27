import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { jobsBackend as fakeBackend, llmInfo } from "../project/ask/askFakes";
import { jobStatus } from "../project/decision/fakeJobs";
import { pollConfig } from "../project/decision/useJobSlot";
import { errorResponse } from "../project/testBackend";
import { MODEL_STORAGE_KEY, type LlmInfo } from "./choice";
import { LlmProvider } from "./LlmContext";
import LlmSettings, { KEY_AGAIN, LITELLM_MISSING_LINE, TEST_CANCELLED, TEST_FAILED } from "./LlmSettings";

const jobsBackend = (opts: Parameters<typeof fakeBackend>[0] = {}) => fakeBackend({ ...opts, showLlmTests: true });
const noKeys: LlmInfo = { ...llmInfo, env_keys: [], models: ["anthropic/claude-opus-5-5"], ollama: false, ollama_address: null };
const SECRET = "sk-ant-secret-123";

const renderSettings = () =>
  render(
    <LlmProvider>
      <LlmSettings />
    </LlmProvider>,
  );
const light = () => document.querySelector(".llm-light") as HTMLElement;
const lightText = () => light().getAttribute("aria-label");
const fold = () => document.querySelector("details.ask-model-fold") as HTMLDetailsElement;
const summaryText = () => (fold().querySelector("summary") as HTMLElement).textContent;
function openFold() {
  act(() => {
    fold().open = true;
    fold().dispatchEvent(new Event("toggle"));
  });
}

describe("LlmSettings (the AI model line, design ask.md §2)", () => {
  let errorSpy: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    pollConfig.ms = 10;
    localStorage.clear();
    sessionStorage.clear();
    errorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
  });
  afterEach(() => {
    pollConfig.ms = 500;
    expect(errorSpy).not.toHaveBeenCalled();
    errorSpy.mockRestore();
  });

  describe("automatic choice and the folded line", () => {
    it("uses the provider key of the server's environment and stays folded", async () => {
      const { calls } = jobsBackend();
      renderSettings();
      await waitFor(() => expect(summaryText()).toBe("AI model: anthropic/claude-opus-5-5 · key from environment · Change"));
      expect(fold().open).toBe(false);
      expect(fold().querySelector("code")?.textContent).toBe("anthropic/claude-opus-5-5");
      // only the one background test of the connection (the light), no job else
      await waitFor(() => expect(calls.filter((c) => c.method === "POST" && c.path === "/api/jobs")).toHaveLength(1));
    });

    it("uses the first local Ollama model, skipping cloud ones", async () => {
      jobsBackend({ llm: { ...noKeys, ollama: true, ollama_address: "http://localhost:11434", models: ["ollama/gpt-oss:120b-cloud", "ollama/qwen3:latest"] } });
      renderSettings();
      await waitFor(() => expect(summaryText()).toBe("AI model: ollama/qwen3:latest · local Ollama · Change"));
    });

    it("names an Ollama server on another computer", async () => {
      jobsBackend({ llm: { ...noKeys, ollama: true, ollama_address: "http://gpu-server:11434", models: ["ollama/qwen3:latest"] } });
      renderSettings();
      await waitFor(() => expect(summaryText()).toBe("AI model: ollama/qwen3:latest · Ollama at gpu-server:11434 · Change"));
    });

    it("uses a model chosen before when it needs no typed key", async () => {
      localStorage.setItem(MODEL_STORAGE_KEY, "ollama/llama3:8b");
      jobsBackend({ llm: { ...llmInfo, models: ["ollama/qwen3:latest", "ollama/llama3:8b"] } });
      renderSettings();
      await waitFor(() => expect(summaryText()).toBe("AI model: ollama/llama3:8b · local Ollama · Change"));
    });

    it("opens with a remembered model filled in when only the user can give its key", async () => {
      localStorage.setItem(MODEL_STORAGE_KEY, "openai/gpt-5");
      jobsBackend();
      renderSettings();
      await waitFor(() => expect(fold().open).toBe(true));
      expect(summaryText()).toBe("AI model: none chosen yet");
      expect(await screen.findByText(KEY_AGAIN)).toBeTruthy();
      expect((screen.getByRole("combobox", { name: "Model" }) as HTMLInputElement).value).toBe("openai/gpt-5");
      expect((screen.getByRole("combobox", { name: "Provider" }) as HTMLSelectElement).value).toBe("openai");
      expect((screen.getByLabelText("API key for OpenAI") as HTMLInputElement).value).toBe("");
    });

    it("opens and asks when nothing can be chosen", async () => {
      jobsBackend({ llm: noKeys });
      renderSettings();
      await waitFor(() => expect(fold().open).toBe(true));
      expect(summaryText()).toBe("AI model: none chosen yet");
      expect(await screen.findByRole("group", { name: "Where the AI model runs" })).toBeTruthy();
      expect((screen.getByRole("radio", { name: "Other provider" }) as HTMLInputElement).checked).toBe(true);
      expect((screen.getByRole("combobox", { name: "Model" }) as HTMLInputElement).value).toBe("anthropic/claude-opus-5-5");
      expect(screen.getByText("Your question and a list of this file's models (names, classes, depth ranges) are sent to Anthropic.")).toBeTruthy();
    });

    it("says when LiteLLM is missing, and shows nothing when the server cannot say", async () => {
      jobsBackend({ llm: { ...llmInfo, litellm: false } });
      const { unmount } = renderSettings();
      expect(await screen.findByText(LITELLM_MISSING_LINE)).toBeTruthy();
      unmount();
      jobsBackend({ routes: { "GET /api/llm": () => errorResponse(404) } });
      const { container } = renderSettings();
      await waitFor(() => expect(container.textContent).toBe(""));
    });
  });

  describe("the open setting", () => {
    it("hides the key field when the server has a key for the provider", async () => {
      jobsBackend();
      renderSettings();
      await waitFor(() => expect(summaryText()).toContain("key from environment"));
      openFold();
      expect(await screen.findByText("The server has a key for Claude (ANTHROPIC_API_KEY): it will be used.")).toBeTruthy();
      expect(screen.queryByLabelText(/API key/)).toBeNull();
      fireEvent.change(screen.getByRole("combobox", { name: "Provider" }), { target: { value: "mistral" } });
      expect((screen.getByRole("combobox", { name: "Model" }) as HTMLInputElement).value).toBe("mistral/mistral-large-latest");
      expect((screen.getByLabelText("API key for Mistral") as HTMLInputElement).type).toBe("password");
      fireEvent.change(screen.getByRole("combobox", { name: "Provider" }), { target: { value: "custom" } });
      expect(screen.getByLabelText("API key (optional)")).toBeTruthy();
      expect(screen.getByText(/Leave empty if this provider needs no key/)).toBeTruthy();
    });

    it("lists the local Ollama models with the address the server set, read-only", async () => {
      jobsBackend({ llm: { ...llmInfo, ollama_address: "http://gpu-server:11434", models: ["ollama/qwen3:latest", "ollama/gpt-oss:120b-cloud"] } });
      renderSettings();
      await waitFor(() => expect(summaryText()).toContain("key from environment"));
      openFold();
      fireEvent.click(await screen.findByRole("radio", { name: "Local (Ollama)" }));
      const select = screen.getByRole("combobox", { name: "Model" }) as HTMLSelectElement;
      expect(Array.from(select.options).map((o) => o.textContent)).toEqual(["ollama/qwen3:latest", "ollama/gpt-oss:120b-cloud (runs in Ollama's cloud)"]);
      expect(screen.getByText("Ollama address: gpu-server:11434 (set by OLLAMA_HOST on the server)")).toBeTruthy();
      expect(screen.queryByRole("textbox", { name: /Ollama address/ })).toBeNull();
      expect(screen.getByText("Your question and a list of this file's models go to the Ollama server at gpu-server:11434.")).toBeTruthy();
    });

    it("explains a missing Ollama server and disables Use this model", async () => {
      jobsBackend({ llm: noKeys });
      renderSettings();
      fireEvent.click(await screen.findByRole("radio", { name: "Local (Ollama)" }));
      expect(screen.getByText("No Ollama server is set up. Start Ollama and set OLLAMA_HOST before starting integrate-ui.")).toBeTruthy();
      expect((screen.getByRole("button", { name: "Use this model" }) as HTMLButtonElement).disabled).toBe(true);
    });

    it("tests the model with a typed key, folds on success, and never keeps the key anywhere but memory", async () => {
      const { calls, bodies } = jobsBackend({ llm: noKeys });
      renderSettings();
      const key = (await screen.findByLabelText("API key for Claude")) as HTMLInputElement;
      expect(key.type).toBe("password");
      expect(key.getAttribute("autocomplete")).toBe("off");
      fireEvent.change(key, { target: { value: SECRET } });
      expect(key.getAttribute("value")).toBeNull(); // never in a DOM attribute
      fireEvent.click(screen.getByRole("button", { name: "Use this model" }));
      await waitFor(() => expect(fold().open).toBe(false));
      expect(bodies("/api/jobs")).toEqual([{ kind: "llm_test", model: "anthropic/claude-opus-5-5", api_key: SECRET }]);
      expect(summaryText()).toBe("AI model: anthropic/claude-opus-5-5 · key entered (this session only) · Change");
      expect(screen.getByText("Connected. Using anthropic/claude-opus-5-5.")).toBeTruthy();
      expect(document.activeElement).toBe(fold().querySelector("summary"));
      // where the key is NOT: storage, the DOM, any URL
      expect(localStorage.getItem(MODEL_STORAGE_KEY)).toBe("anthropic/claude-opus-5-5");
      expect(JSON.stringify({ ...localStorage })).not.toContain(SECRET);
      expect(JSON.stringify({ ...sessionStorage })).not.toContain(SECRET);
      expect(document.documentElement.outerHTML).not.toContain(SECRET);
      expect(key.value).toBe("");
      expect(calls.some((c) => c.url.includes(SECRET))).toBe(false);
      expect(window.location.href).not.toContain(SECRET);
    });

    it("does not show a key typed earlier, and can forget it", async () => {
      jobsBackend({ llm: noKeys });
      renderSettings();
      fireEvent.change(await screen.findByLabelText("API key for Claude"), { target: { value: SECRET } });
      fireEvent.click(screen.getByRole("button", { name: "Use this model" }));
      await waitFor(() => expect(fold().open).toBe(false));
      openFold();
      expect(await screen.findByText("A key is entered for this session.")).toBeTruthy();
      expect(screen.queryByLabelText("API key for Claude")).toBeNull();
      fireEvent.click(screen.getByRole("button", { name: "Replace the key" }));
      expect((screen.getByLabelText("API key for Claude") as HTMLInputElement).value).toBe("");
      fireEvent.change(screen.getByRole("combobox", { name: "Provider" }), { target: { value: "anthropic" } });
      fireEvent.click(screen.getByRole("button", { name: "Forget the key" }));
      await waitFor(() => expect(summaryText()).toBe("AI model: none chosen yet"));
      expect(fold().open).toBe(true);
    });

    it("stays open with the library message when the test fails; the model in use does not change", async () => {
      const message = "AuthenticationError: invalid x-api-key <key>";
      jobsBackend({ llmTest: { ok: false, error: message } });
      renderSettings();
      await waitFor(() => expect(summaryText()).toContain("key from environment"));
      openFold();
      fireEvent.change(await screen.findByRole("combobox", { name: "Provider" }), { target: { value: "openai" } });
      fireEvent.change(screen.getByLabelText("API key for OpenAI"), { target: { value: "sk-typo" } });
      fireEvent.click(screen.getByRole("button", { name: "Use this model" }));
      expect((await screen.findByRole("alert")).textContent).toBe(TEST_FAILED);
      expect(screen.getByText("Library message")).toBeTruthy();
      expect(screen.getByText(message)).toBeTruthy();
      expect(fold().open).toBe(true);
      expect(summaryText()).toBe("AI model: anthropic/claude-opus-5-5 · key from environment · Change");
      // the typed key stays in the masked field so a typo can be fixed
      expect((screen.getByLabelText("API key for OpenAI") as HTMLInputElement).value).toBe("sk-typo");
      expect(localStorage.getItem(MODEL_STORAGE_KEY)).toBeNull();
    });

    it("shows the test while it runs and can cancel it", async () => {
      const running = jobStatus({ id: "l1", kind: "llm_test", state: "running", progress: { done: 0, total: 1, fraction: 0, indeterminate: true } });
      const { calls } = jobsBackend({ scripts: { l1: [running] } });
      renderSettings();
      await waitFor(() => expect(summaryText()).toContain("key from environment"));
      openFold();
      fireEvent.click(await screen.findByRole("button", { name: "Use this model" }));
      expect(await screen.findByText("Testing the connection to anthropic/claude-opus-5-5...")).toBeTruthy();
      fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
      expect(await screen.findByText(TEST_CANCELLED)).toBeTruthy();
      await waitFor(() => expect(calls.some((c) => c.method === "DELETE" && c.path === "/api/jobs/l1")).toBe(true));
      expect(summaryText()).toBe("AI model: anthropic/claude-opus-5-5 · key from environment · Change");
    });

    it("closing without Use this model changes nothing", async () => {
      jobsBackend();
      renderSettings();
      await waitFor(() => expect(summaryText()).toContain("key from environment"));
      openFold();
      fireEvent.change(await screen.findByRole("combobox", { name: "Model" }), { target: { value: "anthropic/other" } });
      act(() => {
        fold().open = false;
        fold().dispatchEvent(new Event("toggle"));
      });
      expect(summaryText()).toBe("AI model: anthropic/claude-opus-5-5 · key from environment · Change");
      expect(within(fold()).queryByText("Connected.")).toBeNull();
    });
  });
  describe("the connection light (the status of the connection to the AI model)", () => {
    it("tests a model chosen by itself once, yellow then green, without a key in the request", async () => {
      const running = jobStatus({ id: "l1", kind: "llm_test", state: "running", progress: { done: 0, total: 1, fraction: 0, indeterminate: true } });
      const finished = jobStatus({
        id: "l1",
        kind: "llm_test",
        state: "done",
        progress: { done: 1, total: 1, fraction: 1, indeterminate: false },
        llm_test_result: { ok: true, model: "anthropic/claude-opus-5-5", error: null },
      });
      const backend = jobsBackend({ scripts: { l1: [running, running, finished] } });
      renderSettings();
      await waitFor(() => expect(lightText()).toBe("Testing the connection…"));
      expect(light().dataset.state).toBe("testing");
      expect(light().getAttribute("title")).toBe("Testing the connection…");
      await waitFor(() => expect(lightText()).toBe("Connection OK"));
      expect(light().dataset.state).toBe("ok");
      expect(light().getAttribute("title")).toBe("Connection OK");
      expect(backend.bodies("/api/jobs")).toEqual([{ kind: "llm_test", model: "anthropic/claude-opus-5-5" }]);
    });

    it("is red with the reason in the tooltip when the test fails, and never shows a key", async () => {
      jobsBackend({ llmTest: { ok: false, error: "AuthenticationError: invalid x-api-key sk-live" } });
      renderSettings();
      await waitFor(() => expect(light().dataset.state).toBe("failed"));
      expect(lightText()).toBe("No connection: the AI model did not answer");
      expect(light().getAttribute("title")).toBe("No connection: the AI model did not answer");
      expect(document.body.innerHTML).not.toContain("sk-live");
    });

    it("is red with a reason when no model is chosen, or LiteLLM is missing", async () => {
      jobsBackend({ llm: noKeys, routes: {} });
      const { unmount } = renderSettings();
      await waitFor(() => expect(lightText()).toBe("No connection: no AI model chosen yet"));
      expect(light().dataset.state).toBe("none");
      unmount();
      jobsBackend({ llm: { ...llmInfo, litellm: false } });
      renderSettings();
      await waitFor(() => expect(lightText()).toBe("No connection: LiteLLM is not installed on the server"));
    });

    it("tests again when a model is used with a typed key, and goes yellow then green", async () => {
      const backend = jobsBackend({ llm: noKeys });
      renderSettings();
      fireEvent.change(await screen.findByLabelText("API key for Claude"), { target: { value: SECRET } });
      fireEvent.click(screen.getByRole("button", { name: "Use this model" }));
      await waitFor(() => expect(summaryText()).toContain("key entered"));
      await waitFor(() => expect(lightText()).toBe("Connection OK"));
      // the model in use is tested with its key: not a second time by itself
      await new Promise((r) => setTimeout(r, 80));
      expect(backend.kinds()).toEqual(["llm_test"]);
    });
  });
});
