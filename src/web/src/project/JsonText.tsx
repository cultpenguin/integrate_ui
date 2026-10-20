import type { components } from "../api/generated/schema";
import { MAX_TEXT, safeText } from "./format";

type JsonValue = components["schemas"]["JsonValue"];

const MAX_DEPTH = 4;
const MAX_ITEM_TEXT = 40;

interface Budget {
  left: number;
  cut: boolean;
}

function piece(budget: Budget, text: string): string {
  if (budget.left <= 0) {
    budget.cut = true;
    return "";
  }
  budget.left -= text.length;
  return text;
}

function quoted(text: string): string {
  return safeText(JSON.stringify(text.slice(0, MAX_ITEM_TEXT)), MAX_ITEM_TEXT * 2);
}

// Never JSON.stringify unbounded input: stop when the budget is used, limit the depth, and only
// look at own entries through Object.entries (a key such as "__proto__" is plain data).
function compact(value: JsonValue, depth: number, budget: Budget): string {
  if (value === null || typeof value === "number" || typeof value === "boolean") return piece(budget, String(value));
  if (typeof value === "string") return piece(budget, quoted(value));
  if (depth >= MAX_DEPTH) return piece(budget, "…");
  const parts: string[] = [];
  if (Array.isArray(value)) {
    for (const item of value) {
      if (budget.left <= 0) {
        budget.cut = true;
        break;
      }
      budget.left -= 1; // the comma
      parts.push(compact(item, depth + 1, budget));
    }
    return `[${parts.join(",")}]`;
  }
  for (const [key, item] of Object.entries(value)) {
    if (budget.left <= 0) {
      budget.cut = true;
      break;
    }
    budget.left -= 2; // the comma and the colon
    const name = piece(budget, quoted(key));
    parts.push(`${name}:${compact(item, depth + 1, budget)}`);
  }
  return `{${parts.join(",")}}`;
}

/** An attribute value as bounded plain text (R68). */
export function jsonText(value: JsonValue): string {
  try {
    if (typeof value === "string") return safeText(value, MAX_TEXT);
    if (value === null || typeof value !== "object") return String(value);
    const budget: Budget = { left: MAX_TEXT, cut: false };
    const text = compact(value, 0, budget);
    return budget.cut ? `${text}...(truncated)` : text;
  } catch {
    return "(value cannot be shown)";
  }
}

export default function JsonText({ value }: { value: JsonValue }) {
  return <span className="json-text">{jsonText(value)}</span>;
}
