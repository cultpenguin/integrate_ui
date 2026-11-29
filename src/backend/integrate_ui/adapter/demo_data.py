"""The demo data set (owner decision 2026-11-28): three DAUGAARD files fetched through the library's `get_case_data`.

When the app starts without a folder, or with one that has no POSTERIOR, the UI offers to download a ready DATA,
PRIOR (with forward data) and POSTERIOR so that every view works at once. The files come from the library's own
case-data download (`ig.get_case_data(case='DAUGAARD', filelist=['UI/<name>'], showInfo=-1)`, one call per file,
AGENT.md rule 1): never a private HTTP client. The files sit in the remote sub-folder `UI` of the case
(`<share>/DAUGAARD/UI/<name>`); locally they keep their plain name.

- `DEMO_CASES`: the files of each case (role, name, size in bytes, measured from ERDA's `Content-Length`);
  `DEMO_REMOTE_FOLDERS`: the remote sub-folder of a case's files (the `filelist` entry is `<folder>/<name>`).
- `resolve_target`: the folder a `demo_download` job writes into. With a project open it is project-relative (the
  project path rules, plus: no symlink anywhere on the path below the root, no `.integrate-ui*` segment); without
  one it is absolute and allowed only on a loopback bind (the same switch as `GET /api/fs/dirs`).
- `plan_download`: what is still to download (a file already in the target with the expected size is skipped), the
  free disk at the nearest existing folder and the refusal when it is less than the bytes needed plus 10 %.
- `run_download` (in the job worker, `query_worker.py`): per file, the library downloads into
  `<target>/.integrate-ui-download/` (its working directory), the file is checked (HDF5 signature at offset 0,
  the expected size) and moved into `<target>` with `os.replace`; an invalid or partial file is deleted, never
  moved. A leftover temporary folder is deleted at the start of every run; the folder is removed at the end (the
  registry also removes it after a cancelled or failed run).

Library facts this relies on (`integrate_io.get_case_data`, `download_file`): it fetches `<share>/<case>/<entry>`
for each `filelist` entry (so `case` stays the known case name and the sub-folder goes into the entry: an unknown
case clears the list), saves the file under the URL's basename in the current working directory (the plain name,
without the sub-folder), skips a file that exists there (so a partial file would be skipped later: hence the temporary folder),
returns `''` for a file it could not get, and holds the whole file in memory before writing it (`requests.get`
without streaming; joining the body can briefly need about twice the file).

No absolute path ever leaves this module in an error message. `integrate` is imported by the worker only.
"""

import os
import shutil
import stat
from dataclasses import dataclass
from pathlib import Path, PurePath
from typing import Any, Literal

from integrate_ui.adapter.library_calls import LibraryCall
from integrate_ui.project.paths import (
    MAX_PATH_CHARS,
    InvalidProjectPath,
    resolve_inside,
    validate_relative_path,
)

Role = Literal["DATA", "PRIOR", "POST"]


@dataclass(frozen=True)
class DemoFile:
    role: Role
    name: str
    bytes: int


