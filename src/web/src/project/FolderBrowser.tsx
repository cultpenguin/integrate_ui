import { useEffect, useId, useRef, type KeyboardEvent } from "react";
import { safeText } from "./format";
import type { FolderBrowser as Browser } from "./useFolderBrowser";

interface Props {
  browser: Browser;
  /** Open the folder shown in the panel (the panel then closes). */
  onUse: (path: string) => void;
  /** Escape or a click on Close: the form puts focus back on the Choose button. */
  onClose: () => void;
}

function childPath(parent: string, name: string): string | null {
  if (name === "" || name === "." || name === ".." || name.includes("/") || name.includes("\\")) return null;
  const separator = parent.includes("\\") && !parent.includes("/") ? "\\" : "/";
  return parent.endsWith(separator) ? `${parent}${name}` : `${parent}${separator}${name}`;
}

/** An inline folder browser (no dialog): the current absolute path, Up, places, folders, Use this folder. */
export default function FolderBrowser({ browser, onUse, onClose }: Props) {
  const heading = useRef<HTMLHeadingElement>(null);
  const headingId = useId();
  const hiddenId = useId();
  const { listing, status, error } = browser;

  useEffect(() => {
    heading.current?.focus();
  }, []);

  function onKeyDown(event: KeyboardEvent) {
    if (event.key === "Escape") {
      event.stopPropagation();
      onClose();
    }
  }

  return (
    <section className="folder-panel" aria-labelledby={headingId} onKeyDown={onKeyDown}>
      <h3 id={headingId} ref={heading} tabIndex={-1} className="inspection-subheading">
        Choose a folder
      </h3>
      <p className="folder-current">
        <span className="hint">Current folder: </span>
        <span title={listing === null ? undefined : safeText(listing.path, 1000)}>
          {listing === null ? "..." : safeText(listing.path, 300)}
        </span>
      </p>
      <div className="folder-places">
        <button
          type="button"
          className="button"
          disabled={listing === null || listing.parent === null}
          onClick={() => listing?.parent != null && browser.go(listing.parent)}
        >
          Up
        </button>
        {(listing?.places ?? []).map((place) => (
          <button key={`${place.name}:${place.path}`} type="button" className="button" onClick={() => browser.go(place.path)}>
            {safeText(place.name, 60)}
          </button>
        ))}
        <span className="field--inline-check">
          <input
            id={hiddenId}
            type="checkbox"
            checked={browser.hidden}
            onChange={(event) => browser.setHidden(event.target.checked)}
          />
          <label htmlFor={hiddenId}>Show hidden folders</label>
        </span>
      </div>
      {status === "loading" && (
        <p role="status" className="app-status">
          Loading folders...
        </p>
      )}
      {error !== null && (
        <p role="alert" className="app-status app-status--unavailable">
          {error}
        </p>
      )}
      {listing !== null && (
        <>
          <ul className="folder-list" aria-label="Folders">
            {listing.entries.map((entry, index) => {
              const path = childPath(listing.path, entry.name);
              return (
                <li key={`${index}:${entry.name}`}>
                  {path === null ? (
                    <span>{safeText(entry.name)}</span>
                  ) : (
                    <button type="button" className="link-button" onClick={() => browser.go(path)}>
                      {safeText(entry.name)}
                    </button>
                  )}
                </li>
              );
            })}
          </ul>
          {listing.entries.length === 0 && <p className="hint">No sub-folders here</p>}
          {listing.truncated && <p className="app-status">Showing the first 2000 folders</p>}
        </>
      )}
      <div className="folder-actions">
        <button
          type="button"
          className="button button--primary"
          disabled={listing === null || status === "loading"}
          onClick={() => listing !== null && onUse(listing.path)}
        >
          Use this folder
        </button>
        <button type="button" className="button" onClick={onClose}>
          Close
        </button>
      </div>
    </section>
  );
}
