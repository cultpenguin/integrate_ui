// Downloads of decision records, made in the browser from the records the backend returned.
// A record carries file base names only (the backend never puts an absolute path in it).
import type { DecisionRecord } from "./useDecision";

export function recordsJson(records: readonly DecisionRecord[]): string {
  return JSON.stringify(records.length === 1 ? records[0] : records, null, 2);
}

export function recordsMarkdown(records: readonly DecisionRecord[]): string {
  return records.map((r) => r.markdown.trimEnd()).join("\n\n---\n\n") + "\n";
}

/** Offer `text` as a file download (Blob and a temporary link; nothing is uploaded or stored). */
export function downloadText(fileName: string, text: string, mime: string): void {
  const blob = new Blob([text], { type: `${mime};charset=utf-8` });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = fileName;
  link.rel = "noopener";
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

export function exportJson(records: readonly DecisionRecord[], name: string): void {
  downloadText(`${name}.json`, recordsJson(records), "application/json");
}

export function exportMarkdown(records: readonly DecisionRecord[], name: string): void {
  downloadText(`${name}.md`, recordsMarkdown(records), "text/markdown");
}
