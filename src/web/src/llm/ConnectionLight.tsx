// The small status light of the AI model line: green (connection OK), yellow (testing), red (no connection). Colour is
// never the only signal: the dot is an image with a label and a tooltip in plain words, and a polite live region says
// a change (not the first result of the page). It never holds or shows a key.
import { useEffect, useRef, useState } from "react";
import type { Connection } from "./LlmContext";

export function connectionText(c: Connection): string {
  switch (c.state) {
    case "ok":
      return "Connection OK";
    case "testing":
      return "Testing the connection…";
    case "failed":
    case "none":
      return `No connection: ${c.reason ?? "unknown reason"}`;
  }
}

export function ConnectionLight({ connection }: { connection: Connection }) {
  const text = connectionText(connection);
  return <span className="llm-light" data-state={connection.state} role="img" aria-label={text} title={text} />;
}

/** Visually hidden, polite: says the new state when it changes after the first settled one. */
export function ConnectionAnnouncer({ connection }: { connection: Connection }) {
  const [said, setSaid] = useState("");
  const settled = useRef<string | null>(null);
  const text = connectionText(connection);
  useEffect(() => {
    if (connection.state === "testing") return;
    if (settled.current === null) {
      settled.current = text;
      return;
    }
    if (settled.current !== text) {
      settled.current = text;
      setSaid(text);
    }
  }, [connection.state, text]);
  return (
    <span className="visually-hidden" role="status" aria-live="polite">
      {said}
    </span>
  );
}
