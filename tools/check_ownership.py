"""Ownership guard (AGENT.md section 4): an agent branch may only touch its role's paths.

Rules live in ``.github/agent-ownership.yml`` (top-level ``roles:`` mapping of role -> patterns).
Pattern semantics: ``**`` matches any depth (as a whole path segment), ``*`` matches within one
segment, everything else is literal; a leading ``!`` negates; the LAST matching pattern wins; a
path that matches no pattern is not allowed.

Usage: ``python tools/check_ownership.py [--base origin/main] [--branch agent/<role>/<topic>]``
Exit codes: 0 ok or not an agent branch, 1 ownership violations, 2 unusable input (unknown role,
malformed ``agent/...`` branch name, or no branch name: detached HEAD without GitHub env vars).
Without ``--branch`` the current branch is used; on a detached HEAD (CI pull-request checkouts)
``GITHUB_HEAD_REF`` and then ``GITHUB_REF_NAME`` are tried.
"""

from __future__ import annotations

import argparse
import os
import re
import subprocess
import sys
from collections.abc import Mapping, Sequence
from functools import cache
from pathlib import Path

import yaml

RULES_FILE = Path(__file__).resolve().parent.parent / ".github" / "agent-ownership.yml"


def load_rules(path: Path) -> dict[str, list[str]]:
    data = yaml.safe_load(Path(path).read_text(encoding="utf-8"))
    roles = data.get("roles") if isinstance(data, dict) else None
    if not isinstance(roles, dict):
        # ValueError, not TypeError: the file's content is malformed, no caller passed a wrong type.
        raise ValueError(  # noqa: TRY004
            f"{path}: top-level 'roles' must be a mapping of role -> patterns"
        )
    rules: dict[str, list[str]] = {}
    for role, patterns in roles.items():
        if not isinstance(patterns, list) or not all(isinstance(p, str) for p in patterns):
            raise ValueError(f"{path}: roles.{role} must be a list of pattern strings")
        rules[str(role)] = list(patterns)
    return rules


@cache
def _glob_to_regex(pattern: str) -> re.Pattern[str]:
    segments = pattern.split("/")
    last = len(segments) - 1
    parts: list[str] = []
    for index, segment in enumerate(segments):
        if segment == "**":
            # Trailing: everything beneath. Elsewhere: zero or more whole directories.
            parts.append(".+" if index == last else "(?:[^/]+/)*")
        else:
            parts.append("[^/]*".join(re.escape(piece) for piece in segment.split("*")))
            if index != last:
                parts.append("/")
    return re.compile("".join(parts))


def is_allowed(role: str, file: str, rules: Mapping[str, Sequence[str]]) -> bool:
    allowed = False
    for pattern in rules[role]:
        negated = pattern.startswith("!")
        if _glob_to_regex(pattern[1:] if negated else pattern).fullmatch(file):
            allowed = not negated
    return allowed


def check(role: str, changed: Sequence[str], rules: Mapping[str, Sequence[str]]) -> list[str]:
    return [file for file in changed if not is_allowed(role, file, rules)]


def role_from_branch(branch: str) -> str | None:
    match = re.fullmatch(r"agent/([^/]+)/.+", branch)
    return match.group(1) if match else None


def _git(*args: str) -> str:
    # stderr is left attached so a bad --base shows git's own "fatal: ..." message.
    result = subprocess.run(["git", *args], check=True, stdout=subprocess.PIPE)
    return os.fsdecode(result.stdout)


def changed_files(base: str) -> list[str]:
    """Paths changed on HEAD since it diverged from `base`; renames and copies yield both paths."""
    tokens = _git("diff", "--name-status", "-M", "-z", f"{base}...HEAD").split("\0")
    files: list[str] = []
    index = 0
    while index < len(tokens) and tokens[index]:
        status = tokens[index]
        width = 2 if status[0] in "RC" else 1
        files.extend(tokens[index + 1 : index + 1 + width])
        index += 1 + width
    return files


def _current_branch() -> str | None:
    """The checked-out branch; on a detached HEAD (CI PR checkouts) fall back to GitHub's env vars."""
    branch = _git("rev-parse", "--abbrev-ref", "HEAD").strip()
    if branch != "HEAD":
        return branch
    for variable in ("GITHUB_HEAD_REF", "GITHUB_REF_NAME"):
        value = os.environ.get(variable)
        if value:
            return value
    return None


def main(argv: Sequence[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--base", default="origin/main", help="ref to diff against")
    parser.add_argument("--branch", help="branch name (default: the current git branch)")
    args = parser.parse_args(argv)

    branch = args.branch or _current_branch()
    if branch is None:
        print(
            "cannot determine the branch (detached HEAD and neither GITHUB_HEAD_REF nor "
            "GITHUB_REF_NAME is set); pass --branch",
            file=sys.stderr,
        )
        return 2

    role = role_from_branch(branch)
    if role is None:
        if branch.startswith("agent/"):
            print(
                f"{branch}: malformed agent branch name; expected agent/<role>/<topic>",
                file=sys.stderr,
            )
            return 2
        print(f"{branch}: not an agent branch (agent/<role>/<topic>); ownership not checked")
        return 0

    rules = load_rules(RULES_FILE)
    if role not in rules:
        known = ", ".join(sorted(rules))
        print(f"{branch}: unknown role '{role}' (known roles: {known})", file=sys.stderr)
        return 2

    denied = check(role, changed_files(args.base), rules)
    for file in denied:
        print(f"{file}: not owned by role '{role}'", file=sys.stderr)
    return 1 if denied else 0


if __name__ == "__main__":
    raise SystemExit(main())