DAUGAARD_DATA = "DAUGAARD_AVG.h5"
DAUGAARD_PRIOR = "prior_detailed_general_N2000000_dmax90_TX07_20231016_2x4_RC20-33_Nh280_Nf12.h5"
DAUGAARD_POST = (
    "POST_DAUGAARD_AVG_prior_detailed_general_N2000000_dmax90_TX07_20231016_2x4_RC20-33_Nh280_Nf12"
    "_Nu2000000_aT1.h5"
)
# sizes measured from ERDA's Content-Length on 2026-11-29 (the gzip-compressed files of `DAUGAARD/UI/`); a
# downloaded file of another size is refused
DEMO_CASES: dict[str, tuple[DemoFile, ...]] = {
    "DAUGAARD": (
        DemoFile("DATA", DAUGAARD_DATA, 7_880_648),
        DemoFile("PRIOR", DAUGAARD_PRIOR, 809_674_515),
        DemoFile("POST", DAUGAARD_POST, 31_586_579),
    ),
}
# the remote sub-folder of a case's files: `<share>/<case>/<folder>/<name>` (none: `<share>/<case>/<name>`)
DEMO_REMOTE_FOLDERS: dict[str, str] = {"DAUGAARD": "UI"}
DemoCase = Literal["DAUGAARD"]
DEMO_SOURCE = "ERDA (anon.erda.au.dk)"
DEFAULT_FOLDER = "DAUGAARD"  # the project-relative default the UI sends with a project open
DEFAULT_HOME_FOLDER = ("integrate_demo", "DAUGAARD")  # under the home folder, without a project
TEMP_FOLDER = ".integrate-ui-download"
RESERVED_PREFIX = ".integrate-ui"
HDF5_SIGNATURE = b"\x89HDF\r\n\x1a\n"
DISK_MARGIN = 0.10  # refuse when the free disk is less than the bytes needed plus this share
# a range for the estimate, not a promise: from a fast connection down to a slow one
FAST_BYTES_PER_SECOND = 50e6
SLOW_BYTES_PER_SECOND = 2e6
# about 0.85 GB in all: ~7 min at the slow rate; 4 h still allows ~60 kB/s, yet ends a stalled connection the same day
DEFAULT_TIMEOUT_SECONDS = 4 * 3600.0
MEMORY_FACTOR = 2  # `requests` joins the body's chunks: about twice the file at the peak
NETWORK_ENVIRONMENT = (
    "HTTPS_PROXY",
    "HTTP_PROXY",
    "NO_PROXY",
    "ALL_PROXY",
    "https_proxy",
    "http_proxy",
    "no_proxy",
    "all_proxy",
    "SSL_CERT_FILE",
    "SSL_CERT_DIR",
    "REQUESTS_CA_BUNDLE",
    "CURL_CA_BUNDLE",
)


class DownloadFolderRefused(Exception):
    """An absolute download folder on a server that is not bound to loopback (no folder browsing)."""


class DownloadRunning(Exception):
    """Another download into the same folder is queued, running or still cleaning up."""


class DownloadFailed(Exception):
    """A clear reason a file of the demo could not be had (no path in the text)."""


def demo_files(case: str) -> tuple[DemoFile, ...]:
    return DEMO_CASES[case]


def remote_entry(case: str, name: str) -> str:
    """The library's `filelist` entry of one file: `<remote folder>/<name>` (the library saves it as `name`)."""
    folder = DEMO_REMOTE_FOLDERS.get(case)
    return f"{folder}/{name}" if folder else name


def local_name(entry: str) -> str:
    """The name the library saves a `filelist` entry under (its basename, as `get_case_data` answers it)."""
    return entry.replace("\\", "/").split("/")[-1]


def download_call(case: str, name: str) -> LibraryCall:
    """THE library call of one file (shown by "Show Python" and run by the worker)."""
    return LibraryCall(
        "get_case_data",
        (),
        (("case", case), ("filelist", [remote_entry(case, name)]), ("showInfo", -1)),
    )


def download_timeout() -> float:
    """`INTEGRATE_UI_DOWNLOAD_TIMEOUT` seconds (default 4 h): generous for the 809.7 MB PRIOR on a slow line."""
    try:
        value = float(os.environ["INTEGRATE_UI_DOWNLOAD_TIMEOUT"])
        return value if value > 0 else DEFAULT_TIMEOUT_SECONDS
    except (KeyError, ValueError):
        return DEFAULT_TIMEOUT_SECONDS


def default_home_folder() -> str:
    """`~/integrate_demo/DAUGAARD`, expanded (only ever sent to a loopback client)."""
    return str(Path.home().joinpath(*DEFAULT_HOME_FOLDER))


def size_text(n: int) -> str:
    """Decimal units, as a download dialog shows them: `7.9 MB`, `809.7 MB`, `1.62 GB`."""
    if n >= 1e9:
        return f"{n / 1e9:.2f} GB"
    if n >= 1e6:
        return f"{n / 1e6:.1f} MB"
    if n >= 1e3:
        return f"{n / 1e3:.0f} kB"
    return f"{n} B"


# -- the target folder ---------------------------------------------------------------------------------------


@dataclass(frozen=True)
class DownloadTarget:
    path: Path  # absolute; inside the project: the lexical join below the real root (no symlink on it)
    shown: str  # what the result calls it: the project-relative `/` path, or the absolute folder the client sent
    in_project: bool


