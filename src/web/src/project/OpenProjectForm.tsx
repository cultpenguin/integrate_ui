import { useId, useState, type FormEvent } from "react";
import type { Status } from "./useProject";

interface Props {
  status: Status;
  /** Mapped error text (R67), never a server body. */
  error: string | null;
  onOpen: (path: string, create: boolean, name: string) => void;
}

/**
 * The only place an absolute path is typed (ADR-0009). The value lives in this component's state
 * only: it is not stored, not put in the URL, and is gone when the form unmounts after opening.
 */
export default function OpenProjectForm({ status, error, onOpen }: Props) {
  const [path, setPath] = useState("");
  const [create, setCreate] = useState(false);
  const [name, setName] = useState("");
  const ids = { heading: useId(), path: useId(), create: useId(), createHint: useId(), name: useId() };
  const pending = status === "loading";

  function submit(event: FormEvent) {
    event.preventDefault();
    if (pending || path.trim() === "") return;
    onOpen(path, create, name);
  }

  return (
    <form className="open-form" onSubmit={submit} aria-labelledby={ids.heading}>
      <h2 id={ids.heading} className="project-heading">
        Open a project
      </h2>
      <div className="field">
        <label htmlFor={ids.path}>Project folder (absolute path)</label>
        <input
          id={ids.path}
          type="text"
          value={path}
          onChange={(event) => setPath(event.target.value)}
          autoComplete="off"
          spellCheck={false}
        />
      </div>
      <div className="field field--inline">
        <input
          id={ids.create}
          type="checkbox"
          checked={create}
          onChange={(event) => setCreate(event.target.checked)}
          aria-describedby={ids.createHint}
        />
        <label htmlFor={ids.create}>Create</label>
        <span id={ids.createHint} className="hint">
          Make a new project in this folder if it is not one yet.
        </span>
      </div>
      <div className="field">
        <label htmlFor={ids.name}>Name (for a new project)</label>
        <input
          id={ids.name}
          type="text"
          value={name}
          onChange={(event) => setName(event.target.value)}
          autoComplete="off"
        />
      </div>
      <button type="submit" className="button button--primary" disabled={pending || path.trim() === ""}>
        {pending ? "Opening..." : "Open project"}
      </button>
      {error !== null && (
        <p role="alert" className="app-status app-status--unavailable">
          {error}
        </p>
      )}
    </form>
  );
}
