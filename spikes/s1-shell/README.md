# Spike S1: desktop shell (throwaway)

Evidence for `docs/decisions/ADR-0004-desktop-shell.md`. Not product code; exempt from the
`integrate` import boundary check. Delete or ignore after the ADR is accepted.

- `serve_ui.py` child process: `create_app()` plus `src/web/dist` mounted at `/` (same origin).
- `launcher.py` pywebview window on that server, JS-callable `pick_folder()`, measurement hooks.
- `bench.py` runs the launcher N times and records marks, orphan checks and kill tests.

## Environments (nothing outside this directory is touched, no sudo)

```bash
npm --prefix src/web run build                       # produces src/web/dist; uv sync gives the child's venv
# Qt backend: isolated, git-ignored venv, 679 MB. Composition as measured (pip list):
#   pywebview 6.2.1, PySide6 6.12.0 (+ addons, essentials), pyside6-webengine 6.12.0.140, qtpy 2.4.3
# GTK backend: system PyGObject + WebKitGTK 4.1 (gir1.2-webkit2-4.1); pywebview only, 2.4 MB
uv pip install --python /usr/bin/python3 --target spikes/s1-shell/.gtk-site pywebview==6.2.1
```

## Run

```bash
spikes/s1-shell/.venv/bin/python spikes/s1-shell/launcher.py --gui qt
PYTHONPATH=spikes/s1-shell/.gtk-site /usr/bin/python3 spikes/s1-shell/launcher.py --gui gtk
# click "Pick folder (spike)": the chosen absolute path appears under the button
spikes/s1-shell/.venv/bin/python spikes/s1-shell/bench.py --gui qt  --out qt.json
/usr/bin/python3 spikes/s1-shell/bench.py --gui gtk --out gtk.json
```

`bench.py` opens and closes real windows on the current desktop (about 8 s per kill test).