def _check_chain(root: Path, segments: list[str]) -> None:
    """No symlink on the path below `root`, and every existing component a directory."""
    current = root
    for segment in segments:
        current = current / segment
        try:
            info = os.lstat(current)
        except FileNotFoundError:
            return
        except OSError:
            raise InvalidProjectPath("the folder cannot be used") from None
        if stat.S_ISLNK(info.st_mode):
            raise InvalidProjectPath("symbolic links are not followed")
        if not stat.S_ISDIR(info.st_mode):
            raise InvalidProjectPath("not a directory")


def resolve_target(
    folder: str, project_root: Path | None, absolute_allowed: bool
) -> DownloadTarget:
    """The folder of a `demo_download` (nothing is created). `InvalidProjectPath` for a malformed or unusable folder,
    `DownloadFolderRefused` for an absolute folder when `absolute_allowed` is off (not a loopback bind)."""
    if project_root is not None:
        segments = validate_relative_path(folder)
        if any(s.startswith(RESERVED_PREFIX) for s in segments):
            raise InvalidProjectPath("a reserved folder name")
        resolve_inside(project_root, folder)  # containment (PathOutsideProject)
        _check_chain(project_root, segments)
        return DownloadTarget(project_root.joinpath(*segments), "/".join(segments), True)
    if not absolute_allowed:
        raise DownloadFolderRefused("absolute folders need a loopback bind")
    if not folder or len(folder) > MAX_PATH_CHARS or "\x00" in folder:
        raise InvalidProjectPath("the folder is empty, too long or contains NUL")
    if not os.path.isabs(folder):
        raise InvalidProjectPath("the folder must be absolute without an open project")
    parts = PurePath(folder).parts
    if ".." in parts or any(p.startswith(RESERVED_PREFIX) for p in parts):
        raise InvalidProjectPath("'..' is not accepted")
    try:
        real = Path(folder).resolve(strict=False)
    except (OSError, RuntimeError, ValueError):
        raise InvalidProjectPath("the folder cannot be resolved") from None
    if real.parent == real:
        raise InvalidProjectPath("not a file system root")
    nearest = nearest_existing(real)
    if nearest is None or not nearest.is_dir():
        raise InvalidProjectPath("not a directory")
    return DownloadTarget(real, folder, False)


def nearest_existing(path: Path) -> Path | None:
    """`path` or its nearest existing ancestor."""
    current = path
    while True:
        if os.path.lexists(current):
            return current
        if current.parent == current:
            return None
        current = current.parent


# -- the plan ------------------------------------------------------------------------------------------------


def is_complete(path: Path, expected: int) -> bool:
    """A regular file (not a symlink) of the expected size."""
    try:
        info = os.lstat(path)
    except OSError:
        return False
    return stat.S_ISREG(info.st_mode) and info.st_size == expected


@dataclass(frozen=True)
class FilePlan:
    file: DemoFile
    present: bool


@dataclass(frozen=True)
class DownloadPlan:
    case: str
    files: tuple[FilePlan, ...]
    free_disk_bytes: int | None

    @property
    def total_bytes(self) -> int:
        return sum(f.file.bytes for f in self.files)

    @property
    def download_bytes(self) -> int:
        return sum(f.file.bytes for f in self.files if not f.present)

    @property
    def needed_disk_bytes(self) -> int:
        return int(self.download_bytes * (1 + DISK_MARGIN))

    @property
    def largest_file_bytes(self) -> int:
        return max((f.file.bytes for f in self.files if not f.present), default=0)

    @property
    def refused(self) -> Literal["disk"] | None:
        free = self.free_disk_bytes
        too_small = free is not None and free < self.needed_disk_bytes
        return "disk" if self.download_bytes and too_small else None

    @property
    def seconds(self) -> tuple[float, float]:
        n = self.download_bytes
        return n / FAST_BYTES_PER_SECOND, n / SLOW_BYTES_PER_SECOND


def plan_download(case: str, target: Path) -> DownloadPlan:
    """What a download into `target` needs: the files still missing and the free disk where they go."""
    files = tuple(FilePlan(f, is_complete(target / f.name, f.bytes)) for f in demo_files(case))
    free: int | None = None
    nearest = nearest_existing(target)
    if nearest is not None:
        try:
            free = shutil.disk_usage(nearest).free
        except OSError:
            free = None
    return DownloadPlan(case, files, free)


