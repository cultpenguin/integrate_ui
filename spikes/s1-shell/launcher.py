"""THROWAWAY (Spike S1, ADR-0004): pywebview desktop launcher (Qt or GTK backend).

Starts `serve_ui.py` as a child process on a free 127.0.0.1 port, waits for /api/health, opens a
native window on the built web app and exposes `pick_folder()` to the page through the JS bridge.
Run it with an interpreter that has pywebview and the chosen toolkit (see README.md):

    # Qt backend (PySide6 + QtWebEngine, isolated venv)
    spikes/s1-shell/.venv/bin/python spikes/s1-shell/launcher.py --gui qt
    # GTK backend (system PyGObject + WebKitGTK 4.1, pywebview from an isolated --target dir)
    PYTHONPATH=spikes/s1-shell/.gtk-site /usr/bin/python3 spikes/s1-shell/launcher.py --gui gtk
    # pywebview's default engine for the OS (WebView2 on Windows, WKWebView on macOS): manual
    # checks only, the automation hooks below know Qt and GTK only
    python spikes/s1-shell/launcher.py --gui native

Measurement flags (`--auto-close`, `--pick`, `--close-mode`, `--screenshot`) exist only so that
`bench.py` can run without a human; nothing here is product code.
"""

from __future__ import annotations

import argparse
import atexit
import ctypes
import json
import os
import socket
import subprocess
import sys
import threading
import time
import urllib.request
from pathlib import Path

# Epoch seconds. bench.py sets S1_T0 just before spawning this process, so interpreter start and
# the pywebview/PySide6 imports are inside the measurement.
T0 = float(os.environ.get("S1_T0") or time.time())

import webview  # deliberately after T0

HERE = Path(__file__).resolve().parent
REPO = HERE.parents[1]
# project env: integrate_ui + integrate (the Windows path is a guess, untested)
CHILD_PYTHON = REPO / ".venv" / ("Scripts/python.exe" if os.name == "nt" else "bin/python")
CHILD_SCRIPT = HERE / "serve_ui.py"

# pywebview walks the attributes of the js_api object, so shared state lives at module level.
STATE: dict = {"marks": {}, "report": None, "picked": None, "toolkit": None}
ARGS: argparse.Namespace


def mark(name: str, epoch: float | None = None) -> None:
    STATE["marks"][name] = round((epoch if epoch is not None else time.time()) - T0, 4)


# ----- child process ---------------------------------------------------------------------------


def free_port() -> int:
    # Small race between close and the child's bind; acceptable for a spike.
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


def _die_with_parent() -> None:
    """Linux only: the kernel SIGKILLs the child when the launcher dies (even by SIGKILL)."""
    libc = ctypes.CDLL("libc.so.6", use_errno=True)
    libc.prctl(1, 9, 0, 0, 0)  # PR_SET_PDEATHSIG, SIGKILL


def start_child(port: int) -> subprocess.Popen:
    # S1_NO_PDEATHSIG=1 is a negative control: what happens to the child without the hook?
    hook = sys.platform.startswith("linux") and not os.environ.get("S1_NO_PDEATHSIG")
    return subprocess.Popen(
        [str(CHILD_PYTHON), str(CHILD_SCRIPT), "--port", str(port)],
        # No threads exist yet, so preexec_fn is safe here.
        preexec_fn=_die_with_parent if hook else None,  # noqa: PLW1509
    )


def wait_health(child: subprocess.Popen, port: int, timeout: float = 60.0) -> dict:
    url = f"http://127.0.0.1:{port}/api/health"
    deadline = time.time() + timeout
    while time.time() < deadline:
        if child.poll() is not None:
            raise RuntimeError(f"child exited early with {child.returncode}")
        try:
            with urllib.request.urlopen(url, timeout=1) as response:
                return json.load(response)
        except OSError:
            time.sleep(0.025)
    raise TimeoutError("backend did not answer /api/health")


def stop_child(child: subprocess.Popen) -> None:
    if child.poll() is None:
        child.terminate()
        try:
            child.wait(timeout=5)
        except subprocess.TimeoutExpired:
            child.kill()
            child.wait()
    mark("child_stopped")


# ----- JS bridge -------------------------------------------------------------------------------


class Api:
    """Public methods are what the page can call as `window.pywebview.api.<name>()`."""

    def pick_folder(self) -> str | None:
        result = STATE["window"].create_file_dialog(webview.FileDialog.FOLDER)
        picked = os.path.abspath(result[0]) if result else None
        STATE["picked"] = picked
        return picked

    def report(self, data: dict) -> None:
        # Called by the injected script once the page has painted and rendered the health.
        origin = data["time_origin_ms"]
        if data["fcp_ms"] is not None:  # WebKit may not expose paint timing
            mark("first_contentful_paint", (origin + data["fcp_ms"]) / 1000)
        mark("health_rendered", (origin + data["rendered_ms"]) / 1000)
        STATE["report"] = data
        threading.Thread(target=finish, daemon=True).start()


