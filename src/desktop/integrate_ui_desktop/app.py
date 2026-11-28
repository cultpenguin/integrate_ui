"""The desktop window (ADR-0017): the ONE web UI in a Qt WebEngine window, no browser.

`integrate-ui-desktop [PROJECT_DIR]` starts the backend as a child process (`integrate-ui serve --port 0`, loopback
only), reads the port it prints, waits for `/api/health` and shows the UI. Closing the window ends the backend; on
Linux the backend also ends when this process is killed (`PR_SET_PDEATHSIG`). Downloads of the page (Export JSON or
Markdown, the 3D `.vtu`) go through a native save dialog, and the 3D view's "Full screen" fills the screen.

Rule 3 (AGENT.md): this package never imports `integrate` (nor the backend); it talks to the backend over HTTP.
Needs the extra `desktop` (`uv sync --extra desktop`: PySide6 with Qt WebEngine).
"""

import argparse
import os
import re
import subprocess
import sys
import threading
import time
import urllib.request
from pathlib import Path

SERVING = re.compile(r"integrate-ui serving on (http://127\.0\.0\.1:\d+)")
START_TIMEOUT = 60.0  # seconds for the backend to print its URL and answer /api/health
TITLE = "INTEGRATE UI"
RESOURCES = Path(__file__).resolve().parent / "resources"
ICON = RESOURCES / "integrate-logo.png"  # window and taskbar icon (resources/README.md)
# Windows groups taskbar buttons by this id; without it the button shows pythonw.exe's icon, not ours
APP_USER_MODEL_ID = "INTEGRATE.IntegrateUI"


# Linux: the backend gets SIGTERM when this process dies, however it dies (PR_SET_PDEATHSIG, kept across exec). Set
# in the child itself before it becomes the backend: a `preexec_fn` is unsafe once Qt has started its threads.
_DIE_WITH_PARENT = (
    "import ctypes, os, signal, sys; "
    "ctypes.CDLL('libc.so.6', use_errno=True).prctl(1, signal.SIGTERM); "
    "os.execv(sys.executable, [sys.executable, '-m', 'integrate_ui', *sys.argv[1:]])"
)


def _windows_job() -> int | None:
    """Windows: a job object that kills every process in it when its last handle closes (this process ending in
    any way, a crash or Task Manager included). The backend is put in it; its workers inherit it."""
    if sys.platform != "win32":
        return None
    import ctypes
    from ctypes import wintypes

    class BasicLimits(ctypes.Structure):
        _fields_ = [
            ("PerProcessUserTimeLimit", ctypes.c_int64),
            ("PerJobUserTimeLimit", ctypes.c_int64),
            ("LimitFlags", wintypes.DWORD),
            ("MinimumWorkingSetSize", ctypes.c_size_t),
            ("MaximumWorkingSetSize", ctypes.c_size_t),
            ("ActiveProcessLimit", wintypes.DWORD),
            ("Affinity", ctypes.c_size_t),
            ("PriorityClass", wintypes.DWORD),
            ("SchedulingClass", wintypes.DWORD),
        ]

    class IoCounters(ctypes.Structure):
        _fields_ = [(name, ctypes.c_uint64) for name in ("r", "w", "o", "rb", "wb", "ob")]

    class ExtendedLimits(ctypes.Structure):
        _fields_ = [
            ("BasicLimitInformation", BasicLimits),
            ("IoInfo", IoCounters),
            ("ProcessMemoryLimit", ctypes.c_size_t),
            ("JobMemoryLimit", ctypes.c_size_t),
            ("PeakProcessMemoryUsed", ctypes.c_size_t),
            ("PeakJobMemoryUsed", ctypes.c_size_t),
        ]

    kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
    kernel32.CreateJobObjectW.restype = wintypes.HANDLE
    job = kernel32.CreateJobObjectW(None, None)
    if not job:
        return None
    limits = ExtendedLimits()
    limits.BasicLimitInformation.LimitFlags = 0x2000  # JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
    ok = kernel32.SetInformationJobObject(
        job, 9, ctypes.byref(limits), ctypes.sizeof(limits)
    )  # Extended info
    return int(job) if ok else None


def _join_job(job: int | None, process: subprocess.Popen[str]) -> None:
    if job is None:
        return
    import ctypes

    kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
    kernel32.AssignProcessToJobObject(ctypes.c_void_p(job), ctypes.c_void_p(int(process._handle)))  # type: ignore[attr-defined]


_JOB: int | None = None  # kept open for the life of this process (closing it would end the backend)


