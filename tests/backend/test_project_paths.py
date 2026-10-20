"""`resolve_inside` / `ProjectRoot`: a client-supplied relative path never leaves the project root.

Symlink tests create real links in `tmp_path`; where the OS refuses (Windows without the privilege) they
skip. Cases that depend on POSIX file-system behaviour are marked `skipif(os.name == "nt")`.
"""

import os
from pathlib import Path

import pytest
from integrate_ui.project.paths import (
    InvalidProjectPath,
    PathOutsideProject,
    ProjectRoot,
    resolve_inside,
)

POSIX_ONLY = pytest.mark.skipif(os.name == "nt", reason="relies on POSIX path semantics")


def _symlink(link: Path, target: Path, *, directory: bool = False) -> None:
    try:
        link.symlink_to(target, target_is_directory=directory)
    except (OSError, NotImplementedError) as exc:  # Windows without the symlink privilege
        pytest.skip(f"cannot create symlinks here: {type(exc).__name__}")


@pytest.fixture
def root(tmp_path: Path) -> Path:
    project = tmp_path / "project"
    (project / "data" / "sub").mkdir(parents=True)
    (project / "data" / "a.h5").write_bytes(b"x")
    (project / "file.txt").write_text("x")
    return project


@pytest.fixture
def outside(tmp_path: Path) -> Path:
    other = tmp_path / "outside"
    other.mkdir()
    (other / "secret.txt").write_text("secret")
    return other


# --- the empty path and "." are the root itself (R47) -------------------------------------------------


@pytest.mark.parametrize("relative", ["", "."])
def test_empty_and_dot_return_the_resolved_root(root: Path, relative: str):
    assert resolve_inside(root, relative) == root.resolve()


def test_root_given_as_a_symlink_resolves_to_the_real_root(tmp_path: Path, root: Path):
    link = tmp_path / "link-to-project"
    _symlink(link, root, directory=True)

    assert resolve_inside(link, "") == root.resolve()
    assert resolve_inside(link, "data/a.h5") == (root / "data" / "a.h5").resolve()


def test_symlink_root_does_not_let_a_sibling_prefix_pass(tmp_path: Path, root: Path):
    sibling = tmp_path / "project-evil"
    sibling.mkdir()
    link = root / "evil"
    _symlink(link, sibling, directory=True)

    with pytest.raises(PathOutsideProject):
        resolve_inside(root, "evil/x")


# --- ordinary safe paths -------------------------------------------------------------------------------

SAFE = [
    "file.txt",
    "data",
    "data/",
    "data/a.h5",
    "data/sub/",
    "data/sub/new.h5",  # does not exist: allowed, the caller decides
    "nonexistent/deep/er/file.h5",
    "./file.txt",  # "." segments are tolerated and dropped
    "data/./a.h5",
    "data/.",
    "./",
    "data/~$lock.h5",  # only a LEADING "~" (first character of the whole path) is rejected
    "ünïcødé/文件.h5",
    "a b/c d.h5",
    "%2e%2e/x",  # percent-escapes are literal text: the API layer decodes before calling
    "%2e%2e",
    "\uff0e\uff0e",  # fullwidth full stops are ordinary characters, not ".."
    "\uff0e\uff0e/x",
]


@pytest.mark.parametrize("relative", SAFE)
def test_safe_paths_stay_inside_the_real_root(root: Path, relative: str):
    real_root = root.resolve()

    result = resolve_inside(root, relative)

    assert result == real_root or real_root in result.parents
    assert result.is_absolute()


def test_existing_file_resolves_to_its_real_path(root: Path):
    assert resolve_inside(root, "data/a.h5") == (root / "data" / "a.h5").resolve()


def test_nonexistent_but_safe_path_returns_the_would_be_path(root: Path):
    result = resolve_inside(root, "data/new/out.h5")

    assert result == root.resolve() / "data" / "new" / "out.h5"
    assert not result.exists()


def test_trailing_slash_is_tolerated_and_dropped(root: Path):
    assert resolve_inside(root, "data/") == resolve_inside(root, "data")


def test_255_character_segment_is_allowed(root: Path):
    name = "a" * 255

    assert resolve_inside(root, name) == root.resolve() / name


def test_unicode_lookalikes_do_not_escape(root: Path):
    real_root = root.resolve()
    for relative in ("\uff0e\uff0e/etc/passwd", "%2e%2e/%2e%2e/etc", "%2E%2E%2Fetc", "..%2f"):
        assert real_root in resolve_inside(root, relative).parents


# --- malformed input: InvalidProjectPath ---------------------------------------------------------------

