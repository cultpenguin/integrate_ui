import H5Browser from "./H5Browser";
import CopyPython from "./CopyPython";
import FigureOptions from "./FigureOptions";
import FigureSection from "./FigureSection";
import H5Inspector from "./H5Inspector";
import OpenProjectForm from "./OpenProjectForm";
import { safeText } from "./format";
import { useFigure } from "./useFigure";
import { useProject } from "./useProject";

export default function ProjectView() {
  const p = useProject();
  const figure = useFigure(p.selectedFile, p.model, p.dataKey, p.sounding);
  const fileName = p.selectedFile === null ? "" : (p.selectedFile.split("/").pop() ?? p.selectedFile);
  const options = (
    <FigureOptions
      key={p.selectedFile ?? ""}
      inspection={p.inspection}
      model={p.model}
      dataKey={p.dataKey}
      sounding={p.sounding}
      onModel={p.setModel}
      onDataKey={p.setDataKey}
      onSounding={p.setSounding}
    />
  );
  const figureSection = <FigureSection figure={figure} fileName={fileName} options={options} />;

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
          onOpen={(path) => void p.openProject(path)}
        />
      )}
      {p.project !== null && (
        <>
          <header className="project-header">
            <div>
              <h2 className="project-heading">{safeText(p.project.name)}</h2>
              {p.project.folder_name !== p.project.name && (
                <p className="project-meta">Folder {safeText(p.project.folder_name)}</p>
              )}
            </div>
            <button type="button" className="button" onClick={() => void p.closeProject()}>
              Close project
            </button>
          </header>
          <div className="project-body">
            <H5Browser
              scan={p.scan}
              status={p.scanStatus}
              error={p.scanError}
              selectedFile={p.selectedFile}
              onSelectFile={p.selectFile}
              onRescan={p.rescan}
            />
            {p.selectedFile !== null && (
              <section className="inspection" aria-label="Selected file">
                {p.inspection === null && figureSection}
                {p.inspectionStatus === "loading" && (
                  <p role="status" className="app-status">
                    Reading {safeText(p.selectedFile)}... (the first read can take a few seconds)
                  </p>
                )}
                {p.inspectionError !== null && (
                  <p role="alert" className="app-status app-status--unavailable">
                    {p.inspectionError}
                  </p>
                )}
                {p.inspection !== null && (
                  <H5Inspector
                    inspection={p.inspection}
                    figure={figureSection} detailsOpen={figure.status === "error"}
                    detailsAction={<CopyPython query={{ action: "inspect", path: p.selectedFile }} />}
                  />
                )}
              </section>
            )}
          </div>
        </>
      )}
    </section>
  );
}