def start_backend(project_dir: str | None, read_only: bool) -> tuple[subprocess.Popen[str], str]:
    """Start `integrate-ui serve` on a free loopback port; return the process and its URL (RuntimeError on failure)."""
    launch = (
        ["-c", _DIE_WITH_PARENT] if sys.platform.startswith("linux") else ["-m", "integrate_ui"]
    )
    argv = [sys.executable, *launch, "serve", "--host", "127.0.0.1", "--port", "0"]
    if read_only:
        argv.append("--read-only")
    if project_dir is not None:
        argv.append(project_dir)
    process = subprocess.Popen(
        argv,
        stdin=subprocess.DEVNULL,
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        text=True,
        bufsize=1,
    )
    global _JOB
    if _JOB is None:
        _JOB = _windows_job()
    _join_job(_JOB, process)
    found: list[str] = []
    lines: list[str] = []

    def read() -> None:
        assert process.stdout is not None
        try:
            for line in process.stdout:  # keeps draining the pipe for the backend's whole life
                if not found:
                    lines.append(line.rstrip())
                    match = SERVING.search(line)
                    if match:
                        found.append(match.group(1))
        except (OSError, ValueError):  # the pipe was closed by stop_backend
            pass

    threading.Thread(target=read, daemon=True).start()
    deadline = time.monotonic() + START_TIMEOUT
    while not found:
        if process.poll() is not None or time.monotonic() > deadline:
            stop_backend(process)
            raise RuntimeError("the backend did not start:\n" + "\n".join(lines[-10:]))
        time.sleep(0.05)
    url = found[0]
    while True:
        try:
            with urllib.request.urlopen(f"{url}/api/health", timeout=2) as response:
                if response.status == 200:
                    return process, url
        except OSError:
            pass
        if process.poll() is not None or time.monotonic() > deadline:
            stop_backend(process)
            raise RuntimeError("the backend does not answer")
        time.sleep(0.1)


def stop_backend(process: subprocess.Popen[str]) -> None:
    if process.poll() is None:
        process.terminate()
        try:
            process.wait(5)
        except subprocess.TimeoutExpired:
            process.kill()
            process.wait(5)
    if process.stdout is not None:
        process.stdout.close()


def _set_app_user_model_id() -> None:
    """Windows: our own taskbar identity (call before the QApplication exists). Best effort, never fatal."""
    if sys.platform != "win32":
        return
    try:
        import ctypes

        ctypes.windll.shell32.SetCurrentProcessExplicitAppUserModelID(APP_USER_MODEL_ID)  # type: ignore[attr-defined]
    except (AttributeError, OSError):
        pass


def _set_icon(app) -> None:
    """The INTEGRATE logo as the application (and so window) icon; a missing file leaves Qt's default."""
    if not ICON.is_file():
        return
    from PySide6.QtGui import QIcon

    app.setWindowIcon(QIcon(str(ICON)))


def _window(url: str):
    from PySide6.QtCore import QUrl
    from PySide6.QtWebEngineCore import QWebEngineDownloadRequest, QWebEngineSettings
    from PySide6.QtWebEngineWidgets import QWebEngineView
    from PySide6.QtWidgets import QFileDialog, QMainWindow

    window = QMainWindow()
    window.setWindowTitle(TITLE)
    view = QWebEngineView(window)
    settings = view.settings()
    settings.setAttribute(QWebEngineSettings.WebAttribute.FullScreenSupportEnabled, True)
    settings.setAttribute(QWebEngineSettings.WebAttribute.WebGLEnabled, True)
    page = view.page()

    def on_download(download: QWebEngineDownloadRequest) -> None:
        start = str(Path.home() / download.downloadFileName())
        path, _ = QFileDialog.getSaveFileName(window, "Save", start)
        if not path:
            download.cancel()
            return
        download.setDownloadDirectory(str(Path(path).parent))
        download.setDownloadFileName(Path(path).name)
        download.accept()

    page.profile().downloadRequested.connect(on_download)

    def on_full_screen(request) -> None:
        request.accept()
        if request.toggleOn():
            window.showFullScreen()
        else:
            window.showNormal()

    page.fullScreenRequested.connect(on_full_screen)
    view.titleChanged.connect(lambda t: window.setWindowTitle(t or TITLE))
    window.setCentralWidget(view)
    view.load(QUrl(url))
    window.resize(1500, 1000)
    return window


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        prog="integrate-ui-desktop", description=__doc__.split("\n\n")[0]
    )
    parser.add_argument(
        "project_dir", nargs="?", help="folder to open (default: choose it in the window)"
    )
    parser.add_argument(
        "--read-only", action="store_true", help="never write into the project folder"
    )
    args = parser.parse_args(argv)
    try:
        from PySide6.QtWidgets import QApplication, QMessageBox
    except ImportError:
        print("integrate-ui-desktop needs PySide6: uv sync --extra desktop", file=sys.stderr)
        return 2
    # Qt WebEngine must be imported before the application exists
    import PySide6.QtWebEngineWidgets  # noqa: F401 - must be imported before the QApplication exists

    _set_app_user_model_id()
    app = QApplication(sys.argv[:1])
    app.setApplicationName(TITLE)
    _set_icon(app)
    project = None if args.project_dir is None else os.path.abspath(args.project_dir)
    try:
        process, url = start_backend(project, args.read_only)
    except RuntimeError as error:
        QMessageBox.critical(None, TITLE, str(error))
        return 1
    try:
        window = _window(url)
        window.show()
        return app.exec()
    finally:
        stop_backend(process)


if __name__ == "__main__":
    sys.exit(main())
