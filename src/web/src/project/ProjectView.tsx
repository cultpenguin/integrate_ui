import { useCallback, useEffect, useRef, useState } from "react";
import DataBrowser from "./DataBrowser";
import DecisionPanel from "./decision/DecisionPanel";
import { useRecords } from "./decision/useDecision";
import ExplorePanel from "./ExplorePanel";
import { useFileBrowserUi } from "./fileBrowserUi";
import H5Browser from "./H5Browser";
import FigureOptions from "./FigureOptions";
import FigureSection from "./FigureSection";
import H5Inspector from "./H5Inspector";
import ModulePage from "../modules/ModulePage";
import InversionPage, { type OpenRequest } from "../modules/inversion/InversionPage";
import { restoreSelection } from "../modules/inversion/soundings";
import { ENTRY as RUN_INVERSION } from "../modules/inversion/texts";
import { getSelection, type Selection } from "../viz";
import { CLOSE_WITH_RUN } from "../modules/texts";
import DemoOffer from "./demo/DemoOffer";
import type { DemoDownloadResult } from "./demo/useDemoDownload";
import OpenProjectForm from "./OpenProjectForm";
import PostTabs from "./PostTabs";
import Voronoi3dPanel from "./Voronoi3dPanel";
import { forgetVoronoi3dBuilds } from "./useVoronoi3d";
import { safeText } from "./format";
import { useExplore } from "./useExplore";
import { useFigure } from "./useFigure";
import { useProject } from "./useProject";

const POST_ONLY_KINDS = ["POST"] as const;

/**
 * `postOnly` (owner decision 2026-11-19): the UI is for POSTERIOR files only for now. The file list shows POST files,
 * the DATA/PRIOR pages (New prior, Run inversion) are not offered, and a POST file has no Data tab. The full mode stays in the code (`postOnly`
 * false) so it can come back.
 */