# Injected after the page's `loaded` event: adds the spike's picker UI and reports paint timing.
INJECT_JS = """
(async () => {
  const bridgeReady = () => window.pywebview && window.pywebview.api && window.pywebview.api.report;
  if (!bridgeReady()) {
    await new Promise((r) => window.addEventListener("pywebviewready", r, { once: true }));
  }
  const button = document.createElement("button");
  button.id = "s1-pick";
  button.textContent = "Pick folder (spike)";
  const output = document.createElement("output");
  output.id = "s1-path";
  button.onclick = async () => {
    const path = await window.pywebview.api.pick_folder();
    output.textContent = path === null ? "(cancelled)" : path;
  };
  document.body.append(button, output);

  const fcpEntry = () => performance.getEntriesByName("first-contentful-paint")[0];
  const fcp = await new Promise((resolve) => {
    if (fcpEntry()) return resolve(fcpEntry());
    setTimeout(() => resolve(null), 5000);  // engine without paint timing: report null
    try {
      new PerformanceObserver((list, observer) => {
        if (fcpEntry()) { observer.disconnect(); resolve(fcpEntry()); }
      }).observe({ type: "paint", buffered: true });
    } catch (error) { resolve(null); }
  });
  const statusText = () => (document.querySelector(".app-status") || {}).textContent || "";
  await new Promise((resolve) => {
    const done = () => statusText() && !statusText().startsWith("Connecting");
    if (done()) return resolve();
    const timer = setInterval(() => { if (done()) { clearInterval(timer); resolve(); } }, 10);
  });
  const gl = document.createElement("canvas").getContext("webgl2");
  const ext = gl && gl.getExtension("WEBGL_debug_renderer_info");
  window.pywebview.api.report({
    webgl2: Boolean(gl),
    gl_renderer: ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : null,
    user_agent: navigator.userAgent,
    time_origin_ms: performance.timeOrigin,
    fcp_ms: fcp ? fcp.startTime : null,
    rendered_ms: performance.now(),
    status_text: statusText(),
    href: location.href,
  });
})();
"""


# ----- toolkit helpers (only for measurement automation) ----------------------------------------


def run_in_gui(fn) -> None:
    """Run fn on the GUI toolkit's main thread (Qt event loop or GLib main loop)."""
    if ARGS.gui == "qt":
        from qtpy.QtCore import QTimer
        from qtpy.QtWidgets import QApplication

        QTimer.singleShot(0, QApplication.instance(), fn)
    else:
        from gi.repository import GLib

        GLib.idle_add(lambda: fn() and False)


def probe() -> None:
    if ARGS.gui == "qt":
        from qtpy.QtGui import QGuiApplication
        from qtpy.QtWidgets import QApplication

        windows = [w for w in QApplication.topLevelWidgets() if w.isVisible()]
        STATE["toolkit"] = {
            "gui": "qt",
            "platform": QGuiApplication.platformName(),
            "visible_toplevels": [
                {"class": type(w).__name__, "w": w.width(), "h": w.height()} for w in windows
            ],
        }
        if ARGS.screenshot and windows:
            windows[0].grab().save(ARGS.screenshot)
    else:
        from gi.repository import Gdk, Gtk, WebKit2

        windows = [w for w in Gtk.Window.list_toplevels() if w.get_visible()]
        display = Gdk.Display.get_default()
        STATE["toolkit"] = {
            "gui": "gtk",
            "platform": type(display).__name__,
            "gtk": f"{Gtk.get_major_version()}.{Gtk.get_minor_version()}.{Gtk.get_micro_version()}",
            "webkit2gtk": (
                f"{WebKit2.get_major_version()}.{WebKit2.get_minor_version()}"
                f".{WebKit2.get_micro_version()}"
            ),
            "visible_toplevels": [
                {"class": type(w).__name__, "w": w.get_size()[0], "h": w.get_size()[1]}
                for w in windows
            ],
        }
    STATE["toolkit"]["env"] = {
        k: os.environ.get(k, "")
        for k in ("XDG_SESSION_TYPE", "XDG_CURRENT_DESKTOP", "QT_QPA_PLATFORMTHEME")
    }


