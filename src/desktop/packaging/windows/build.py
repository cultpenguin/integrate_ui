"""Build the folder the Windows installer ships (ADR-0017): `<out>/app` with a standalone Python 3.13 holding
integrate-ui (wheel with the built UI), integrate_module (the pinned commit) and `runtime-requirements.txt`.

    python build.py --wheel dist/integrate_ui-*.whl --library "integrate_module @ git+https://...@<sha>" --out build

Runs on Windows (CI). Needs `uv` on PATH. integrate-ui and integrate_module go in with --no-deps: the library's own
dependency list holds packages the posterior UI never loads (and GA-AEM, which is GPL). Nothing here imports them.
"""

import argparse
import shutil
import subprocess
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
PYTHON = "3.13"


def run(*argv: str) -> None:
    print("+", " ".join(argv), flush=True)
    subprocess.run(argv, check=True)


def standalone_python(out: Path) -> Path:
    """A python-build-standalone Python (uv-managed), copied into `<out>/app/python`; returns its python.exe."""
    store = out / "pythons"
    run("uv", "python", "install", PYTHON, "--install-dir", str(store))
    exe = (
        "python.exe" if sys.platform == "win32" else "bin/python3"
    )  # Linux: for a local trial build
    roots = sorted(p.parent for p in store.glob(f"cpython-{PYTHON}*/{exe}"))
    found = roots if sys.platform == "win32" else [p.parent for p in roots]
    if not found:
        raise SystemExit(f"no standalone Python {PYTHON} under {store}")
    target = out / "app" / "python"
    if target.exists():
        shutil.rmtree(target)
    shutil.copytree(found[-1], target)
    for marker in target.rglob("EXTERNALLY-MANAGED"):  # it is the app's own Python now
        marker.unlink()
    return target / exe


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument(
        "--wheel", required=True, type=Path, help="the integrate-ui wheel (with the built UI)"
    )
    parser.add_argument(
        "--library", required=True, help='e.g. "integrate_module @ git+https://...@<sha>"'
    )
    parser.add_argument("--out", required=True, type=Path)
    args = parser.parse_args(argv)
    if sys.platform != "win32":
        print(
            "warning: building on a non-Windows machine gives a non-Windows Python", file=sys.stderr
        )
    python = standalone_python(args.out)
    pip = ("uv", "pip", "install", "--python", str(python))
    run(*pip, "-r", str(HERE / "runtime-requirements.txt"))
    run(*pip, "--no-deps", args.library)
    run(*pip, "--no-deps", str(args.wheel))
    # precompile, so the first start is not slower than the next ones
    site = subprocess.run(
        [str(python), "-c", "import sysconfig; print(sysconfig.get_paths()['purelib'])"],
        check=True,
        capture_output=True,
        text=True,
    ).stdout.strip()
    # best effort: a few packages ship files that are not Python 3 (templates, test data)
    subprocess.run([str(python), "-m", "compileall", "-q", "-j", "0", site], check=False)
    print(f"app folder: {args.out / 'app'}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
