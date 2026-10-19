"""THROWAWAY (Spike S1, ADR-0004): measurement driver for launcher.py (Linux only).

    python spikes/s1-shell/bench.py --gui qt  --out qt.json
    python spikes/s1-shell/bench.py --gui gtk --out gtk.json

Runs the launcher N times with automatic close, records the marks it reports, and checks for
leftover processes with pgrep before and after every run. Only processes that appeared during a
run count (a PID baseline is taken first), so unrelated processes on the machine are ignored.
Also kills a running launcher with SIGTERM and SIGKILL, with and without the PDEATHSIG hook
(negative control), to see what the child does.
"""

import argparse
import json
import os
import signal
import statistics
import subprocess
import sys
import tempfile
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent
LAUNCHER = HERE / "launcher.py"

# gui -> (interpreter, extra env, pgrep pattern for the web engine helper processes)
BACKENDS = {
    "qt": (str(HERE / ".venv" / "bin" / "python"), {}, r"s1-shell/\.venv.*QtWebEngineProcess"),
    "gtk": (
        "/usr/bin/python3",
        {"PYTHONPATH": str(HERE / ".gtk-site")},
        r"webkit2gtk-4\.1/WebKit(Web|Network|GPU)Process",
    ),
}
CHILD_PATTERN = r"serve_ui\.py --port"
LAUNCHER_PATTERN = r"s1-shell/launcher\.py"


def snapshot(gui: str) -> dict[str, list[str]]:
    patterns = {
        "child": CHILD_PATTERN,
        "webengine": BACKENDS[gui][2],
        "launcher": LAUNCHER_PATTERN,
    }
    found = {}
    for name, pattern in patterns.items():
        out = subprocess.run(
            ["pgrep", "-af", pattern], check=False, capture_output=True, text=True
        ).stdout
        found[name] = [line[:170] for line in out.splitlines() if line.strip()]
    return found


def new_since(after: dict, before: dict) -> dict:
    """Entries of `after` whose PID was not already in `before` (so other apps are ignored)."""
    pids = {name: {line.split()[0] for line in lines} for name, lines in before.items()}
    return {
        name: [line for line in lines if line.split()[0] not in pids[name]]
        for name, lines in after.items()
    }


def launch_env(gui: str, **extra: str) -> dict:
    return dict(os.environ, S1_T0=repr(time.time()), **BACKENDS[gui][1], **extra)


def run_once(gui: str, tmp: Path, *extra: str) -> dict:
    result = tmp / f"result-{time.time_ns()}.json"
    before = snapshot(gui)
    proc = subprocess.run(
        [BACKENDS[gui][0], str(LAUNCHER), "--gui", gui, "--auto-close", "--result", str(result)]
        + list(extra),
        env=launch_env(gui),
        check=False,
        capture_output=True,
        text=True,
        timeout=120,
    )
    time.sleep(0.5)  # give any straggler a moment before looking
    data = json.loads(result.read_text()) if result.exists() else {"error": "no result file"}
    data["returncode"] = proc.returncode
    data["stderr_tail"] = proc.stderr.strip().splitlines()[-3:]
    data["leftover_after_close"] = new_since(snapshot(gui), before)
    return data


def kill_test(gui: str, sig: signal.Signals, *, hook: bool = True) -> dict:
    """Kill the launcher while its window is open. hook=False is the negative control: the child
    is started without PR_SET_PDEATHSIG, so any survivor shows the hook is what does the work."""
    extra = {} if hook else {"S1_NO_PDEATHSIG": "1"}
    before = snapshot(gui)
    proc = subprocess.Popen(
        [BACKENDS[gui][0], str(LAUNCHER), "--gui", gui, "--auto-close", "--close-mode", "none"],
        env=launch_env(gui, **extra),
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )
    time.sleep(8)  # window up, page rendered, nothing closes it
    running = new_since(snapshot(gui), before)
    proc.send_signal(sig)
    proc.wait(timeout=10)
    time.sleep(1.5)
    after = new_since(snapshot(gui), before)
    if not hook:  # clean up the orphans this control deliberately creates (spike children only)
        subprocess.run(["pkill", "-f", CHILD_PATTERN], check=False)
        time.sleep(0.5)
    return {
        "signal": sig.name,
        "pdeathsig_hook": hook,
        "while_running": running,
        "after_kill": after,
    }


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--gui", choices=list(BACKENDS), required=True)
    parser.add_argument("--runs", type=int, default=5)
    parser.add_argument("--out", required=True)
    args = parser.parse_args()
    gui = args.gui
    out: dict = {"gui": gui, "interpreter": BACKENDS[gui][0], "python": sys.version}
    out["cold_start"] = []
    with tempfile.TemporaryDirectory() as tmp_name:
        tmp = Path(tmp_name)
        picked_dir = tmp / "picked folder"
        picked_dir.mkdir()
        for _ in range(args.runs):
            out["cold_start"].append(run_once(gui, tmp, "--close-mode", "toolkit-close"))
        out["destroy_close"] = run_once(gui, tmp, "--close-mode", "destroy")
        out["synthetic_pick"] = run_once(
            gui, tmp, "--pick", str(picked_dir), "--close-mode", "destroy"
        )
        out["synthetic_pick"]["expected_path"] = str(picked_dir)
    out["kill_tests"] = [
        kill_test(gui, signal.SIGTERM),
        kill_test(gui, signal.SIGKILL),
        kill_test(gui, signal.SIGTERM, hook=False),
        kill_test(gui, signal.SIGKILL, hook=False),
    ]
    fcp = [r["marks"]["first_contentful_paint"] for r in out["cold_start"]]
    loaded = [r["marks"]["loaded_event"] for r in out["cold_start"]]
    healthy = [r["marks"]["backend_healthy"] for r in out["cold_start"]]
    out["summary"] = {
        "fcp_values": fcp,
        "fcp_median": statistics.median(fcp),
        "loaded_values": loaded,
        "loaded_median": statistics.median(loaded),
        "backend_healthy_values": healthy,
        "backend_healthy_median": statistics.median(healthy),
    }
    Path(args.out).write_text(json.dumps(out, indent=2))
    print(json.dumps(out["summary"], indent=2))
    return 0


if __name__ == "__main__":
    sys.exit(main())
