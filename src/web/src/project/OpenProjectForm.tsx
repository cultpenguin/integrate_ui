import { useId, useState, type FormEvent } from "react";
import type { Status } from "./useProject";

interface Props {
  status: Status;
  /** Mapped error text (R67), never a server body. */
  error: string | null;
  onOpen: (path: string) => void;
}

/**
 * Opening a folder is the whole step. The value lives in this component's state only: it is not
 * stored, not put in the URL, and is gone when the form unmounts after opening.
 */
export default function OpenProjectForm({ status, error, onOpen }: Props) {
  const [path, setPath] = useState("");
  const ids = { heading: useId(), path: useId(), hint: useId() };
  const pending = status === "loading";

  function submit(event: FormEvent) {
    event.preventDefault();
    if (pending || path.trim() === "") return;
    onOpen(path);
  }

  return (
    <form className="open-form" onSubmit={submit} aria-labelledby={ids.heading}>
      <h2 id={ids.heading} className="project-heading">
        Open a folder
      </h2>
      <div className="field">
        <label htmlFor={ids.path}>Folder (absolute path)</label>
        <input
          id={ids.path}
          type="text"
          value={path}
          onChange={(event) => setPath(event.target.value)}
          autoComplete="off"
          spellCheck={false}
          aria-describedby={ids.hint}
        />
        <span id={ids.hint} className="hint">
          You can also give the folder on the command line: <code>integrate-ui serve ./folder</code>
        </span>
      </div>
      <button type="submit" className="button button--primary" disabled={pending || path.trim() === ""}>
        {pending ? "Opening..." : "Open"}
      </button>
      {error !== null && (
        <p role="alert" className="app-status app-status--unavailable">
          {error}
        </p>
      )}
    </form>
  );
}
