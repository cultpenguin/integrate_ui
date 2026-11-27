import { useEffect, useState } from "react";
import { api } from "./api/client";
import type { components } from "./api/generated/schema";
import { LlmProvider } from "./llm/LlmContext";
import ProjectView from "./project/ProjectView";
import "./styles/tokens.css";
import "./styles/app.css";

type Health = components["schemas"]["HealthResponse"];

type State =
  | { phase: "loading" }
  | { phase: "ready"; health: Health }
  | { phase: "failed" };

function LibraryStatus({ library }: { library: Health["library"] }) {
  if (library.status === "ok") {
    return <p className="app-footer">integrate {library.version}</p>;
  }
  return (
    <p className="app-status app-status--unavailable">
      INTEGRATE library unavailable: {library.error}
    </p>
  );
}

export default function App() {
  const [state, setState] = useState<State>({ phase: "loading" });

  useEffect(() => {
    let active = true;
    api
      .GET("/api/health")
      .then(({ data }) => {
        if (active) setState(data ? { phase: "ready", health: data } : { phase: "failed" });
      })
      .catch(() => {
        if (active) setState({ phase: "failed" });
      });
    return () => {
      active = false;
    };
  }, []);

  // One AI model setting for the whole app (docs/design/ask.md §2): above the project view, so switching files and tabs keeps it.
  return (
    <LlmProvider>
      <main className="app">
        <h1 className="app-title">INTEGRATE UI</h1>
        {state.phase === "loading" && <p className="app-status">Connecting to the backend...</p>}
        {state.phase === "failed" && <p className="app-status app-status--unavailable">Backend unavailable</p>}
        {state.phase === "ready" && state.health.library.status !== "ok" && (
          <LibraryStatus library={state.health.library} />
        )}
        {state.phase === "ready" && <ProjectView libraryAvailable={state.health.library.status === "ok"} postOnly />}
        {state.phase === "ready" && state.health.library.status === "ok" && (
          <LibraryStatus library={state.health.library} />
        )}
      </main>
    </LlmProvider>
  );
}
