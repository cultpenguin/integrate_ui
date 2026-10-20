# ADR-0004: Desktop shell

## Context

AGENT.md section 1 has one TypeScript UI with two shells, web and desktop, and `src/desktop/` is
"a native shell around the same UI". Phase 0 spike S1 (`spikes/s1-shell/`, throwaway, not product
code) compared how to wrap that UI: `pywebview` with the Python backend as a child process, `Tauri 2`
with the Python backend as a sidecar, or no shell at all (backend plus the user's browser).

What was run. The spike-local `serve_ui.py` mounts the built web app (`src/web/dist`) on the
backend's `create_app()` so that `/` and `/api/health` share one origin, because `integrate-ui serve`
does not serve the web app yet. `launcher.py` starts it as a child process on a free port, opens a
pywebview window on it and exposes `pick_folder()` to the page through the JS bridge. `bench.py`
drives it without a human. Machine: Ubuntu 26.04.1, GNOME on Wayland, `pywebview` 6.2.1, backend child
on the project venv (Python 3.13). Everything below was run on this one Linux machine on 2026-10-19.

Two pywebview engines could be run without sudo or system packages (rule: install only inside
`spikes/`):

- GTK: the system already has the WebKitGTK 4.1 runtime (`gir1.2-webkit2-4.1` 2.52.6, `gir1.2-gtk-3.0`
  3.24.52, `python3-gi` 3.56.2). pkg-config finds no `gtk+-3.0` (no `-dev` packages), which is what
  blocks building PyGObject from pip or building Tauri, but the system Python 3.14.4 can already
  `import gi`. pywebview (pure Python, 2.4 MB with its three small dependencies) was installed with
  `--target` into `spikes/s1-shell/.gtk-site`. `pip install pywebview[gtk]` was not tried.
- Qt: an isolated venv with PySide6 6.12.0 and QtWebEngine (Chromium 140), 679 MB.

Decision rule, fixed before measuring: choose pywebview unless it fails the folder dialog or clean
shutdown.

Results (Linux only). "Synthetic" means the check was driven by the script, not by a person.
"NOT VERIFIED" means nobody checked it; the manual check follows the table.

| Criterion | pywebview + GTK (WebKitGTK 2.52.6) | pywebview + Qt (PySide6 6.12.0, QtWebEngine) | Tauri 2 + Python sidecar | Browser only |
|-----------|------------------------------------|----------------------------------------------|--------------------------|--------------|
| Window opens on the built web app | Observed in 7 runs: 1100x720 window, page text "integrate 1.0.0" | Observed in 7 runs: 1100x720 window, same page text; one screenshot shows the whole app | Not evaluated: needs cargo/rustc and system packages (below) | Not evaluated |
| Folder dialog returns an absolute path shown in the page | Synthetic pass: a `GtkFileChooserDialog` was accepted from inside the GLib loop, the path (with a space) came back and appeared in the page. NOT VERIFIED with a human click | Synthetic pass: a `QFileDialog` was accepted from inside the Qt loop, same result. NOT VERIFIED with a human click | Not evaluated | Not evaluated |
| No orphan process after the window closes | Observed pass: 7 closes (5 via the toolkit's `close()`, 2 via pywebview's `destroy()`, one of them after the synthetic pick), 0 leftover child, launcher or WebKit helper processes; child gone 0.17 to 0.22 s after close. Title-bar X NOT VERIFIED | Observed pass: same 7 closes, 0 leftover child, launcher or `QtWebEngineProcess` from the spike venv. Title-bar X NOT VERIFIED | Not evaluated | Not applicable |
| Launcher killed (SIGTERM, SIGKILL) | Child gone with `PR_SET_PDEATHSIG`; survives both signals without it (negative control) | Same | Not evaluated | Not applicable |
| Cold start to first contentful paint, median of 5 | 1.42 s (1.36 to 1.93) | 1.47 s (1.31 to 2.16; an earlier 5-run bench gave 1.65 s) | Not evaluated | Not evaluated |
| WebGL2 in the page | Yes. The renderer string reads "Apple GPU"; that is a fixed value WebKit reports under GTK and is not evidence of hardware acceleration | Yes, ANGLE on the AMD GPU | Not evaluated | Not evaluated |
| Install footprint here | 2.4 MB plus system packages that happen to be installed | 679 MB venv (full PySide6, not a minimal deployment) | See below | None |
| Windows and macOS | NOT VERIFIED | NOT VERIFIED | Not evaluated | Not evaluated |

Notes on the numbers. The start time is measured from just before the launcher process is spawned,
so interpreter start and imports are inside it. It is process-cold, not disk-cache-cold (the first of
the five runs is the slow one). The backend child takes a median 0.90 s from spawn to answering
`/api/health` (it imports `integrate`), which is most of the total; the window adds about 0.5 to 0.6 s.
The GTK and Qt medians differ by less than the run-to-run spread, so this spike shows no start-time
difference between the engines. The page is only the Phase 0 skeleton, so it says nothing yet about
the AGENT.md budget of 2 s on a 10^5-sounding project. Orphan checks were scoped to processes the
spike started (a PID baseline before each run), because unrelated Qt processes run on this machine.
The kill tests used the signals on the launcher while the window was open; they are not the same as
a person closing the window.

The folder dialogs observed are the toolkits' own in-process dialogs (`QFileDialog` as a Qt widget,
`GtkFileChooserDialog`), not the desktop portal dialog. Whether that is acceptable to users is not
tested.

