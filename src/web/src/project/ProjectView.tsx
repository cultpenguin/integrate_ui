import FileBrowser from "./FileBrowser";
import OpenProjectForm from "./OpenProjectForm";
import { safeText } from "./format";
import { useProject } from "./useProject";

export default function ProjectView() {
  const p = useProject();

  return (
    <section className="project" aria-label="Project">
      {p.projectStatus === "loading" && (
        <p role="status" className="app-status">
          Looking for an open project...
        </p>
      )}
      {p.project === null && p.projectError !== null && (
        <p role="alert" className="app-status app-status--unavailable">
          {p.projectError}
        </p>
      )}
      {p.project === null && p.projectStatus !== "loading" && (
        <OpenProjectForm
          status={p.openStatus}
          error={p.openError}
          onOpen={(path, create, name) => void p.openProject(path, create, name)}
        />
      )}
      {p.project !== null && (
        <>
          <header className="project-header">
            <div>
              <h2 className="project-heading">{safeText(p.project.name)}</h2>
              <p className="project-meta">
                Folder {safeText(p.project.folder_name)} · {p.project.file_count} files
              </p>
            </div>
            <button type="button" className="button" onClick={() => void p.closeProject()}>
              Close project
            </button>
          </header>
          <div className="project-body">
            <FileBrowser
              dir={p.dir}
              listing={p.listing}
              status={p.listingStatus}
              error={p.listingError}
              selectedFile={p.selectedFile}
              onOpenDir={p.openDir}
              onSelectFile={p.selectFile}
            />
            {p.selectedFile !== null && (
              <section className="inspection" aria-label="Selected file">
                {p.inspectionStatus === "loading" && (
                  <p role="status" className="app-status">
                    Reading {safeText(p.selectedFile)}...
                  </p>
                )}
                {p.inspectionError !== null && (
                  <p role="alert" className="app-status app-status--unavailable">
                    {p.inspectionError}
                  </p>
                )}
                {p.inspection !== null && (
                  <p role="status" className="app-status">
                    {safeText(p.inspection.file_name)}: {p.inspection.file_type} file
                  </p>
                )}
              </section>
            )}
          </div>
        </>
      )}
    </section>
  );
}
