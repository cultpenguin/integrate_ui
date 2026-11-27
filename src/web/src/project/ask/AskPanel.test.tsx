import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clear, type ExploreSummary } from "../../viz";
import { LlmProvider } from "../../llm/LlmContext";
import type { LlmInfo } from "../../llm/choice";
import { useNotInverted } from "../notInverted";
import { errorResponse, json } from "../testBackend";
import { estimate, jobStatus } from "../decision/fakeJobs";
import { pollConfig } from "../decision/useJobSlot";
import { jobsBackend, llmInfo, percentileJson, percentileText, probabilityJson, probabilityQuery, summary, textResult } from "./askFakes";
import { mapProps } from "./askViz";
import AskPanel, { CHOOSE_MODEL_FIRST, LITELLM_MISSING, NOT_ON_SERVER, PRIOR_MISSING, WRITE_FIRST } from "./AskPanel";
import { FOLD_KEYS } from "./folds";
import { NO_INTERPRETATION } from "./QueryDetails";
import { CANCELLED_EVALUATING, CANCELLED_TRANSLATING, NOT_RUN, useAsk } from "./useAsk";

vi.mock("../../viz", async (importOriginal) => (await import("./askViz")).vizStandIns(await importOriginal<typeof import("../../viz")>()));

function AskHost({ path, fileSummary }: { path: string; fileSummary: ExploreSummary }) {
  const ask = useAsk(path);
  const ni = useNotInverted(fileSummary, path);
  return <AskPanel path={path} summary={fileSummary} ask={ask} notInverted={ni} outline={null} marker={null} />;
}
const tree = (path = "post.h5", fileSummary: ExploreSummary = summary) => (
  <LlmProvider>
    <AskHost key={path} path={path} fileSummary={fileSummary} />
  </LlmProvider>
);
const renderAsk = (path?: string, fileSummary?: ExploreSummary) => render(tree(path, fileSummary));

const box = () => screen.getByRole("textbox", { name: "Your question" }) as HTMLTextAreaElement;
const askButton = () => screen.getByRole("button", { name: "Ask" }) as HTMLButtonElement;
const jsonField = () => screen.getByRole("textbox", { name: "Query JSON (sent to integrate.query)" }) as HTMLTextAreaElement;
const lightState = () => (document.querySelector(".llm-light") as HTMLElement).dataset.state;
const lightLabel = () => (document.querySelector(".llm-light") as HTMLElement).getAttribute("aria-label");
const modelReady = () => screen.findByText(/AI model: /);
async function askQuestion(text = "more than 10 m clay in the top 30 m") {
  await modelReady();
  fireEvent.change(box(), { target: { value: text } });
  act(() => askButton().focus());
  fireEvent.click(askButton());
}
function toggle(details: HTMLDetailsElement, open: boolean) {
  act(() => {
    details.open = open;
    details.dispatchEvent(new Event("toggle"));
  });
}
const rightPane = () => screen.getByRole("region", { name: "How the AI understood it" });
const foldOf = (summaryText: RegExp | string) => screen.getByText(summaryText, { selector: "summary" }).closest("details") as HTMLDetailsElement;
const failedText = (failure: object, detail = "the library's message") => ({
  scripts: { t1: [jobStatus({ id: "t1", kind: "text_query", state: "failed", error_code: "library_error", error_detail: detail, text_query_failure: failure as never })] },
});