Tauri 2 was not evaluated: `cargo` and `rustc` are absent, and the system packages it needs are
missing. Source: https://v2.tauri.app/start/prerequisites/ (fetched 2026-10-19). Debian and Ubuntu
need `libwebkit2gtk-4.1-dev build-essential curl wget file libxdo-dev libssl-dev
libayatana-appindicator3-dev librsvg2-dev`; this machine has `build-essential curl wget file` and
lacks `libwebkit2gtk-4.1-dev libxdo-dev libssl-dev libayatana-appindicator3-dev librsvg2-dev`
(`apt-get -s install` simulates 93 new packages including dependencies; the download size is not
reported by the simulation). Rust comes from `rustup` (the same page). A Python sidecar is declared
under `bundle.externalBin` as a frozen executable named with the target triple, for example
`binaries/my-sidecar-x86_64-unknown-linux-gnu`; the sidecar page mentions `pyinstaller` for Python programs
(https://v2.tauri.app/develop/sidecar/, fetched 2026-10-19). The fetched summary of that page did not
mention killing the sidecar when the app exits (the full page was not read), so the clean-shutdown criterion would need its own test. Install cost,
estimate (not measured): one `sudo apt install` of about 93 packages, a Rust toolchain, a first
from-source build of the Tauri crates, and a freeze step for the Python sidecar per OS and CPU
architecture. Budget roughly half a day to a day to reach a first measurement, and a Rust skill in a
Python and TypeScript team.

Browser only (`integrate-ui serve` plus the user's browser) stays available whatever is chosen. It
was not measured. A browser page is not handed an absolute path by a native dialog; that is how
browsers behave and it was not tested here. If it holds, a browser session needs a backend-side
folder browser to open a project.

Manual check that settles the open criteria (under 1 minute once set up, needs a desktop session).
Run it from the repository root (the folder that contains `pyproject.toml`):

```bash
uv sync && npm --prefix src/web ci && npm --prefix src/web run build   # the child runs on the project venv
uv pip install --python /usr/bin/python3 --target spikes/s1-shell/.gtk-site pywebview==6.2.1
PYTHONPATH=spikes/s1-shell/.gtk-site /usr/bin/python3 spikes/s1-shell/launcher.py --gui gtk
# click "Pick folder (spike)", pick any folder, confirm: its absolute path appears under the button
# close the window with the title-bar X, then this must print nothing:
pgrep -af '[s]erve_ui.py --port'
```

The `[s]` in the pattern keeps `pgrep` from matching its own command line. Repeat with
`spikes/s1-shell/.venv/bin/python spikes/s1-shell/launcher.py --gui qt` if the Qt fallback matters.
That venv is not created by a command in this repository: `spikes/s1-shell/README.md` lists its
composition (pywebview 6.2.1, PySide6 6.12.0, pyside6-webengine, qtpy) but not the creation commands.
On Windows and macOS: `uv sync`, `npm --prefix src/web ci`, `npm --prefix src/web run build`,
`pip install pywebview` into that environment, then `python spikes/s1-shell/launcher.py --gui native`
and the same two checks (click the folder button; close with the title-bar X). `pgrep` does not
exist there: use Task Manager (Windows) or Activity Monitor (macOS) and look for a leftover Python
process started from `serve_ui.py`. The Windows child interpreter path in `launcher.py` is an
untested guess.

## Decision

Proposed: wrap the one TypeScript UI with pywebview. The shell is a small Python program that starts
the backend as a child process on a free port, waits for `/api/health`, opens a window on that local
URL and exposes the native dialogs to the page through the JS bridge. The default engine is the
operating system's own (WebKitGTK on Linux, WebView2 on Windows, WKWebView on macOS); the Qt backend
is the optional self-contained fallback on Linux. Tauri 2 is not chosen because it was not
evaluated, not because it failed; it is revisited only if pywebview fails the manual check or a
later need (for example a signed installer story) cannot be met.

On Linux pywebview passed both criteria in the rule, one synthetically and one by programmatic
window close, so by the rule it is the choice. The rule's criteria are not verified by a person and
not verified at all on Windows and macOS, so this ADR is Proposed until that check is done.

Why GTK is the default on Linux: no measured start-time difference, and a 2.4 MB footprint. That
figure is not a like-for-like comparison: it compares pywebview alone (the system already supplies
WebKitGTK) with a 679 MB venv holding the full PySide6, which is not a minimal deployment. The
rationale also ignores a risk that was not measured: WebKitGTK and Chromium may differ for the
Tier-2 WebGL and Canvas views (see ADR-0005, which is Proposed on exactly this point). Why Qt
stays as a fallback: it ships its own Chromium, so it avoids WebKit differences and depends on no
system WebKit package. Neither engine was tested with the heavy WebGL and Canvas views.

## Consequences

- Rule 3 holds: the shell never imports `integrate`. It spawns the backend as a process, so
  `src/desktop/` imports `webview` and the standard library only. The spike code imported
  `integrate_ui` in `serve_ui.py` only because spikes are exempt.
- Layout for `src/desktop/` (desktop-dev to confirm): a Python package `integrate_ui_desktop` with the
  child-process management, the JS bridge (`pick_folder` first, then file open and save) and a
  `python -m` entry point, plus `packaging/` for installers and OS notes. `pywebview` is an optional
  dependency of the project (an extra), not of the backend.
- Follow-up for core-dev, the R31 finding: the backend must serve the built web app. `integrate-ui
  serve` does not today. The spike mounted `src/web/dist` with `StaticFiles(html=True)` after the
  API routes, so `/api/*` kept priority and the page is same-origin. `serve` should do this with the
  bundle shipped as package data, and should accept `--port 0` and print the bound port, because the
  spike's pick-a-free-port-then-bind approach has a small race.
- Child lifetime. On Linux `PR_SET_PDEATHSIG` ends the child when the launcher dies by SIGTERM or
  SIGKILL, and the negative control shows it is needed: without it the child survived both. It is
  Linux only. Windows needs a job object and macOS needs another mechanism, for example the child
  exiting when a pipe to its parent closes. None of that is tested. On Linux, `PR_SET_PDEATHSIG` is
tied to the thread that spawned the child, not to the process: if that thread exits, the child
gets the signal. Spawn the child from the main thread (as `launcher.py` does), not from a worker
thread.
- Packaging. The GTK path depends on system packages (`python3-gi`, `gir1.2-webkit2-4.1`) that a
  frozen bundle cannot carry, so Linux needs a deb, Flatpak or documented dependencies; the Qt path is
  self-contained but large and needs a licence review under AGENT.md rule 13 before it is bundled,
  which this spike did not do. Windows needs the WebView2 runtime and macOS needs PyObjC, per
  https://pywebview.flowrl.com/guide/installation.html (fetched 2026-10-19); neither was tried.
- viz-dev and qa: Tier-2 views must be benchmarked inside the real shell on WebKitGTK and WKWebView,
  not only in Chromium. Paint timing, WebGL2 and the 100 ms interaction budget are not shown by this
  spike.
- Startup. The backend is about 0.9 s of a 1.4 to 1.5 s cold start. Opening the window on a
  splash while the child boots would overlap them; not tried.
- Security, not tested: the JS bridge is callable by whatever page the window shows, so the shell
  must only load its own local origin.
- What desktop-dev should take from `spikes/s1-shell/launcher.py`: `start_child` with the
  `_die_with_parent` pre-exec hook, `wait_health`, `stop_child`, and the `Api` class (the JS bridge
  with `pick_folder`). Leave the measurement automation (`probe`, `accept_folder_dialog`,
  `close_like_user`, `finish`, the `mark` calls) behind: it is about 125 lines of spike-only code. The
  `--gui native` path starts a GLib-based `finish()` unconditionally and has not been verified.
- The spike scripts stay under `spikes/s1-shell/` as evidence and can be deleted once this ADR is
  accepted. The environments (`.venv`, `.gtk-site`) are git-ignored.

## Status

Proposed, 2026-10-19. Becomes Accepted when someone runs the manual check above on Linux and the
folder dialog returns the chosen path and no `serve_ui.py` process remains after the title-bar close.
The Windows and macOS checks can follow before the first installer, and a failure on either reopens
this decision.

## Update 2026-10-20 (token)

[ADR-0009](ADR-0009-local-server-token-and-project-root.md) (Accepted) puts a per-launch bearer token on every `/api`
call. This section only records what the shell must therefore do; Status is unchanged (Proposed).

- The shell generates its own token (`secrets.token_urlsafe(32)` or equivalent; characters `[A-Za-z0-9._~-]`, 16 to 128
  long) and passes it to the backend child as `INTEGRATE_UI_TOKEN` in the child's environment.
- It reads stdout line 1 (`integrate-ui serving on http://HOST:PORT`) for the port, as before, and opens the window at
  `http://127.0.0.1:PORT/#token=<token>`.
- It sends `Authorization: Bearer <token>` on the readiness probe of `/api/health` (an unauthenticated poll gets 401).
- It ignores stdout line 2 (`serve` prints it only when it generated the token, so a shell that supplies one never sees
  it) and the uvicorn access log, and must keep draining the child's stdout so the pipe never fills.
- It uses loopback only and never passes `--allow-network`.
