"""Spike S3 step 2: options visible in the signature vs only reachable through **kwargs.

Source of truth = docs/parity/api_snapshot.json (written by tools/parity_scan.py, no new scanner here).
Caveat: the snapshot's `kwargs_keys` only covers keys read in the function's OWN body. plot_profile delegates to
plot_profile_discrete/_continuous, so the snapshot reports 0 for it; a read-only grep of the pinned library
checkout (../integrate_module, optional) adds the delegates' keys, clearly labelled as "grep, not snapshot".

Run: uv run python spikes/s3-forms/discoverability.py
"""

import ast
import json
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
SNAP = json.loads((ROOT / "docs/parity/api_snapshot.json").read_text())["symbols"]
LIB = ROOT.parent / "integrate_module" / "integrate" / "integrate_plot.py"
FNS = {
    "prior_model_layered": "integrate.integrate.prior_model_layered",
    "integrate_rejection": "integrate.integrate_rejection.integrate_rejection",
    "plot_profile": "integrate.integrate_plot.plot_profile",
}
NOT_FIELDS = {
    "progress_callback",
    "console_progress",
    "showInfo",
}  # callables / logging, not form fields


def sig_params(sig: str) -> list[str]:
    fn = ast.parse(f"def f{sig}: pass").body[0]
    a = fn.args
    return [x.arg for x in a.posonlyargs + a.args + a.kwonlyargs]


def grep_delegate_keys() -> set[str]:
    lines = LIB.read_text().split("\n")
    keys: set[str] = set()
    for name in ("plot_profile_discrete", "plot_profile_continuous"):
        s = next(i for i, l in enumerate(lines) if l.startswith(f"def {name}("))
        e = next((i for i in range(s + 1, len(lines)) if lines[i].startswith("def ")), len(lines))
        b = "\n".join(lines[s:e])
        keys |= set(re.findall(r"kwargs(?:\.get|\.pop|\.setdefault)\(\s*['\"](\w+)['\"]", b))
        keys |= set(re.findall(r"['\"](\w+)['\"]\s+in\s+kwargs", b))
        keys |= set(re.findall(r"kwargs\[['\"](\w+)['\"]\]", b))
    return keys


print(
    f"{'function':22} {'in signature':>12} {'kwargs (snapshot)':>18} {'kwargs, no callables':>21} {'kwargs share':>13}"
)
for short, key in FNS.items():
    s = SNAP[key]
    sig = [p for p in sig_params(s["signature"])]
    kw = set(s["kwargs_keys"])
    sig_f = [p for p in sig if p not in NOT_FIELDS]
    kw_f = kw - NOT_FIELDS - set(sig)
    share = len(kw_f) / (len(sig_f) + len(kw_f)) if sig_f or kw_f else 0
    print(f"{short:22} {len(sig_f):>12} {len(kw):>18} {len(kw_f):>21} {share:>12.0%}")
    print(f"    kwargs-only keys: {sorted(kw_f)}")
if LIB.exists():
    keys = grep_delegate_keys() - NOT_FIELDS
    n_sig = len([p for p in sig_params(SNAP[FNS["plot_profile"]]["signature"])])
    print(
        f"plot_profile incl. delegates (grep, NOT snapshot): {len(keys)} kwargs-only keys vs {n_sig} in signature "
        f"({len(keys) / (len(keys) + n_sig):.0%} via kwargs)"
    )
else:
    print("plot_profile delegates: not evaluated (library checkout not found)")
