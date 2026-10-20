"""Hatch build hook: bundle the built web app into the wheel as ``integrate_ui/web_dist``.

``[tool.hatch.build.targets.wheel.force-include]`` raises ``FileNotFoundError`` when its source is missing, which
would break ``uv sync`` (editable install) and CI's backend job on any tree that has not run ``npm run build``.
This hook adds ``src/web/dist`` only when it holds an ``index.html``, and only for real (non-editable) wheels.
Editable installs keep serving ``src/web/dist`` straight from the checkout (see ``find_web_dist()``).

Release guard: set ``INTEGRATE_UI_REQUIRE_WEB_DIST=1`` (``true``/``yes`` also work, case-insensitive) and a
non-editable wheel build with no ``src/web/dist/index.html`` fails with a RuntimeError instead of silently
producing a UI-less wheel. Plain ``uv build`` builds the wheel from an sdist, which never contains the git-ignored
dist, so releases must run ``npm --prefix src/web run build`` and then ``uv build --wheel``. Unset or falsy, a
missing dist is tolerated. The sdist target and editable installs are never affected.

Registered in pyproject.toml under ``[tool.hatch.build.hooks.custom]`` with ``path = "tools/hatch_build.py"``
(kept under tools/, which core-dev owns, instead of the repo root).
"""

import os
from pathlib import Path

from hatchling.builders.hooks.plugin.interface import BuildHookInterface


class BundleWebDistHook(BuildHookInterface):
    PLUGIN_NAME = "custom"

    def initialize(self, version: str, build_data: dict) -> None:
        if self.target_name != "wheel" or version == "editable":
            return
        dist = Path(self.root) / "src" / "web" / "dist"
        if (dist / "index.html").is_file():
            build_data["force_include"][str(dist)] = "integrate_ui/web_dist"
        elif os.environ.get("INTEGRATE_UI_REQUIRE_WEB_DIST", "").strip().lower() in {
            "1",
            "true",
            "yes",
        }:
            raise RuntimeError(
                "src/web/dist/index.html missing: build the UI first (npm --prefix src/web run build) "
                "and use `uv build --wheel`"
            )