describe("AskPanel (design ask.md)", () => {
  let errorSpy: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    clear();
    pollConfig.ms = 10;
    localStorage.clear();
    sessionStorage.clear();
    errorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
  });
  afterEach(() => {
    clear();
    pollConfig.ms = 500;
    expect(errorSpy).not.toHaveBeenCalled();
    errorSpy.mockRestore();
  });

  describe("one click: translate, then answer", () => {
    it("asks with the model in use, then answers by itself, and moves the focus to the answer", async () => {
      const backend = jobsBackend();
      renderAsk();
      await askQuestion();
      const heading = await screen.findByRole("heading", { name: "Answer" });
      expect(backend.kinds()).toEqual(["text_query", "query"]);
      expect(backend.bodies("/api/jobs")[0]).toEqual({ kind: "text_query", path: "post.h5", text: "more than 10 m clay in the top 30 m", model: "anthropic/claude-opus-5-5" });
      expect(backend.bodies("/api/jobs")[1]).toEqual({ kind: "query", path: "post.h5", query: probabilityQuery });
      expect(screen.getByText("Mean probability 0.42 · 5 soundings")).toBeTruthy();
      expect(screen.getByText("2 soundings above 0.5, highest 0.90.")).toBeTruthy();
      expect(await screen.findByText(/map 5 P\(test\)/)).toBeTruthy();
      await waitFor(() => expect(document.activeElement).toBe(heading));
      // the JSON is the server's text, exactly
      expect(jsonField().value).toBe(probabilityJson);
    });

    it("Enter asks, Shift+Enter and an input method's Enter do not", async () => {
      const backend = jobsBackend();
      renderAsk();
      await modelReady();
      act(() => box().focus());
      fireEvent.change(box(), { target: { value: "clay" } });
      fireEvent.keyDown(box(), { key: "Enter", shiftKey: true });
      fireEvent.keyDown(box(), { key: "Enter", isComposing: true });
      expect(backend.kinds()).toEqual([]);
      fireEvent.keyDown(box(), { key: "Enter" });
      await screen.findByRole("heading", { name: "Answer" });
      expect(backend.kinds()).toEqual(["text_query", "query"]);
      // the user typed: the focus stays where it is
      expect(document.activeElement).not.toBe(screen.getByRole("heading", { name: "Answer" }));
      expect(screen.getByText(/Enter asks, Shift\+Enter starts a new line\. Your question and a list of this file's models \(names, classes, depth ranges\) are sent to Anthropic\./)).toBeTruthy();
    });

    it("keeps the old answer, headed as such, while a new question runs", async () => {
      const running = jobStatus({ id: "t2", kind: "text_query", state: "running", progress: { done: 0, total: 1, fraction: 0, indeterminate: true } });
      jobsBackend({ scripts: { t2: [running] } });
      renderAsk();
      await askQuestion();
      await screen.findByRole("heading", { name: "Answer" });
      await askQuestion("sand");
      expect(await screen.findByRole("heading", { name: "Answer (to the previous question)" })).toBeTruthy();
      expect(screen.getByText("Understanding your question (anthropic/claude-opus-5-5)...")).toBeTruthy();
      expect(askButton().disabled).toBe(true);
      expect(box().disabled).toBe(false);
    });

    it("answers a percentile question with a P5 | P50 | P95 switch that swaps the map without a new job", async () => {
      const backend = jobsBackend({ textResult: percentileText });
      renderAsk();
      await askQuestion("median sand thickness in the top 30 m");
      expect(await screen.findByText("P50 thickness: median 12.3 m · 5 soundings")).toBeTruthy();
      expect(backend.bodies("/api/jobs")[1]).toEqual({ kind: "percentile", path: "post.h5", metric: percentileText.metric, percentiles: [5, 50, 95] });
      expect(screen.getByText(/At each sounding, P50 is the middle of the posterior; P5 and P95 bracket 90 % of it\./)).toBeTruthy();
      const group = screen.getByRole("group", { name: "Shown on the map" });
      expect(within(group).getAllByRole("radio").map((r) => r.parentElement?.textContent)).toEqual(["P5 (low)", "P50 (middle)", "P95 (high)"]);
      expect((within(group).getByRole("radio", { name: "P50 (middle)" }) as HTMLInputElement).checked).toBe(true);
      await screen.findByText(/map 5 P50 thickness \(m\)/);
      expect(mapProps.current?.clim).toEqual([0, 23.5]);
      expect(mapProps.current?.percentiles).toEqual([5, 50, 95]);
      const mapCalls = () => backend.calls.filter((c) => c.path.endsWith("/map")).map((c) => c.query.get("percentile"));
      expect(mapCalls()).toEqual(["50"]);

      fireEvent.click(within(group).getByRole("radio", { name: "P95 (high)" }));
      expect(await screen.findByText("P95 thickness: median 18.8 m · 5 soundings")).toBeTruthy();
      await screen.findByText(/map 5 P95 thickness \(m\)/);
      fireEvent.click(within(group).getByRole("radio", { name: "P50 (middle)" }));
      await screen.findByText(/map 5 P50 thickness \(m\)/);
      expect(mapCalls()).toEqual(["50", "95"]); // P50 again from the cache
      expect(backend.kinds()).toEqual(["text_query", "percentile"]);
      expect(jsonField().value).toBe(percentileJson);
    });
  });

  describe("example questions and what can be asked", () => {
    it("builds up to three examples from the file; a click fills the box and does not ask", async () => {
      const backend = jobsBackend();
      renderAsk();
      await modelReady();
      const examples = [
        "What is the probability of more than 10 m clay in the top 30 m?",
        "What is the median thickness of sand in the top 30 m?",
        "What is the probability that resistivity is above 200 ohm-m over more than 10 m in the top 30 m?",
      ];
      for (const q of examples) expect(screen.getByRole("button", { name: q })).toBeTruthy();
      expect(box().placeholder).toBe(examples[0]);
      fireEvent.click(screen.getByRole("button", { name: examples[1] as string }));
      expect(box().value).toBe(examples[1]);
      expect(document.activeElement).toBe(box());
      expect(backend.calls.some((c) => c.method === "POST")).toBe(false);
    });

    it("lists the prior's models and classes", async () => {
      jobsBackend();
      renderAsk();
      const fold = foldOf("What can I ask about?");
      expect(fold.open).toBe(false);
      toggle(fold, true);
      const table = within(fold).getByRole("table", { name: "Models in the prior of this file" });
      const rows = within(table).getAllByRole("row").slice(1).map((r) => Array.from(r.children).map((c) => c.textContent));
      expect(rows).toEqual([
        ["M2 Lithology", "classes", "0 to 95 m, 20 layers", "1 Clay · 2 Sand · 3 Till"],
        ["M1 resistivity", "values", "0 to 95 m, 20 layers", "—"],
      ]);
      await modelReady();
    });
  });

  describe("two panes: the question and the AI's reading", () => {
    const autoBox = () => screen.getByRole("checkbox", { name: "Run the query automatically" }) as HTMLInputElement;
    const longEstimate = { "POST /api/jobs/estimate": (c: { body: string }) => json(estimate(JSON.parse(c.body).kind === "query" ? 120 : 1)) };

    it("shows a quiet placeholder before any question, not announced", async () => {
      jobsBackend();
      renderAsk();
      await modelReady();
      expect(within(rightPane()).getByText("The AI's reading of your question appears here.")).toBeTruthy();
      expect(rightPane().querySelector("[aria-live]")).toBeNull();
      expect(autoBox().checked).toBe(true);
    });

    it("auto-run on: answers without the confirm box even for a long run, with the estimate in the progress line", async () => {
      const running = jobStatus({ id: "q1", kind: "query", state: "running", progress: { done: 2, total: 5, fraction: 0.4, indeterminate: false } });
      const backend = jobsBackend({ routes: longEstimate, scripts: { q1: [running] } });
      renderAsk();
      await askQuestion();
      expect(await screen.findByText(/^Computing the answer: 2 of 5 soundings · estimated under a second to 2 min$/)).toBeTruthy();
      expect(screen.queryByRole("group", { name: "Cost estimate" })).toBeNull();
      expect(backend.kinds()).toEqual(["text_query", "query"]);
      expect(within(rightPane()).getByText(textResult.interpretation)).toBeTruthy();
      expect(rightPane().querySelector("[aria-live='polite']")).toBeTruthy();
      expect(screen.getByRole("button", { name: "Cancel" })).toBeTruthy();
    });

    it("auto-run off: shows the interpretation and waits for Run this query", async () => {
      const backend = jobsBackend({ routes: longEstimate });
      renderAsk();
      await modelReady();
      fireEvent.click(autoBox());
      await askQuestion();
      expect(await within(rightPane()).findByText(textResult.interpretation)).toBeTruthy();
      await new Promise((r) => setTimeout(r, 60));
      expect(backend.kinds()).toEqual(["text_query"]);
      fireEvent.click(within(rightPane()).getByRole("button", { name: "Run this query" }));
      await screen.findByRole("heading", { name: "Answer" });
      expect(backend.kinds()).toEqual(["text_query", "query"]);
      expect(screen.queryByRole("group", { name: "Cost estimate" })).toBeNull();
      expect(within(rightPane()).queryByRole("button", { name: "Run this query" })).toBeNull();
    });

    it("remembers the checkbox", async () => {
      jobsBackend();
      const first = renderAsk();
      await modelReady();
      fireEvent.click(autoBox());
      expect(localStorage.getItem("integrate-ui.ask.autorun")).toBe("false");
      first.unmount();
      jobsBackend();
      renderAsk();
      await modelReady();
      expect(autoBox().checked).toBe(false);
    });

    it("shows Translating... in the right pane while the AI model works, and failures there", async () => {
      const running = jobStatus({ id: "t1", kind: "text_query", state: "running", progress: { done: 0, total: 1, fraction: 0, indeterminate: true } });
      jobsBackend({ scripts: { t1: [running] } });
      const first = renderAsk();
      await askQuestion();
      expect(await within(rightPane()).findByText("Translating…")).toBeTruthy();
      first.unmount();
      jobsBackend(failedText({ kind: "unsupported", reason: "no gold" }));
      renderAsk();
      await askQuestion("where is the gold?");
      const alert = await screen.findByRole("alert");
      expect(rightPane().contains(alert)).toBe(true);
    });
  });

  describe("Run this JSON (no AI model)", () => {
    it("runs edited JSON without an AI call and notes that the interpretation describes the original question", async () => {
      const backend = jobsBackend();
      renderAsk();
      await askQuestion();
      await screen.findByRole("heading", { name: "Answer" });
      const interpretation = rightPane();
      expect(within(interpretation).getByText(textResult.interpretation)).toBeTruthy();
      expect(within(interpretation).getByText("Translated by anthropic/claude-opus-5-5.")).toBeTruthy();

      const edited = probabilityJson.replace('"thickness_threshold": 10', '"thickness_threshold": 20');
      fireEvent.change(jsonField(), { target: { value: edited } });
      expect(screen.getByText(/^Describes the original question, not your edits:/)).toBeTruthy();
      fireEvent.click(screen.getByRole("button", { name: "Run this JSON" }));
      await screen.findByRole("heading", { name: "Answer (from your edited JSON)" });
      expect(backend.kinds()).toEqual(["text_query", "query", "query"]);
      expect(backend.bodies("/api/jobs").at(-1)).toEqual({ kind: "query", path: "post.h5", query: JSON.parse(edited) });
      expect(screen.getByText(/^Describes the original question, not your edits:/)).toBeTruthy();
    });

    it("runs a saved query with no AI model at all, and Ctrl+Enter runs it", async () => {
      const backend = jobsBackend({ llm: { ...llmInfo, litellm: false } });
      renderAsk();
      expect(await screen.findByText(LITELLM_MISSING)).toBeTruthy();
      // the Query JSON opens by itself (not remembered)
      await waitFor(() => expect(foldOf("Query JSON").open).toBe(true));
      expect(localStorage.getItem(FOLD_KEYS.json)).toBeNull();
      expect(askButton().disabled).toBe(true);
      fireEvent.change(jsonField(), { target: { value: percentileJson } });
      fireEvent.keyDown(jsonField(), { key: "Enter", ctrlKey: true });
      expect(await screen.findByText("P50 thickness: median 12.3 m · 5 soundings")).toBeTruthy();
      expect(backend.kinds()).toEqual(["percentile"]);
      expect(backend.bodies("/api/jobs")[0]).toEqual({ kind: "percentile", path: "post.h5", metric: percentileText.metric, percentiles: [5, 50, 95] });
      expect(within(rightPane()).getByText(NO_INTERPRETATION)).toBeTruthy();
    });

    it.each([
      ["{not json", /^This is not valid JSON: .+\.$/],
      ['{"percentiles": [50]}', /^The JSON needs "constraints" \(a probability\) or "metric" \(a range of values\)\.$/],
      ['{"constraints": [], "metric": {}}', /^Give "constraints" or "metric", not both\.$/],
    ])("checks only that it can route %s before sending", async (text, message) => {
      const backend = jobsBackend();
      renderAsk();
      await modelReady();
      fireEvent.change(jsonField(), { target: { value: text } });
      fireEvent.click(screen.getByRole("button", { name: "Run this JSON" }));
      expect((await screen.findByRole("alert")).textContent).toMatch(message);
      expect(backend.calls.some((c) => c.method === "POST")).toBe(false);
    });

    it("shows the server's 422 at the field path of the edited text", async () => {
      const errors = [
        { loc: ["query", "constraints", 0, "thickness_threshold"], msg: "Input should be greater than or equal to 0", type: "greater_than_equal" },
        { loc: ["query", "constraints", 0, "<key>"], msg: "Extra inputs are not permitted", type: "extra_forbidden" },
        ...Array.from({ length: 10 }, (_, i) => ({ loc: ["query", "constraints", i + 1, "im"], msg: "Field required", type: "missing" })),
      ];
      jobsBackend({ routes: { "POST /api/jobs/estimate": () => json({ detail: "invalid request", errors }, 422) } });
      renderAsk();
      await modelReady();
      fireEvent.change(jsonField(), { target: { value: probabilityJson } });
      fireEvent.click(screen.getByRole("button", { name: "Run this JSON" }));
      const alert = await screen.findByRole("alert");
      expect(alert.textContent).toContain("The server cannot run this JSON:");
      const items = within(alert).getAllByRole("listitem").map((li) => li.textContent);
      expect(items[0]).toBe("constraints[0].thickness_threshold: Input should be greater than or equal to 0");
      expect(items[1]).toBe("constraints[0].<key>: Extra inputs are not permitted");
      expect(items).toHaveLength(11);
      expect(items[10]).toBe("and 2 more.");
      expect(jsonField().getAttribute("aria-invalid")).toBe("true");
      const described = (jsonField().getAttribute("aria-describedby") ?? "").split(" ");
      expect(described.some((id) => document.getElementById(id)?.contains(alert))).toBe(true);
    });

    it("writes percentile paths as in the text", async () => {
      const errors = [
        { loc: ["metric", "im"], msg: "Field required", type: "missing" },
        { loc: ["percentiles", 1], msg: "Input should be less than or equal to 100", type: "less_than_equal" },
      ];
      jobsBackend({ routes: { "POST /api/jobs/estimate": () => json({ detail: "invalid request", errors }, 422) } });
      renderAsk();
      await modelReady();
      fireEvent.change(jsonField(), { target: { value: percentileJson } });
      fireEvent.click(screen.getByRole("button", { name: "Run this JSON" }));
      const alert = await screen.findByRole("alert");
      expect(within(alert).getAllByRole("listitem").map((li) => li.textContent)).toEqual(["metric.im: Field required", "percentiles[1]: Input should be less than or equal to 100"]);
    });

    it("saves the JSON as a browser download and loads a library file as it is (without running it)", async () => {
      const backend = jobsBackend();
      renderAsk();
      await modelReady();
      fireEvent.change(jsonField(), { target: { value: probabilityJson } });
      const originalCreate = URL.createObjectURL;
      const originalRevoke = URL.revokeObjectURL;
      const blobs: Blob[] = [];
      URL.createObjectURL = (b: Blob | MediaSource) => {
        blobs.push(b as Blob);
        return "blob:test";
      };
      URL.revokeObjectURL = () => undefined;
      const names: string[] = [];
      const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
        names.push(this.download);
      });
      try {
        fireEvent.click(screen.getByRole("button", { name: "Save JSON..." }));
        expect(names).toEqual(["post-query.json"]);
        expect(await blobs[0]!.text()).toBe(probabilityJson);
      } finally {
        click.mockRestore();
        URL.createObjectURL = originalCreate;
        URL.revokeObjectURL = originalRevoke;
      }

      const input = document.querySelector('input[type="file"]') as HTMLInputElement;
      const saved = '{\n  "constraints": [\n    {\n      "im": 2,\n      "classes": [3],\n      "thickness_comparison": ">",\n      "thickness_threshold": 4.0\n    }\n  ]\n}';
      fireEvent.change(input, { target: { files: [new File([saved], "my_query.json", { type: "application/json" })] } });
      await waitFor(() => expect(jsonField().value).toBe(saved));
      expect(backend.calls.some((c) => c.method === "POST")).toBe(false);
      fireEvent.click(screen.getByRole("button", { name: "Run this JSON" }));
      await screen.findByRole("heading", { name: "Answer (from my_query.json)" });
      expect(backend.bodies("/api/jobs")[0]).toEqual({ kind: "query", path: "post.h5", query: JSON.parse(saved) });

      fireEvent.change(input, { target: { files: [new File(["not json"], "x.json")] } });
      expect((await screen.findByRole("alert")).textContent).toBe("This file is not JSON.");
      fireEvent.change(input, { target: { files: [new File(["x".repeat(100 * 1024 + 1)], "big.json")] } });
      await waitFor(() => expect(screen.getByRole("alert").textContent).toBe("This file is larger than 100 kB."));
    });

    it("shows the job's own library calls as the folded Python, with Copy as Python", async () => {
      jobsBackend();
      renderAsk();
      await askQuestion();
      await screen.findByRole("heading", { name: "Answer" });
      const summaryEl = screen.getByText("Show Python", { selector: "summary" });
      expect(summaryEl.getAttribute("aria-label")).toBe("Show Python for the answer");
      expect(screen.getByLabelText("Python").textContent).toBe("ig.query(<POST>, query_dict={...})");
      expect(screen.getByRole("button", { name: "Copy as Python" })).toBeTruthy();
      expect(screen.getByText("integrate.query")).toBeTruthy();
    });
  });

  describe("states (design §7)", () => {
    it("explains why Ask cannot be used yet", async () => {
      jobsBackend({ llm: { ...llmInfo, env_keys: [], models: [], ollama_address: null } });
      renderAsk();
      expect(await screen.findByText(WRITE_FIRST)).toBeTruthy();
      expect(askButton().disabled).toBe(true);
      fireEvent.change(box(), { target: { value: "clay" } });
      expect(await screen.findByText(CHOOSE_MODEL_FIRST)).toBeTruthy();
      expect(askButton().disabled).toBe(true);
      // the setting is open and asks; the JSON and its button still work
      await waitFor(() => expect((document.querySelector("details.ask-model-fold") as HTMLDetailsElement).open).toBe(true));
      expect(screen.getByRole("button", { name: "Run this JSON" })).toBeTruthy();
    });

    it("hides the AI model line when the server cannot say", async () => {
      jobsBackend({ routes: { "GET /api/llm": () => errorResponse(404) } });
      renderAsk();
      expect(await screen.findByText(NOT_ON_SERVER)).toBeTruthy();
      expect(screen.queryByText(/AI model:/)).toBeNull();
      expect(askButton().disabled).toBe(true);
    });

    it("says when the PRIOR is missing and disables Ask and Run this JSON", async () => {
      jobsBackend();
      renderAsk("post.h5", { ...summary, f5_prior_found: false } as ExploreSummary);
      await modelReady();
      expect(screen.getByRole("alert").textContent).toBe(PRIOR_MISSING);
      fireEvent.change(box(), { target: { value: "clay" } });
      fireEvent.change(jsonField(), { target: { value: probabilityJson } });
      expect(askButton().disabled).toBe(true);
      expect((screen.getByRole("button", { name: "Run this JSON" }) as HTMLButtonElement).disabled).toBe(true);
    });

    it("cancels the translation and goes back to Ask", async () => {
      const running = jobStatus({ id: "t1", kind: "text_query", state: "running", progress: { done: 0, total: 1, fraction: 0, indeterminate: true } });
      const backend = jobsBackend({ scripts: { t1: [running] } });
      renderAsk();
      await askQuestion();
      expect(await screen.findByText("Understanding your question (anthropic/claude-opus-5-5)...")).toBeTruthy();
      expect(screen.getByRole("progressbar", { name: "Progress of understanding your question" })).toBeTruthy();
      fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
      expect(await screen.findByText(CANCELLED_TRANSLATING)).toBeTruthy();
      await waitFor(() => expect(document.activeElement).toBe(askButton()));
      await waitFor(() => expect(backend.calls.some((c) => c.method === "DELETE" && c.path === "/api/jobs/t1")).toBe(true));
    });

    it("shows the answer's progress, and a cancel keeps the question's JSON", async () => {
      const running = (done: number) => jobStatus({ id: "q1", kind: "query", state: "running", progress: { done, total: 5, fraction: done / 5, indeterminate: false } });
      jobsBackend({ scripts: { q1: [jobStatus({ id: "q1", kind: "query", state: "queued" }), ...Array.from({ length: 20 }, () => running(2))] } });
      renderAsk();
      await askQuestion();
      expect(await screen.findByText(/^Waiting for a free worker\.\.\./)).toBeTruthy();
      expect(await screen.findByText(/^Computing the answer: 2 of 5 soundings/)).toBeTruthy();
      fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
      expect(await screen.findByText(CANCELLED_EVALUATING)).toBeTruthy();
      expect(jsonField().value).toBe(probabilityJson);
    });

    it("asks before a long run of the JSON; Do not run keeps the JSON", async () => {
      const backend = jobsBackend({ routes: { "POST /api/jobs/estimate": (c) => json(estimate(JSON.parse(c.body).kind === "query" ? 120 : 1)) } });
      renderAsk();
      await modelReady();
      fireEvent.change(jsonField(), { target: { value: probabilityJson } });
      fireEvent.click(screen.getByRole("button", { name: "Run this JSON" }));
      const box = await screen.findByRole("group", { name: "Cost estimate" });
      expect(within(box).getByText(/5 soundings, 100 realizations each: this can take under a second to 2 min\./)).toBeTruthy();
      fireEvent.click(within(box).getByRole("button", { name: "Do not run" }));
      expect(await screen.findByText(NOT_RUN)).toBeTruthy();
      expect(jsonField().value).toBe(probabilityJson);
      expect(backend.kinds()).toEqual([]);
      await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("button", { name: "Run this JSON" })));
    });

    it("says the AI model cannot answer this question, with a way to What can I ask about?", async () => {
      jobsBackend(failedText({ kind: "unsupported", reason: "The file has no model for <b>gold</b>." }));
      renderAsk();
      await askQuestion("where is the gold?");
      const alert = await screen.findByRole("alert");
      expect(alert.textContent).toBe("The AI model says this question cannot be answered from this file: The file has no model for <b>gold</b>.");
      expect(alert.querySelector("b")).toBeNull();
      fireEvent.click(screen.getByRole("button", { name: "What can I ask about?" }));
      await waitFor(() => expect(foldOf("What can I ask about?").open).toBe(true));
      await waitFor(() => expect(document.activeElement).toBe(screen.getByText("What can I ask about?", { selector: "summary" })));
    });

    it("puts an answer that failed the app's check into the Query JSON, not run", async () => {
      const answerJson = '{\n  "constraints": [\n    {\n      "im": 9\n    }\n  ]\n}';
      const backend = jobsBackend(failedText({ kind: "invalid_answer", reason: "constraints[0].im: no model 9", answer_json: answerJson }, "ValueError: no model 9"));
      renderAsk();
      await askQuestion();
      expect((await screen.findByRole("alert")).textContent).toBe(
        "The AI model's answer was not a query the app can run. Ask again, use other words, or write the query JSON yourself.",
      );
      expect(screen.getByText("ValueError: no model 9")).toBeTruthy();
      await waitFor(() => expect(jsonField().value).toBe(answerJson));
      await waitFor(() => expect(foldOf("Query JSON").open).toBe(true));
      expect(screen.getByText(/It was not run: fix it and press Run this JSON\./)).toBeTruthy();
      expect(backend.kinds()).toEqual(["text_query"]);
    });

    it("says the AI model could not be reached, with Change the AI model", async () => {
      jobsBackend(failedText({ kind: "provider", reason: "AuthenticationError" }, "AuthenticationError: invalid x-api-key <key>"));
      renderAsk();
      await askQuestion();
      expect((await screen.findByRole("alert")).textContent).toBe("The AI model could not be reached.");
      expect(screen.getByText("AuthenticationError: invalid x-api-key <key>")).toBeTruthy();
      fireEvent.click(screen.getByRole("button", { name: "Change the AI model" }));
      await waitFor(() => expect((document.querySelector("details.ask-model-fold") as HTMLDetailsElement).open).toBe(true));
      await waitFor(() => expect((document.activeElement as HTMLInputElement | null)?.type).toBe("radio"));
    });

    it("leaves out soundings not inverted in this run and says so", async () => {
      jobsBackend({
        scripts: {
          q1: [jobStatus({ id: "q1", kind: "query", state: "done", result: { n: 5, mean: 0.42, n_above_half: 2, min: 0, max: 0.9, histogram: [], n_not_inverted: 2 }, question: probabilityQuery })],
        },
      });
      const subset = { ...summary, n_not_inverted: 2, not_inverted: [[0, 2]], not_inverted_truncated: false, inverted_source: "provenance" } as unknown as ExploreSummary;
      renderAsk("post.h5", subset);
      await askQuestion();
      expect(await screen.findByText("Mean probability 0.42 · 3 soundings")).toBeTruthy();
      expect(screen.getByText("2 soundings were not inverted in this run and are left out.")).toBeTruthy();
      await screen.findByText(/map 5 P\(test\)/);
      expect(mapProps.current?.notInverted?.count).toBe(2);
    });

    it("says when no realization matches anywhere", async () => {
      jobsBackend({ scripts: { q1: [jobStatus({ id: "q1", kind: "query", state: "done", result: { n: 5, mean: 0, n_above_half: 0, min: 0, max: 0, histogram: [] }, question: probabilityQuery })] } });
      renderAsk();
      await askQuestion();
      expect(await screen.findByText("No realization at any sounding matches the question.")).toBeTruthy();
    });

    it("clears the answer when its result expired, keeping the question and the JSON", async () => {
      jobsBackend({ routes: { "GET /api/jobs/:id/map": () => errorResponse(404) } });
      renderAsk();
      await askQuestion();
      expect((await screen.findByRole("alert")).textContent).toBe("This result expired: run the question again");
      expect(screen.queryByRole("heading", { name: /^Answer/ })).toBeNull();
      expect(box().value).toBe("more than 10 m clay in the top 30 m");
      expect(jsonField().value).toBe(probabilityJson);
    });
  });

  describe("the AI model setting is one for the whole app", () => {
    it("keeps a typed key across files; it is sent with text questions only, never stored", async () => {
      const noKeys: LlmInfo = { ...llmInfo, env_keys: [], models: ["anthropic/claude-opus-5-5"], ollama: false, ollama_address: null };
      const backend = jobsBackend({ llm: noKeys, showLlmTests: true });
      const { rerender } = renderAsk("a.h5");
      fireEvent.change(await screen.findByLabelText("API key for Claude"), { target: { value: "sk-live" } });
      fireEvent.click(screen.getByRole("button", { name: "Use this model" }));
      await screen.findByText("Connected. Using anthropic/claude-opus-5-5.");
      rerender(tree("b.h5"));
      await askQuestion();
      await screen.findByRole("heading", { name: "Answer" });
      const sent = backend.bodies("/api/jobs") as { kind: string; api_key?: string; path?: string }[];
      expect(sent.map((b) => b.kind)).toEqual(["llm_test", "text_query", "query"]);
      expect(sent[1]).toMatchObject({ path: "b.h5", api_key: "sk-live" });
      expect(sent[2]?.api_key).toBeUndefined();
      expect(backend.bodies("/api/jobs/estimate").some((b) => JSON.stringify(b).includes("sk-live") && (b as { kind: string }).kind !== "text_query")).toBe(false);
      expect(JSON.stringify({ ...localStorage })).not.toContain("sk-live");
      expect(document.documentElement.outerHTML).not.toContain("sk-live");
      expect(backend.calls.filter((c) => c.path === "/api/llm")).toHaveLength(1);
    });
  });

  it("follows the Tab order of design §8", async () => {
    jobsBackend({ textResult: percentileText });
    renderAsk();
    await askQuestion();
    await screen.findByText("P50 thickness: median 12.3 m · 5 soundings");
    const order = [
      document.querySelector("details.ask-model-fold > summary"),
      box(),
      screen.getAllByRole("button", { name: /^What is/ })[0],
      askButton(),
      screen.getByRole("checkbox", { name: "Run the query automatically" }),
      rightPane(),
      screen.getByText("What can I ask about?", { selector: "summary" }),
      screen.getByRole("radio", { name: "P5 (low)" }),
      screen.getByText("Query JSON", { selector: "summary" }),
      screen.getByText("Show Python", { selector: "summary" }),
    ] as Element[];
    for (let i = 1; i < order.length; i++) {
      expect(order[i - 1]!.compareDocumentPosition(order[i]!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    }
    // the hidden file input is not a Tab stop
    expect((document.querySelector('input[type="file"]') as HTMLInputElement).tabIndex).toBe(-1);
  });
  describe("the connection light follows the questions", () => {
    it("turns red on a provider failure; unsupported and invalid answers mean the connection worked", async () => {
      jobsBackend(failedText({ kind: "provider", reason: "AuthenticationError" }));
      const first = renderAsk();
      await askQuestion();
      await waitFor(() => expect(lightState()).toBe("failed"));
      expect(lightLabel()).toBe("No connection: the provider did not answer");
      first.unmount();
      jobsBackend({ llmTest: { ok: false }, ...failedText({ kind: "unsupported", reason: "no gold" }) });
      renderAsk();
      await waitFor(() => expect(lightState()).toBe("failed"));
      await askQuestion("where is the gold?");
      await waitFor(() => expect(lightState()).toBe("ok"));
      expect(lightLabel()).toBe("Connection OK");
    });

    it("stays green after a good translation, and one background test serves every file", async () => {
      const backend = jobsBackend({ showLlmTests: true });
      const { rerender } = renderAsk("a.h5");
      await waitFor(() => expect(lightState()).toBe("ok"));
      rerender(tree("b.h5"));
      await modelReady();
      await new Promise((r) => setTimeout(r, 80));
      expect(backend.kinds()).toEqual(["llm_test"]);
      expect(lightState()).toBe("ok");
    });
  });
});
