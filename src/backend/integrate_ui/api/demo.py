"""`GET /api/demo`: the demo data sets the UI can offer to download (owner decision 2026-11-28).

Read-only: the cases, their files (role, name, size) and where they come from, plus `default_folder`, the absolute
`~/integrate_demo/DAUGAARD` (expanded) the UI proposes when no project is open. Like `GET /api/fs/dirs`, that one
absolute path is only sent on a loopback bind (`browse_filesystem`); otherwise it is null. The download itself is a
`demo_download` job (`api/jobs.py`). This module never imports `integrate`.
"""

from fastapi import APIRouter, Request, Response
from pydantic import BaseModel, Field

from integrate_ui.adapter import demo_data
from integrate_ui.jobs.models import DemoCaseName, DemoFileInfo


class DemoCase(BaseModel):
    case: DemoCaseName
    files: list[DemoFileInfo]
    total_bytes: int
    source: str = Field(description="Where the files come from: `ERDA (anon.erda.au.dk)`.")


class DemoInfo(BaseModel):
    cases: list[DemoCase]
    default_folder: str | None = Field(
        description="Without a project: the proposed absolute folder (`~/integrate_demo/DAUGAARD`, expanded). "
        "Null when the server is not bound to loopback (an absolute folder is refused there)."
    )
    project_default_folder: str = Field(
        description="With a project open: the proposed project-relative folder (`DAUGAARD`)."
    )
    download_enabled: bool = Field(
        description="Jobs are on and writes are allowed (not `--read-only`): a `demo_download` can start."
    )


router = APIRouter(prefix="/demo", tags=["demo"])


@router.get("", response_model=DemoInfo)
def demo_info(request: Request, response: Response) -> DemoInfo:
    """The demo data sets: per case the three files (DATA, PRIOR with forward data, POSTERIOR) and their sizes."""
    response.headers["Cache-Control"] = "no-store"
    cases = [
        DemoCase(
            case=case,  # type: ignore[arg-type]
            files=[DemoFileInfo(role=f.role, name=f.name, bytes=f.bytes) for f in files],
            total_bytes=sum(f.bytes for f in files),
            source=demo_data.DEMO_SOURCE,
        )
        for case, files in demo_data.DEMO_CASES.items()
    ]
    state = request.app.state
    return DemoInfo(
        cases=cases,
        default_folder=demo_data.default_home_folder() if state.browse_filesystem else None,
        project_default_folder=demo_data.DEFAULT_FOLDER,
        download_enabled=bool(state.enable_jobs and state.writes_enabled),
    )