export default function ProjectView({ libraryAvailable = true, postOnly = false }: { libraryAvailable?: boolean; postOnly?: boolean }) {
  const p = useProject();
  // The Prior page (docs/design/prior-generic.md §1): it replaces the file view while open and stays mounted for the
  // rest of the project's session, so its values, preview and running job are kept.
  const [priorOpen, setPriorOpen] = useState(false);
  const [priorMounted, setPriorMounted] = useState(false);
  const [priorRunActive, setPriorRunActive] = useState(false);
  // The inversion page (docs/design/inversion-rejection.md §1): the same life as the Prior page; opened from a DATA or
  // PRIOR file view it takes that file, and from a DATA view it keeps that file's shared selection.
  const [inversionOpen, setInversionOpen] = useState(false);
  const [inversionMounted, setInversionMounted] = useState(false);
  const [inversionRunActive, setInversionRunActive] = useState(false);
  const [inversionRequest, setInversionRequest] = useState<OpenRequest>({ seq: 0, data: null, prior: null, selection: null });
  const inversionData = useRef<string | null>(null);
  const [carryBack, setCarryBack] = useState<{ path: string; selection: Selection } | null>(null);
  const runActive = priorRunActive || inversionRunActive;
  /** Close the inversion page; its map's selection comes back in the file view of the same DATA file. */
  const leaveInversion = (): void => {
    if (!inversionOpen) return;
    const path = inversionData.current;
    if (path !== null) setCarryBack({ path, selection: getSelection() });
    setInversionOpen(false);
  };
  const openInversion = (from: { path: string; role: "DATA" | "PRIOR" } | null) => {
    setPriorOpen(false);
    setInversionMounted(true);
    setInversionOpen(true);
    setInversionRequest((r) => ({
      seq: r.seq + 1,
      data: from?.role === "DATA" ? from.path : null,
      prior: from?.role === "PRIOR" ? from.path : null,
      selection: from?.role === "DATA" ? getSelection() : null,
    }));
  };
  const [askClose, setAskClose] = useState(false);
  const [newFiles, setNewFiles] = useState<ReadonlySet<string>>(new Set());
  const openPrior = () => {
    leaveInversion();
    setPriorMounted(true);
    setPriorOpen(true);
  };
  const rescan = p.rescan;
  const onWritten = useCallback(
    (path: string) => {
      rescan();
      setNewFiles((s) => new Set([...s, path]));
    },
    [rescan],
  );
  const selectFile = p.selectFile;
  const onOpenFile = useCallback(
    (path: string) => {
      setPriorOpen(false);
      setInversionOpen(false);
      selectFile(path);
    },
    [selectFile],
  );
  // The demo download finished (owner request 2026-11-28): with a project the files are in it (rescan, select the
  // POSTERIOR); without one the downloaded folder becomes the project first.
  const openProject = p.openProject;
  const hasProjectRef = useRef(p.project !== null);
  hasProjectRef.current = p.project !== null;
  const onDemoDone = useCallback(
    (result: DemoDownloadResult) => {
      if (hasProjectRef.current) {
        rescan();
        selectFile(result.post_path);
      } else {
        const post = result.post_path;
        void openProject(result.folder).then(() => selectFile(post));
      }
    },
    [openProject, rescan, selectFile],
  );
  const filesUi = useFileBrowserUi();
  const fileType = p.scan?.files.find((f) => f.path === p.selectedFile)?.file_type;
  const isPost = fileType === "POST";
  const isData = fileType === "DATA";
  const pageOpen = priorOpen || inversionOpen;
  // Back from the inversion page to the file view of its DATA file: the selection drawn there stays.
  useEffect(() => {
    if (carryBack === null || inversionOpen) return;
    if (carryBack.path === p.selectedFile) restoreSelection(carryBack.selection);
    setCarryBack(null);
  }, [carryBack, inversionOpen, p.selectedFile]);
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
      setPriorOpen(false);
      setPriorMounted(false);
      setPriorRunActive(false);
      setInversionOpen(false);
      setInversionMounted(false);
      setInversionRunActive(false);
      setCarryBack(null);
      setAskClose(false);
      setNewFiles(new Set());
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
        data={postOnly ? undefined : <DataBrowser key={p.selectedFile ?? ""} path={p.selectedFile ?? ""} />}
        decision={<DecisionPanel key={p.selectedFile ?? ""} path={p.selectedFile ?? ""} summary={explore.summary.data} recordsApi={decisionRecords} map={explore.map.data} />}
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
      {p.project === null && p.projectStatus !== "loading" && <DemoOffer hasProject={false} onDone={onDemoDone} />}
      {p.project !== null && (
        <>
          <header className="project-header">
            <div>
              <h2 className="project-heading">{safeText(p.project.name)}</h2>
              {p.project.folder_name !== p.project.name && (
                <p className="project-meta">Folder {safeText(p.project.folder_name)}</p>
              )}
            </div>
            <div className="button-row">
              {!postOnly && (
                <>
                  <button type="button" className="button" onClick={openPrior}>
                    New prior...
                  </button>
                  <button type="button" className="button" onClick={() => openInversion(null)}>
                    {RUN_INVERSION}
                  </button>
                </>
              )}
              <button
                type="button"
                className="button"
                onClick={() => {
                  if (runActive) setAskClose(true);
                  else void p.closeProject();
                }}
              >
                Close project
              </button>
            </div>
            {askClose && (
              <div className="app-status" role="alertdialog" aria-label="Close project">
                <p>{CLOSE_WITH_RUN}</p>
                <div className="button-row">
                  <button
                    type="button"
                    className="button button--primary"
                    onClick={() => {
                      setAskClose(false);
                      void p.closeProject();
                    }}
                  >
                    Cancel the run and close
                  </button>
                  <button type="button" className="button" onClick={() => setAskClose(false)}>
                    Keep the project open
                  </button>
                </div>
              </div>
            )}
          </header>
          {p.scanStatus === "ok" && p.scan !== null && !p.scan.files.some((f) => f.file_type === "POST") && (
            <DemoOffer hasProject onDone={onDemoDone} />
          )}
          <div className={`project-body${isPost || isData || pageOpen ? " project-body--wide" : ""}${filesUi.open ? "" : " project-body--folded"}`}>
            <H5Browser
              scan={p.scan}
              status={p.scanStatus}
              error={p.scanError}
              selectedFile={pageOpen ? null : p.selectedFile}
              onSelectFile={(path) => {
                setPriorOpen(false);
                setInversionOpen(false);
                p.selectFile(path);
                filesUi.afterSelect();
              }}
              onRescan={p.rescan}
              ui={filesUi}
              onNewPrior={postOnly ? undefined : openPrior}
              newFiles={newFiles}
              kinds={postOnly ? POST_ONLY_KINDS : undefined}
            />
            {priorMounted && (
              <ModulePage
                group="prior"
                title="New prior"
                choiceLabel="Generator"
                open={priorOpen}
                files={p.scan?.files ?? []}
                canSave={p.project.can_save !== false}
                libraryAvailable={libraryAvailable}
                onClose={() => setPriorOpen(false)}
                onWritten={onWritten}
                onOpenFile={onOpenFile}
                onRunActive={setPriorRunActive}
              />
            )}
            {inversionMounted && (
              <InversionPage
                open={inversionOpen}
                request={inversionRequest}
                files={p.scan?.files ?? []}
                canSave={p.project.can_save !== false}
                libraryAvailable={libraryAvailable}
                onClose={leaveInversion}
                onWritten={onWritten}
                onOpenFile={onOpenFile}
                onRunActive={setInversionRunActive}
                onDataFile={(path) => {
                  inversionData.current = path;
                }}
              />
            )}
            {!pageOpen && p.selectedFile !== null && (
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
                    actions={
                      !postOnly && (fileType === "DATA" || fileType === "PRIOR") && p.selectedFile !== null ? (
                        <button type="button" className="button button--small" onClick={() => p.selectedFile !== null && openInversion({ path: p.selectedFile, role: fileType })}>
                          {RUN_INVERSION}
                        </button>
                      ) : null
                    }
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