def accept_folder_dialog() -> None:
    """Synthetic (programmatic accept), not a human click: finish an open toolkit folder dialog."""
    if ARGS.gui == "qt":
        from qtpy.QtWidgets import QApplication, QFileDialog

        dialog = QApplication.activeModalWidget()
        STATE.setdefault("dialog_seen", []).append(type(dialog).__name__ if dialog else None)
        if isinstance(dialog, QFileDialog):
            dialog.setDirectory(ARGS.pick)
            dialog.accept()
            STATE["dialog_accepted"] = True
    else:
        from gi.repository import Gtk

        dialogs = [
            w
            for w in Gtk.Window.list_toplevels()
            if isinstance(w, Gtk.FileChooserDialog) and w.get_visible()
        ]
        STATE.setdefault("dialog_seen", []).append(type(dialogs[0]).__name__ if dialogs else None)
        if dialogs:
            # GTK applies set_current_folder asynchronously: set it on the first poll, accept on
            # a later poll once get_current_folder() reports the folder we asked for.
            dialog = dialogs[0]
            STATE["gtk_polls"] = STATE.get("gtk_polls", 0) + 1
            if dialog.get_current_folder() != ARGS.pick:
                dialog.set_current_folder(ARGS.pick)
            elif STATE["gtk_polls"] >= 3:
                dialog.response(Gtk.ResponseType.OK)
                STATE["dialog_accepted"] = True


def close_like_user() -> None:
    """Close the top-level window through the toolkit's close() (closeEvent / delete-event),
    like the title-bar X."""
    if ARGS.gui == "qt":
        from qtpy.QtWidgets import QApplication

        for widget in QApplication.topLevelWidgets():
            if widget.isVisible():
                widget.close()
    else:
        from gi.repository import Gtk

        for widget in Gtk.Window.list_toplevels():
            if widget.get_visible():
                widget.close()


def finish() -> None:
    window = STATE["window"]
    run_in_gui(probe)
    time.sleep(0.3 if ARGS.screenshot else 0.05)
    if ARGS.pick:
        window.evaluate_js('document.getElementById("s1-pick").click()')  # synthetic click
        deadline = time.time() + 10
        while time.time() < deadline and STATE["picked"] is None:
            run_in_gui(accept_folder_dialog)
            time.sleep(0.1)
        time.sleep(0.2)
        STATE["page_path_text"] = window.evaluate_js(
            'document.getElementById("s1-path").textContent'
        )
    if ARGS.close_mode == "none":
        return
    mark("closing")
    if ARGS.close_mode == "toolkit-close":
        run_in_gui(close_like_user)
    else:
        window.destroy()


# ----- main ------------------------------------------------------------------------------------


def main() -> int:
    global ARGS
    parser = argparse.ArgumentParser()
    parser.add_argument("--gui", choices=["qt", "gtk", "native"], default="qt")
    parser.add_argument("--auto-close", action="store_true", help="close once measured")
    parser.add_argument("--pick", metavar="DIR", help="synthetic folder-dialog accept for DIR")
    parser.add_argument(
        "--close-mode", choices=["destroy", "toolkit-close", "none"], default="destroy"
    )
    parser.add_argument("--screenshot", metavar="PNG")
    parser.add_argument("--result", metavar="JSON", help="write marks and report here")
    ARGS = parser.parse_args()
    if not ARGS.auto_close:
        ARGS.close_mode = "none"
    mark("imports_done")

    port = free_port()
    child = start_child(port)
    atexit.register(stop_child, child)
    mark("child_spawned")
    exit_code = 0
    try:
        health = wait_health(child, port)
        mark("backend_healthy")
        window = webview.create_window(
            "INTEGRATE UI (spike S1)",
            f"http://127.0.0.1:{port}/",
            js_api=Api(),
            width=1100,
            height=720,
        )
        STATE["window"] = window

        def on_loaded() -> None:  # event handlers must return None (pywebview collects results)
            mark("loaded_event")
            window.evaluate_js(INJECT_JS)

        window.events.loaded += on_loaded
        window.events.closed += lambda: mark("window_closed")
        mark("window_created")
        webview.start(
            lambda: mark("gui_loop_started"), gui=None if ARGS.gui == "native" else ARGS.gui
        )
        mark("webview_returned")
        STATE["health"] = health
    except Exception as error:  # noqa: BLE001  (spike: report and fall through to cleanup)
        STATE["error"] = repr(error)
        exit_code = 1
    finally:
        stop_child(child)
    if ARGS.result:
        STATE.pop("window", None)
        Path(ARGS.result).write_text(json.dumps(STATE, indent=2, default=str))
    return exit_code


if __name__ == "__main__":
    sys.exit(main())
