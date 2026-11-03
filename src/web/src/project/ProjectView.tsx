import { useEffect, useState } from "react";
import DataBrowser from "./DataBrowser";
import DecisionPanel from "./decision/DecisionPanel";
import { useRecords } from "./decision/useDecision";
import ExplorePanel from "./ExplorePanel";
import { useFileBrowserUi } from "./fileBrowserUi";
import H5Browser from "./H5Browser";
import FigureOptions from "./FigureOptions";
import FigureSection from "./FigureSection";
import H5Inspector from "./H5Inspector";
import OpenProjectForm from "./OpenProjectForm";
import PostTabs from "./PostTabs";
import Voronoi3dPanel from "./Voronoi3dPanel";
import { forgetVoronoi3dBuilds } from "./useVoronoi3d";
import { safeText } from "./format";
import { useExplore } from "./useExplore";
import { useFigure } from "./useFigure";
import { useProject } from "./useProject";

export default function ProjectView() {
  const p = useProject();
  const filesUi = useFileBrowserUi();
  const fileType = p.scan?.files.find((f) => f.path === p.selectedFile)?.file_type;
  const isPost = fileType === "POST";
  const isData = fileType === "DATA";
  // The PRIOR chosen for each DATA file in this session (the data browser draws its data behind the observed data).
  const [priorOf, setPriorOf] = useState<Record<string, string | null>>({});
  const [dataAvailable, setDataAvailable] = useState<Record<string, boolean>>({});
  const priorFiles = p.scan?.files.filter((f) => f.file_type === "PRIOR").map((f) => f.path) ?? [];
  const explore = useExplore(isPost ? p.selectedFile : null);
  // The saved decisions of this session live here (browser memory only); closing the project drops them.
  const decisionRecords = useRecords();
  const clearRecords = decisionRecords.clearAll;
  const hasProject = p.project !== null;
  useEffect(() => {
    if (!hasProject) {
      clearRecords();
      forgetVoronoi3dBuilds();
    }
  }, [hasProject, clearRecords]);
  // The library figure of a POST file is the Tier-1 reference below the Explore panel: it is rendered
  // (seconds, a worker process) only when the user opens it, or when there is nothing to explore.
  const [figureOpened, setFigureOpened] = useState<string | null>(null);
  const exploreSettled = explore.summary.status === "ok" || explore.summary.status === "error";
  const figureOpen =
    (isPost && (figureOpened === p.selectedFile || (exploreSettled && !explore.available))) || (isData && (figureOpened === p.selectedFile || (p.selectedFile !== null && dataAvailable[p.selectedFile] === false)));
  const figure = useFigure(!(isPost || isData) || figureOpen ? p.selectedFile : null, p.model, p.dataKey, p.sounding);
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
  const plainFigure = <FigureSection figure={figure} fileName={fileName} options={options} />;
  const figureSection = isPost ? (
    <>
      <PostTabs
        path={p.selectedFile ?? ""}
        explore={<ExplorePanel explore={explore} />}
        data={<DataBrowser key={p.selectedFile ?? ""} path={p.selectedFile ?? ""} />}
        decision={<DecisionPanel key={p.selectedFile ?? ""} path={p.selectedFile ?? ""} summary={explore.summary.data} recordsApi={decisionRecords} />}
        view3d={<Voronoi3dPanel key={p.selectedFile ?? ""} path={p.selectedFile ?? ""} summary={explore.summary} map={explore.map.data} />}
      />
      <details
        className="figure-reference"
        open={figureOpen}
        onToggle={(e) => setFigureOpened(e.currentTarget.open ? p.selectedFile : null)}
      >
        <summary>Library figure (Tier 1 reference)</summary>
        {figureOpen && plainFigure}
      </details>
    </>
  ) : isData && p.selectedFile !== null ? (
    <>
      <DataBrowser
        key={p.selectedFile}
        path={p.selectedFile}
        onSettled={(available) => {
          const file = p.selectedFile;
          if (file !== null) setDataAvailable((m) => (m[file] === available ? m : { ...m, [file]: available }));
        }}
        priors={{
          files: priorFiles,
          chosen: priorOf[p.selectedFile] ?? null,
          onChoose: (prior) => {
            const file = p.selectedFile;
            if (file !== null) setPriorOf((m) => ({ ...m, [file]: prior }));
          },
        }}
      />
      <details
        className="figure-reference"
        open={figureOpen}
        onToggle={(e) => setFigureOpened(e.currentTarget.open ? p.selectedFile : null)}
      >
        <summary>Library figure (Tier 1 reference)</summary>
        {figureOpen && plainFigure}
      </details>
    </>
  ) : (
    plainFigure
  );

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
          <div className={`project-body${isPost || isData ? " project-body--wide" : ""}${filesUi.open ? "" : " project-body--folded"}`}>
            <H5Browser
              scan={p.scan}
              status={p.scanStatus}
              error={p.scanError}
              selectedFile={p.selectedFile}
              onSelectFile={(path) => {
                p.selectFile(path);
                filesUi.afterSelect();
              }}
              onRescan={p.rescan}
              ui={filesUi}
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
