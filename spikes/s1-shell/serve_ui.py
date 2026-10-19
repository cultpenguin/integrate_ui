"""THROWAWAY (Spike S1, ADR-0004): serve the API and the built web app from one origin.

`integrate-ui serve` does not serve the built web app yet (AGENT.md section 8 says it will). This
spike-local child builds on `create_app()` and mounts `src/web/dist` at "/" so that `/` and
`/api/health` are same-origin. Binds 127.0.0.1 only. Run with the project environment:

    .venv/bin/python spikes/s1-shell/serve_ui.py --port 8123
"""

import argparse
from pathlib import Path

import uvicorn
from fastapi.staticfiles import StaticFiles
from integrate_ui.api.app import create_app

DIST = Path(__file__).resolve().parents[2] / "src" / "web" / "dist"


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--port", type=int, required=True)
    args = parser.parse_args()
    app = create_app()
    # Mounted after the API router, so /api/* keeps priority over the static catch-all.
    app.mount("/", StaticFiles(directory=DIST, html=True), name="web")
    uvicorn.run(app, host="127.0.0.1", port=args.port, log_level="warning")


if __name__ == "__main__":
    main()
