import { Fragment, useEffect, useId, useRef, useState } from "react";
import type { components } from "../api/generated/schema";
import { folderOf, formatModified, formatSize, safeText } from "./format";
import { FILE_KINDS, type FileBrowserUi } from "./fileBrowserUi";
import type { H5FileList, Status } from "./useProject";

type H5File = components["schemas"]["H5File"];
type FileType = H5File["file_type"];

const PAGE = 200;

// The API's POST type is called POSTERIOR in the UI (the library's term for a POST.h5 file).
const GROUPS: ReadonlyArray<{ type: FileType; title: string; className: string }> = [
  { type: "PRIOR", title: "PRIOR", className: "badge--prior" },
  { type: "DATA", title: "DATA", className: "badge--data" },
  { type: "POST", title: "POSTERIOR", className: "badge--post" },
  { type: "FORWARD", title: "FORWARD", className: "badge--forward" },
  { type: "UNKNOWN", title: "Unknown / unreadable", className: "" },
];

interface Props {
  scan: H5FileList | null;
  status: Status;
  error: string | null;
  selectedFile: string | null;
  onSelectFile: (relativePath: string) => void;
  onRescan: () => void;
  /** Fold state of the panel and its groups (lives in the parent: the layout depends on it). */
  ui: FileBrowserUi;
  /** `New prior...` in the PRIOR group heading (shown even when the group is empty). */
  onNewPrior?: () => void;
  /** Files written in this session: marked `new`. */
  newFiles?: ReadonlySet<string>;
  /** List only these file types (the posterior-only mode); no type buttons then. Absent: every type. */
  kinds?: readonly FileType[];
}

/** Display only: a line break may follow `_` and `-` (never inside the extension); the accessible name stays the full name. */
function BreakableName({ text }: { text: string }) {
  const parts = text.split(/(?<=[_-])/);
  return (
    <>
      {parts.map((part, index) => (
        <Fragment key={index}>
          {index > 0 && <wbr />}
          {part}
        </Fragment>
      ))}
    </>
  );
}

function FileRow({
  file,
  selected,
  isNew,
  onSelectFile,
}: {
  file: H5File;
  selected: boolean;
  isNew: boolean;
  onSelectFile: (path: string) => void;
}) {
  const folder = folderOf(file.path);
  const name = safeText(file.name);
  return (
    <li className="entry">
      {file.error === null ? (
        <button
          type="button"
          className="link-button"
          aria-current={selected ? "true" : undefined}
          onClick={() => onSelectFile(file.path)}
        >
          <BreakableName text={name} />
        </button>
      ) : (
        <span className="entry-name">
          <BreakableName text={name} />
        </span>
      )}
      <span className="entry-meta">
        {isNew && <span className="badge badge--prior">new</span>}
        <span>{folder === "" ? "(project root)" : safeText(folder)}</span>
        {file.error !== null && <span>{file.error}</span>}
        <span>{formatSize(file.size)}</span>
        <span>{formatModified(file.modified)}</span>
      </span>
    </li>
  );
}

function Groups({
  files,
  counts,
  hidden,
  folded,
  selectedFile,
  onToggle,
  onSelectFile,
  onNewPrior,
  newFiles,
  priorPresent,
}: {
  files: H5File[];
  counts: Record<FileType, number>;
  hidden: readonly FileType[];
  folded: readonly FileType[];
  selectedFile: string | null;
  onToggle: (type: FileType) => void;
  onSelectFile: (path: string) => void;
  onNewPrior?: () => void;
  newFiles?: ReadonlySet<string>;
  /** The project has PRIOR files (then the type button can hide the group). */
  priorPresent: boolean;
}) {
  const base = useId();
  return (
    <>
      {GROUPS.map((group) => {
        const count = counts[group.type];
        const offersNew = group.type === "PRIOR" && onNewPrior !== undefined;
        // The PRIOR heading stays when the group is empty, so that an empty folder offers `New prior...`.
        if (offersNew ? priorPresent && hidden.includes(group.type) : count === 0 || hidden.includes(group.type)) return null;
        const isFolded = folded.includes(group.type);
        const rows = files.filter((f) => f.file_type === group.type);
        const listId = `${base}-${group.type}`;
        return (
          <section key={group.type} className="file-group" aria-label={group.title}>
            <div className="file-group-head">
              <h3 className={`file-group-title ${group.className}`}>
                <button
                  type="button"
                  className={`group-toggle${isFolded ? " group-toggle--folded" : ""}`}
                  aria-expanded={!isFolded}
                  aria-controls={listId}
                  onClick={() => onToggle(group.type)}
                >
                  {`${group.title} (${count})`}
                </button>
              </h3>
              {offersNew && (
                <button type="button" className="button button--small" onClick={onNewPrior}>
                  New prior...
                </button>
              )}
            </div>
            {!isFolded && (
              <ul className="entry-list" id={listId}>
                {rows.map((file) => (
                  <FileRow
                    key={file.path}
                    file={file}
                    selected={selectedFile === file.path}
                    isNew={newFiles?.has(file.path) ?? false}
                    onSelectFile={onSelectFile}
                  />
                ))}
              </ul>
            )}
          </section>
        );
      })}
    </>
  );
}

