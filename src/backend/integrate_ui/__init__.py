"""integrate-ui: a project-centric workbench UI for the INTEGRATE library."""

from importlib.metadata import PackageNotFoundError, version

try:
    # one source of truth: `version` in pyproject.toml, read from the installed distribution
    __version__ = version("integrate-ui")
except PackageNotFoundError:  # a plain checkout on sys.path, not installed
    __version__ = "0+unknown"