def download_note(plan: DownloadPlan) -> str:
    """One sentence for the dialog: disk and memory, in the units it shows."""
    if not plan.download_bytes:
        return "All files of the demo are already in the folder: nothing to download."
    largest = plan.largest_file_bytes
    return (
        f"Needs about {size_text(plan.download_bytes)} of disk. The library holds a file in memory while it "
        f"downloads it: up to {size_text(largest)} of RAM (briefly about {size_text(largest * MEMORY_FACTOR)})."
    )


# -- the worker ----------------------------------------------------------------------------------------------


def remove_temp(target: Path) -> None:
    """Remove `<target>/.integrate-ui-download` (a symlink or file of that name is unlinked, never followed)."""
    temp = target / TEMP_FOLDER
    try:
        info = os.lstat(temp)
    except OSError:
        return
    if stat.S_ISDIR(info.st_mode):
        shutil.rmtree(temp, ignore_errors=True)
    else:
        try:
            os.unlink(temp)
        except OSError:
            pass


def _valid(path: Path, expected: int) -> str | None:
    """None when `path` is a regular file of `expected` bytes that starts with the HDF5 signature; else why not."""
    try:
        info = os.lstat(path)
    except OSError:
        return "was not written"
    if not stat.S_ISREG(info.st_mode):
        return "is not a regular file"
    if info.st_size != expected:
        return f"has {info.st_size} bytes, expected {expected}"
    try:
        with open(path, "rb") as handle:
            head = handle.read(len(HDF5_SIGNATURE))
    except OSError:
        return "cannot be read"
    if head != HDF5_SIGNATURE:
        return "is not an HDF5 file"
    return None


def run_download(
    work: Path,
    target: Path,
    case: str,
    module: Any,
    progress: Any,
    call: Any = None,
) -> list[dict[str, Any]]:
    """Download the missing files of `case` into `target` (see the module docstring); the rows of the result.

    `module` holds `get_case_data` (the library); `progress(done, total, label)` reports; `call(library_call,
    module, data)` runs a library call (the worker's, which turns a library exception into its failure); the
    working directory is `work` again on return. Raises `DownloadFailed` with a reason that names the file.
    """
    run = call if call is not None else (lambda c, m, d: c.run(m, d))
    files = demo_files(case)
    total = len(files)
    target.mkdir(parents=True, exist_ok=True)
    remove_temp(target)
    temp = target / TEMP_FOLDER
    temp.mkdir()
    rows: list[dict[str, Any]] = []
    try:
        for i, f in enumerate(files):
            final = target / f.name
            if is_complete(final, f.bytes):
                rows.append({"role": f.role, "name": f.name, "bytes": f.bytes, "skipped": True})
                progress(i + 1, total, f"{f.name} is already there")
                continue
            progress(
                i, total, f"Downloading {f.name} ({size_text(f.bytes)}), file {i + 1} of {total}"
            )
            os.chdir(temp)
            try:
                answer = run(download_call(case, f.name), module, {})
            finally:
                os.chdir(work)
            # the library answers `''` for a file it could not get (and writes nothing); it saves the file under its
            # plain name (the basename of `<remote folder>/<name>`), so the check and the move use `f.name`
            refused = isinstance(answer, list) and len(answer) == 1 and answer[0] == ""
            downloaded = temp / f.name
            if refused or not os.path.lexists(downloaded):
                _discard(downloaded)
                raise DownloadFailed(
                    f"{f.name} could not be downloaded (no connection to {DEMO_SOURCE}, "
                    "or the file is not on the server)"
                )
            why = _valid(downloaded, f.bytes)
            if why is not None:
                _discard(downloaded)
                raise DownloadFailed(f"the downloaded {f.name} {why}; it was deleted")
            os.replace(downloaded, final)
            rows.append({"role": f.role, "name": f.name, "bytes": f.bytes, "skipped": False})
            progress(i + 1, total, f"{f.name} downloaded")
    finally:
        os.chdir(work)
        remove_temp(target)
    return rows


def _discard(path: Path) -> None:
    try:
        os.unlink(path)
    except OSError:
        pass
