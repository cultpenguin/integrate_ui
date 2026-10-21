import { Fragment, useId, useState } from "react";
import type { components } from "../api/generated/schema";
import CopyPython from "./CopyPython";
import { folderOf, formatModified, formatSize, safeText } from "./format";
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
  onSelectFile,
}: {
  file: H5File;
  selected: boolean;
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
  selectedFile,
  onSelectFile,
}: {
  files: H5File[];
  selectedFile: string | null;
  onSelectFile: (path: string) => void;
}) {
  return (
    <>
      {GROUPS.map((group) => {
        const rows = files.filter((f) => f.file_type === group.type);
        if (rows.length === 0) return null;
        return (
          <section key={group.type} className="file-group" aria-label={group.title}>
            <h3 className={`file-group-title ${group.className}`}>{`${group.title} (${rows.length})`}</h3>
            <ul className="entry-list">
              {rows.map((file) => (
                <FileRow
                  key={file.path}
                  file={file}
                  selected={selectedFile === file.path}
                  onSelectFile={onSelectFile}
                />
              ))}
            </ul>
          </section>
        );
      })}
    </>
  );
}

export default function H5Browser({ scan, status, error, selectedFile, onSelectFile, onRescan }: Props) {
  const [visible, setVisible] = useState(PAGE);
  const [filter, setFilter] = useState("");
  const filterId = useId();

  const needle = filter.trim().toLowerCase();
  const all = scan?.files ?? [];
  const matching = needle === "" ? all : all.filter((f) => f.path.toLowerCase().includes(needle));
  // The cut is applied in the API's order (PRIOR, DATA, POST, FORWARD, UNKNOWN, then path).
  const shown = matching.slice(0, visible);
  const remaining = matching.length - shown.length;

  return (
    <section className="file-browser" aria-label="HDF5 files">
      <div className="file-browser-head">
      <div className="file-browser-bar">
        <h2 className="project-heading">HDF5 files</h2>
        <span className="file-browser-actions">
          <CopyPython query={{ action: "scan" }} label="Copy scan as Python" />
          <button type="button" className="button" disabled={status === "loading"} onClick={onRescan}>
            Rescan
          </button>
        </span>
      </div>
      {scan !== null && scan.files.length > 0 && (
        <div className="field">
          <label htmlFor={filterId}>Filter by name</label>
          <input
            id={filterId}
            type="text"
            value={filter}
            onChange={(event) => setFilter(event.target.value)}
            autoComplete="off"
            spellCheck={false}
          />
        </div>
      )}
      </div>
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
          {scan.files.length === 0 && <p className="app-status">No HDF5 files found in this folder</p>}
          {scan.files.length > 0 && matching.length === 0 && <p className="app-status">No file matches the filter</p>}
          <Groups files={shown} selectedFile={selectedFile} onSelectFile={onSelectFile} />
          {remaining > 0 && (
            <p className="app-status">
              {`showing first ${shown.length} of ${matching.length}`}{" "}
              <button type="button" className="link-button" onClick={() => setVisible(visible + PAGE)}>
                Show {Math.min(PAGE, remaining)} more
              </button>
            </p>
          )}
          {scan.truncated && <p className="app-status">Scan stopped early (limit reached)</p>}
        </>
      )}
    </section>
  );
}