export default function H5Browser({ scan, status, error, selectedFile, onSelectFile, onRescan, ui, onNewPrior, newFiles, kinds }: Props) {
  const [visible, setVisible] = useState(PAGE);
  const [filter, setFilter] = useState("");
  const filterId = useId();
  const bodyId = useId();
  const keepId = useId();
  const filterRef = useRef<HTMLInputElement>(null);
  const toggleRef = useRef<HTMLButtonElement>(null);
  const userToggled = useRef(false);

  // After the user opens the panel again, focus goes to the filter box (or the toggle when there is none).
  useEffect(() => {
    if (!ui.open || !userToggled.current) return;
    userToggled.current = false;
    (filterRef.current ?? toggleRef.current)?.focus();
  }, [ui.open]);

  const needle = filter.trim().toLowerCase();
  const scanned = scan?.files ?? [];
  const all = kinds === undefined ? scanned : scanned.filter((f) => kinds.includes(f.file_type));
  const notShown = scanned.length - all.length;
  const onlyTitle = kinds === undefined ? "" : GROUPS.filter((g) => kinds.includes(g.type)).map((g) => g.title).join(" / ");
  const matching = needle === "" ? all : all.filter((f) => f.path.toLowerCase().includes(needle));
  const counts = Object.fromEntries(FILE_KINDS.map((k) => [k, matching.filter((f) => f.file_type === k).length])) as Record<FileType, number>;
  const present = FILE_KINDS.filter((k) => all.some((f) => f.file_type === k));
  // Rows of hidden types and folded groups are not listed; the cut applies to what is listed (API order).
  const inShownGroups = matching.filter((f) => !ui.hidden.includes(f.file_type));
  const listed = inShownGroups.filter((f) => !ui.folded.includes(f.file_type));
  const shown = listed.slice(0, visible);
  const remaining = listed.length - shown.length;
  const selectedName = selectedFile === null ? null : (selectedFile.split("/").pop() ?? selectedFile);
  const toggleLabel = ui.open ? "Hide files" : "Show files";

  return (
    <section className={`file-browser${ui.open ? "" : " file-browser--folded"}`} aria-label="HDF5 files">
      <div className="file-browser-head">
        <div className="file-browser-bar">
          <h2 className="project-heading">{`${kinds === undefined ? "HDF5" : onlyTitle} files${all.length > 0 ? ` (${all.length})` : ""}`}</h2>
          {!ui.open && selectedName !== null && (
            <span className="file-browser-selected" title={safeText(selectedFile ?? "", 500)}>
              {`Selected: ${safeText(selectedName)}`}
            </span>
          )}
          <span className="file-browser-actions">
            {ui.open && (
              <>
                <span className="check">
                  <input id={keepId} type="checkbox" checked={ui.keepOpen} onChange={(e) => ui.setKeepOpen(e.target.checked)} />
                  <label htmlFor={keepId}>Keep files open</label>
                </span>
                <button type="button" className="button" disabled={status === "loading"} onClick={onRescan}>
                  Rescan
                </button>
              </>
            )}
            <button
              ref={toggleRef}
              type="button"
              className="button"
              aria-expanded={ui.open}
              aria-controls={bodyId}
              onClick={() => {
                userToggled.current = !ui.open;
                ui.setOpen(!ui.open);
              }}
            >
              {toggleLabel}
            </button>
          </span>
        </div>
      </div>
      <div id={bodyId} className="file-browser-body" hidden={!ui.open}>
        {scan !== null && all.length > 0 && (
          <div className="file-browser-tools">
            <div className="field">
              <label htmlFor={filterId}>Filter by name</label>
              <input
                ref={filterRef}
                id={filterId}
                type="text"
                value={filter}
                onChange={(event) => setFilter(event.target.value)}
                autoComplete="off"
                spellCheck={false}
              />
            </div>
            {kinds === undefined && (
              <div role="group" aria-label="Show file types" className="type-chips">
                {GROUPS.filter((g) => present.includes(g.type)).map((g) => (
                  <button
                    key={g.type}
                    type="button"
                    className={`chip ${g.className}`}
                    aria-pressed={!ui.hidden.includes(g.type)}
                    onClick={() => ui.toggleKind(g.type)}
                  >
                    {`${g.title} (${counts[g.type]})`}
                  </button>
                ))}
                <button type="button" className="link-button" onClick={() => ui.setAll(true)}>
                  All
                </button>
                <button type="button" className="link-button" onClick={() => ui.setAll(false)}>
                  None
                </button>
              </div>
            )}
          </div>
        )}
        {status === "loading" && (
          <p role="status" className="app-status">
            Scanning the folder for HDF5 files... (the first scan can take a few seconds)
          </p>
        )}
        {error !== null && (
          <p role="alert" className="app-status app-status--unavailable">
            {error}
          </p>
        )}
        {scan !== null && (
          <>
            {all.length === 0 && (
              <p className="app-status">{kinds === undefined ? "No HDF5 files found in this folder" : `No ${onlyTitle} files found in this folder`}</p>
            )}
            {all.length > 0 && inShownGroups.length === 0 && <p className="app-status">No files match (check the type buttons and the filter)</p>}
            <Groups
              files={shown}
              counts={counts}
              hidden={ui.hidden}
              folded={ui.folded}
              selectedFile={selectedFile}
              onToggle={ui.toggleFold}
              onSelectFile={onSelectFile}
              onNewPrior={onNewPrior}
              newFiles={newFiles}
              priorPresent={present.includes("PRIOR")}
            />
            {remaining > 0 && (
              <p className="app-status">
                {`showing first ${shown.length} of ${listed.length}`}{" "}
                <button type="button" className="link-button" onClick={() => setVisible(visible + PAGE)}>
                  Show {Math.min(PAGE, remaining)} more
                </button>
              </p>
            )}
            {kinds !== undefined && notShown > 0 && (
              <p className="app-status">{`${notShown} other HDF5 file${notShown === 1 ? "" : "s"} (DATA, PRIOR, ...) not listed: this version shows ${onlyTitle} files only`}</p>
            )}
            {scan.truncated && <p className="app-status">Scan stopped early (limit reached)</p>}
          </>
        )}
      </div>
    </section>
  );
}