HOSTILE_INVALID = [
    # parent segments
    "..",
    "../x",
    "a/../../b",
    "a/..",
    "a/../b",
    "a/b/../../..",
    "../",
    # absolute POSIX
    "/",
    "/x",
    "/etc/passwd",
    "//host/share",
    "//",
    # Windows absolute, drive-relative, UNC, device prefixes
    "C:\\x",
    "C:/x",
    "c:x",
    "C:x",
    "C:",
    "a/C:x",  # joining a drive-relative component would re-root the path on Windows
    "\\\\host\\share\\f",
    "\\\\?\\C:\\x",
    "\\\\.\\COM1",
    # backslashes are rejected outright (stated choice: client paths use "/")
    "\\x",
    "a\\b",
    "a\\..\\b",
    "..\\x",
    # home forms
    "~",
    "~/x",
    "~root/x",
    "~root",
    "~backup.txt",  # indistinguishable from "~user": rejected; "data/~backup.txt" is fine
    # NUL and control characters
    "a\0b",
    "\0",
    "a\nb",
    "a\tb",
    "a\x1fb",
    "a\x7fb",
    "a\x85b",
    # empty segments (stated choice: only a trailing slash is tolerated)
    "a//b",
    "a///b",
    "data//",
    # Windows reserved device names, on every platform, any case, with or without extension
    "CON",
    "con",
    "con.txt",
    "NUL.tar.gz",
    "PRN",
    "AUX",
    "COM1",
    "com9.dat",
    "LPT1",
    "lpt9",
    "COM\u00b9",
    "CONIN$",
    "a/CON/b",
    "data/nul",
    "CON.",  # Windows ignores trailing dots and spaces
    "CON ",
    # all-dot / all-space names are ambiguous on Windows
    "...",
    "....",
    " ",
    "a/ /b",
    ".. ",
    # length limits
    "a" * 256,
    "x/" + "a" * 256,
    "/".join(["ab"] * 2100),  # > 4096 characters in total
]


@pytest.mark.parametrize("relative", HOSTILE_INVALID, ids=[repr(r)[:40] for r in HOSTILE_INVALID])
def test_hostile_input_raises_invalid_project_path(root: Path, relative: str):
    with pytest.raises(InvalidProjectPath):
        resolve_inside(root, relative)


@pytest.mark.parametrize("relative", ["COM10", "CONSOLE", "CONTEXT.h5", "LPT", "nul0", "aux_1"])
def test_names_that_only_start_like_a_device_name_are_fine(root: Path, relative: str):
    assert resolve_inside(root, relative) == root.resolve() / relative


def test_exactly_4096_characters_is_the_limit(root: Path):
    ok = "/".join(["ab"] * 1365) + "/c"  # 1365 * 2 + 1364 separators = 4094, plus "/c"
    assert len(ok) == 4096
    resolve_inside(root, ok)

    with pytest.raises(InvalidProjectPath):
        resolve_inside(root, ok + "x")  # 4097 characters


def test_every_pure_syntax_error_is_not_an_outside_error(root: Path):
    """`..` and absolute paths are malformed input, reported as plain InvalidProjectPath."""
    for relative in ("..", "/etc", "C:\\x", "~", "\0"):
        with pytest.raises(InvalidProjectPath) as excinfo:
            resolve_inside(root, relative)
        assert not isinstance(excinfo.value, PathOutsideProject)


def test_error_messages_do_not_echo_the_path_back_with_the_root(root: Path):
    with pytest.raises(InvalidProjectPath) as excinfo:
        resolve_inside(root, "../x")

    assert str(root) not in str(excinfo.value)


# --- symlinks: PathOutsideProject ----------------------------------------------------------------------


def test_symlink_to_a_file_outside_is_refused(root: Path, outside: Path):
    _symlink(root / "leak.txt", outside / "secret.txt")

    with pytest.raises(PathOutsideProject):
        resolve_inside(root, "leak.txt")


def test_symlink_to_a_directory_outside_is_refused(root: Path, outside: Path):
    _symlink(root / "leakdir", outside, directory=True)

    with pytest.raises(PathOutsideProject):
        resolve_inside(root, "leakdir")
    with pytest.raises(PathOutsideProject):
        resolve_inside(root, "leakdir/secret.txt")
    with pytest.raises(PathOutsideProject):
        resolve_inside(root, "leakdir/not-there-yet.h5")  # a write target below an escaping dir


def test_dangling_symlink_to_outside_is_refused(root: Path, outside: Path):
    _symlink(root / "dangling", outside / "does-not-exist.txt")

    with pytest.raises(PathOutsideProject):
        resolve_inside(root, "dangling")


def test_symlink_chain_that_ends_outside_is_refused(root: Path, outside: Path):
    _symlink(root / "hop2", outside / "secret.txt")
    _symlink(root / "hop1", root / "hop2")

    with pytest.raises(PathOutsideProject):
        resolve_inside(root, "hop1")


def test_symlink_inside_pointing_inside_is_allowed(root: Path):
    _symlink(root / "alias.h5", root / "data" / "a.h5")
    _symlink(root / "datalink", root / "data", directory=True)

    assert resolve_inside(root, "alias.h5") == (root / "data" / "a.h5").resolve()
    assert resolve_inside(root, "datalink/a.h5") == (root / "data" / "a.h5").resolve()


