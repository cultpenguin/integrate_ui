"""`GET /api/fs/dirs`: the sub-folders of a local directory, for the UI's in-page folder browser.

This is the ONE deliberate exception to "no response carries an absolute path": it returns the directory the
user is browsing (`path`, `parent`, `places`), and only that. It lists directory names and nothing else (no files,
sizes or times). It exists only on a loopback bind: with `integrate-ui serve --allow-network` on a non-loopback
host the app is built with `browse_filesystem=False` and every request answers the constant `404 not found`.
Error bodies are constant and never contain a path. The host allow-list, JSON-only and security-header
middlewares cover it like every `/api` route. This module never imports `integrate`.
"""

import logging
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from pydantic import BaseModel

from integrate_ui.api.schemas import ErrorDetail
from integrate_ui.project.browse import (
    InvalidBrowsePath,
    list_directories,
)

log = logging.getLogger("integrate_ui.api")


class DirEntry(BaseModel):
    name: str


class Place(BaseModel):
    name: str
    path: str


class DirListing(BaseModel):
    """The directory being browsed (real, absolute), its parent (`None` at a root), its sub-folders and shortcuts."""

    path: str
    parent: str | None
    entries: list[DirEntry]
    truncated: bool
    places: list[Place]


def _require_enabled(request: Request) -> None:
    if not request.app.state.browse_filesystem:
        raise HTTPException(status_code=404, detail="not found")


def _error(status: int, description: str) -> dict[int | str, dict[str, object]]:
    return {status: {"model": ErrorDetail, "description": description}}


router = APIRouter(
    prefix="/fs",
    tags=["fs"],
    dependencies=[Depends(_require_enabled)],
    responses={
        **_error(400, "Relative, too long, containing NUL, or not a directory."),
        **_error(403, "The operating system denied access."),
        **_error(404, "No such directory, or folder browsing is off (non-loopback bind)."),
        **_error(422, "Malformed request (constant body)."),
        **_error(500, "Unexpected server error (constant body; the detail is in the server log)."),
    },
)


@router.get("/dirs", response_model=DirListing)
def fs_dirs(
    path: Annotated[
        str,
        Query(description="An absolute directory; empty or missing means the home folder."),
    ] = "",
    hidden: Annotated[bool, Query(description="Also list names starting with a dot.")] = False,
) -> DirListing:
    """Sub-directories of `path` by name, sorted case-insensitively, at most 2000 (`truncated` beyond).

    Symlinks to directories are listed. Unreadable entries and names that are not valid UTF-8 are skipped.
    `path` is resolved (`..`, symlinks) and the real directory is returned. Only on a loopback bind.
    """
    try:
        listing = list_directories(path, hidden)
    except InvalidBrowsePath:
        raise HTTPException(status_code=400, detail="invalid path") from None
    except FileNotFoundError:
        raise HTTPException(status_code=404, detail="not found") from None
    except PermissionError:
        raise HTTPException(status_code=403, detail="permission denied") from None
    except OSError as exc:
        if exc.errno in (20,):  # ENOTDIR: raced into a file
            raise HTTPException(status_code=400, detail="invalid path") from None
        log.error("unexpected error listing a folder: %s", type(exc).__name__)  # no path in the log
        raise HTTPException(status_code=500, detail="internal error") from None
    return DirListing(
        path=listing.path,
        parent=listing.parent,
        entries=[DirEntry(name=name) for name in listing.names],
        truncated=listing.truncated,
        places=[Place(name=name, path=place) for name, place in listing.places],
    )
