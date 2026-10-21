import { useId, useRef, useState, type FormEvent } from "react";
import FolderBrowser from "./FolderBrowser";
import { safeText } from "./format";
import { clearRecent, loadRecent } from "./recent";
import { useFolderBrowser } from "./useFolderBrowser";
import type { Status } from "./useProject";

interface Props {
  status: Status;
  /** Mapped error text (R67), never a server body. */
  error: string | null;
  onOpen: (path: string) => void;
}

/**
 * Opening a folder is the whole step: choose it in the inline browser, click a recent folder, or
 * type its path. The typed value lives in this component's state only and is gone when the form
 * unmounts after opening. Paths are never put in the URL or the page title.
 */
export default function OpenProjectForm({ status, error, onOpen }: Props) {
  const [path, setPath] = useState("");
  const [recent, setRecent] = useState<string[]>(loadRecent);
  const browser = useFolderBrowser();
  const chooseButton = useRef<HTMLButtonElement>(null);
  const ids = { heading: useId(), path: useId(), hint: useId() };
  const pending = status === "loading";

  function submit(event: FormEvent) {
    event.preventDefault();
    if (pending || path.trim() === "") return;
    onOpen(path);
  }

  function closePanel() {
    browser.close();
    chooseButton.current?.focus();
  }

  return (
    <div className="open-form">
      <h2 id={ids.heading} className="project-heading">
        Open a folder
      </h2>
      {!browser.unavailable && (
        <button
          ref={chooseButton}
          type="button"
          className="button button--primary choose-folder"
          aria-expanded={browser.open}
          disabled={pending}
          onClick={() => (browser.open ? closePanel() : browser.openPanel(recent[0] ?? ""))}
        >
          Choose folder...
        </button>
      )}
      {browser.unavailable && (
        <p role="status" className="hint">
          Folder browsing is not available: type the path below.
        </p>
      )}
      {browser.open && (
        <FolderBrowser
          browser={browser}
          onClose={closePanel}
          onUse={(chosen) => {
            browser.close();
            onOpen(chosen);
          }}
        />
      )}
      {recent.length > 0 && (
        <section className="recent-folders" aria-label="Recent folders">
          <h3 className="inspection-subheading">Recent folders</h3>
          <ul className="folder-list">
            {recent.map((folder) => (
              <li key={folder}>
                <button type="button" className="link-button" disabled={pending} onClick={() => onOpen(folder)} title={safeText(folder, 1000)}>
                  {safeText(folder, 300)}
                </button>
              </li>
            ))}
          </ul>
          <button
            type="button"
            className="link-button"
            onClick={() => {
              clearRecent();
              setRecent([]);
            }}
          >
            Clear
          </button>
        </section>
      )}
      <form onSubmit={submit} aria-labelledby={ids.heading} className="type-path">
        <div className="field">
          <label htmlFor={ids.path}>Or type a folder path (absolute)</label>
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
        <button type="submit" className="button" disabled={pending || path.trim() === ""}>
          {pending ? "Opening..." : "Open"}
        </button>
      </form>
      {error !== null && (
        <p role="alert" className="app-status app-status--unavailable">
          {error}
        </p>
      )}
    </div>
  );
}
