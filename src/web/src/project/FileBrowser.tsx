import { useState } from "react";
import type { components } from "../api/generated/schema";
import { breadcrumbs, formatModified, formatSize, joinPath, safeText } from "./format";
import type { DirListing, Status } from "./useProject";

type DirEntry = components["schemas"]["DirEntry"];
type Role = NonNullable<DirEntry["role"]>;

const PAGE = 200;

const ROLE_LABEL: Record<Role, string> = {
  data: "DATA",
  prior: "PRIOR",
  prior_data: "PRIOR + data",
  posterior: "POST",
  other: "other",
};

const ROLE_CLASS: Record<Role, string> = {
  data: "badge--data",
  prior: "badge--prior",
  prior_data: "badge--prior",
  posterior: "badge--post",
  other: "",
};

interface Props {
  dir: string;
  listing: DirListing | null;
  status: Status;
  error: string | null;
  selectedFile: string | null;
  onOpenDir: (relative: string) => void;
  onSelectFile: (relativePath: string) => void;
}

/** Directories first, then files, then other entries; the API order is kept inside each kind. */
function ordered(entries: DirEntry[]): DirEntry[] {
  return [
    ...entries.filter((e) => e.kind === "dir"),
    ...entries.filter((e) => e.kind === "file"),
    ...entries.filter((e) => e.kind === "other"),
  ];
}

function Breadcrumb({ dir, onOpenDir }: Pick<Props, "dir" | "onOpenDir">) {
  const crumbs = breadcrumbs(dir);
  return (
    <nav aria-label="Folder path" className="breadcrumb">
      <button type="button" className="link-button" onClick={() => onOpenDir("")}>
        Project root
      </button>
      {crumbs.map((crumb, index) => (
        <span key={crumb.path} className="breadcrumb-step">
          <span aria-hidden="true"> / </span>
          <button
            type="button"
            className="link-button"
            aria-current={index === crumbs.length - 1 ? "location" : undefined}
            onClick={() => onOpenDir(crumb.path)}
          >
            {safeText(crumb.label)}
          </button>
        </span>
      ))}
    </nav>
  );
}

function Meta({ entry }: { entry: DirEntry }) {
  return (
    <span className="entry-meta">
      {entry.is_h5 && <span className="badge">HDF5</span>}
      {entry.role !== null && entry.role !== "other" && (
        <span className={`badge ${ROLE_CLASS[entry.role]}`}>{ROLE_LABEL[entry.role]}</span>
      )}
      <span>{formatSize(entry.size)}</span>
      <span>{formatModified(entry.modified)}</span>
    </span>
  );
}

function EntryRow({
  entry,
  dir,
  selectedFile,
  onOpenDir,
  onSelectFile,
}: Pick<Props, "dir" | "selectedFile" | "onOpenDir" | "onSelectFile"> & { entry: DirEntry }) {
  const label = safeText(entry.name);
  const path = joinPath(dir, entry.name);

  if (entry.kind === "other") {
    return (
      <li className="entry">
        <span className="entry-name">{label}</span>
        <span className="entry-meta">not followed</span>
      </li>
    );
  }
  if (entry.kind === "dir") {
    return (
      <li className="entry entry--dir">
        {path === null ? (
          <span className="entry-name">{label}</span>
        ) : (
          <button type="button" className="link-button" onClick={() => onOpenDir(path)}>
            {label}
          </button>
        )}
        <span className="entry-meta">
          <span>Folder</span>
        </span>
      </li>
    );
  }
  return (
    <li className="entry">
      {entry.is_h5 && path !== null ? (
        <button
          type="button"
          className="link-button"
          aria-current={selectedFile === path ? "true" : undefined}
          onClick={() => onSelectFile(path)}
        >
          {label}
        </button>
      ) : (
        <span className="entry-name">{label}</span>
      )}
      <Meta entry={entry} />
    </li>
  );
}

function EntryList({
  entries,
  ...rest
}: Pick<Props, "dir" | "selectedFile" | "onOpenDir" | "onSelectFile"> & { entries: DirEntry[] }) {
  const [visible, setVisible] = useState(PAGE);
  const rows = ordered(entries);
  const shown = rows.slice(0, visible);
  const remaining = rows.length - shown.length;
  return (
    <>
      <ul className="entry-list">
        {shown.map((entry, index) => (
          <EntryRow key={`${index}:${entry.name}`} entry={entry} {...rest} />
        ))}
      </ul>
      {remaining > 0 && (
        <p className="app-status">
          showing first {shown.length} of {rows.length}{" "}
          <button type="button" className="link-button" onClick={() => setVisible(visible + PAGE)}>
            Show {Math.min(PAGE, remaining)} more
          </button>
        </p>
      )}
    </>
  );
}

export default function FileBrowser({ dir, listing, status, error, selectedFile, onOpenDir, onSelectFile }: Props) {
  return (
    <section className="file-browser" aria-label="Project files">
      <Breadcrumb dir={dir} onOpenDir={onOpenDir} />
      {status === "loading" && (
        <p role="status" className="app-status">
          Loading folder...
        </p>
      )}
      {error !== null && (
        <p role="alert" className="app-status app-status--unavailable">
          {error}
        </p>
      )}
      {listing !== null && (
        <>
          {listing.entries.length === 0 && <p className="app-status">This folder is empty.</p>}
          <EntryList
            key={dir}
            entries={listing.entries}
            dir={dir}
            selectedFile={selectedFile}
            onOpenDir={onOpenDir}
            onSelectFile={onSelectFile}
          />
          {listing.truncated && <p className="app-status">list truncated by the server</p>}
        </>
      )}
    </section>
  );
}
