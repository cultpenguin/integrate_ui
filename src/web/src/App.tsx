import { useEffect, useState, useSyncExternalStore } from "react";
import { api } from "./api/client";
import { getAuthState, subscribeAuth } from "./api/token";
import type { components } from "./api/generated/schema";
import "./styles/tokens.css";
import "./styles/app.css";

type Health = components["schemas"]["HealthResponse"];

type State =
  | { phase: "loading" }
  | { phase: "ready"; health: Health }
  | { phase: "failed" };

function LibraryStatus({ library }: { library: Health["library"] }) {
  if (library.status === "ok") {
    return <p className="app-status">integrate {library.version}</p>;
  }
  return (
    <p className="app-status app-status--unavailable">
      INTEGRATE library unavailable: {library.error}
    </p>
  );
}

export default function App() {
  const [state, setState] = useState<State>({ phase: "loading" });
  const auth = useSyncExternalStore(subscribeAuth, getAuthState);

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

  return (
    <main className="app">
      <h1 className="app-title">INTEGRATE UI</h1>
      {auth === "unauthorised" && (
        <p className="app-status app-status--unavailable">
          Open the link printed by <code>integrate-ui serve</code>
        </p>
      )}
      {auth !== "unauthorised" && state.phase === "loading" && <p className="app-status">Connecting to the backend...</p>}
      {auth !== "unauthorised" && state.phase === "failed" && (
        <p className="app-status app-status--unavailable">Backend unavailable</p>
      )}
      {auth !== "unauthorised" && state.phase === "ready" && <LibraryStatus library={state.health.library} />}
    </main>
  );
}