def test_relative_symlink_that_climbs_out_is_refused(root: Path, outside: Path):
    _symlink(root / "climb", Path("..") / "outside" / "secret.txt")

    with pytest.raises(PathOutsideProject):
        resolve_inside(root, "climb")


def test_symlink_loop_is_an_invalid_path_not_a_crash(root: Path):
    _symlink(root / "a", root / "b")
    _symlink(root / "b", root / "a")

    with pytest.raises(InvalidProjectPath):
        resolve_inside(root, "a")
    with pytest.raises(InvalidProjectPath):
        resolve_inside(root, "a/x")


def test_self_referencing_symlink_is_an_invalid_path(root: Path):
    _symlink(root / "self", root / "self")

    with pytest.raises(InvalidProjectPath):
        resolve_inside(root, "self")


@POSIX_ONLY
def test_path_through_a_file_used_as_a_directory_is_invalid(root: Path):
    with pytest.raises(InvalidProjectPath):
        resolve_inside(root, "file.txt/child")
    with pytest.raises(InvalidProjectPath):
        resolve_inside(root, "file.txt/a/b/c")


@POSIX_ONLY
def test_overlong_utf8_segment_is_an_error_not_a_crash(root: Path):
    # 198 characters, 466 bytes: under the character limit, over the 255-byte limit.
    with pytest.raises(InvalidProjectPath):
        resolve_inside(root, "\u00e9" * 128 + "\u20ac" * 70)


@pytest.mark.parametrize("hops", [3, 45])
def test_symlink_chain_ending_inside_is_allowed_however_long(root: Path, hops: int):
    target = root / "data" / "a.h5"
    previous = target
    for index in range(hops):
        link = root / f"hop{index}"
        _symlink(link, previous)
        previous = link

    assert resolve_inside(root, f"hop{hops - 1}") == target.resolve()


@pytest.mark.parametrize("hops", [3, 45])
def test_symlink_chain_ending_outside_is_refused_however_long(root: Path, outside: Path, hops: int):
    previous = outside / "secret.txt"
    for index in range(hops):
        link = root / f"hop{index}"
        _symlink(link, previous)
        previous = link

    with pytest.raises(PathOutsideProject):
        resolve_inside(root, f"hop{hops - 1}")


def test_symlink_to_the_root_itself_is_inside(root: Path):
    _symlink(root / "home", root, directory=True)

    assert resolve_inside(root, "home") == root.resolve()
    assert resolve_inside(root, "home/data/a.h5") == (root / "data" / "a.h5").resolve()


def test_a_nul_in_the_root_is_an_invalid_path(tmp_path: Path, root: Path):
    for bad in (Path("a\0b"), tmp_path / "x\0y" / "z", root / "da\0ta"):
        with pytest.raises(InvalidProjectPath) as excinfo:
            resolve_inside(bad, "x")
        assert type(excinfo.value) is InvalidProjectPath
        with pytest.raises(InvalidProjectPath) as excinfo:
            ProjectRoot(bad)
        assert type(excinfo.value) is InvalidProjectPath


def test_a_missing_root_is_an_invalid_path(tmp_path: Path):
    with pytest.raises(InvalidProjectPath):
        resolve_inside(tmp_path / "nope", "x")


def test_returned_paths_are_always_inside_the_real_root(root: Path, outside: Path):
    _symlink(root / "alias.h5", root / "data" / "a.h5")
    real_root = root.resolve()
    for relative in [*SAFE, "alias.h5", "data/sub/x/y/z"]:
        result = resolve_inside(root, relative)
        assert result == real_root or real_root in result.parents, relative


# --- ProjectRoot ---------------------------------------------------------------------------------------


def test_project_root_stores_the_resolved_path(tmp_path: Path, root: Path):
    link = tmp_path / "link"
    _symlink(link, root, directory=True)

    project = ProjectRoot(link)

    assert project.path == root.resolve()
    assert project.resolve("data/a.h5") == (root / "data" / "a.h5").resolve()
    assert project.resolve("") == root.resolve()


def test_project_root_resolve_rejects_what_resolve_inside_rejects(root: Path):
    project = ProjectRoot(root)

    with pytest.raises(InvalidProjectPath):
        project.resolve("../x")


def test_project_root_requires_an_existing_directory(tmp_path: Path, root: Path):
    with pytest.raises(InvalidProjectPath):
        ProjectRoot(tmp_path / "missing")
    with pytest.raises(InvalidProjectPath):
        ProjectRoot(root / "file.txt")


def test_project_root_rejects_a_symlink_to_a_file(tmp_path: Path, root: Path):
    link = tmp_path / "filelink"
    _symlink(link, root / "file.txt")

    with pytest.raises(InvalidProjectPath):
        ProjectRoot(link)


def test_error_classes():
    assert issubclass(InvalidProjectPath, ValueError)
    assert issubclass(PathOutsideProject, InvalidProjectPath)
