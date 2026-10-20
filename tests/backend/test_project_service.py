"""`ProjectService`: open/create/close a project folder and list its files (no HTTP, no file contents).

Real files and real symlinks in `tmp_path`; where the OS refuses a symlink the test skips. Every error raised by
the service must be free of paths (constant messages): `_assert_clean` checks `str(exc)`.
"""

import builtins
import io
import json
import os
import threading
from pathlib import Path

import pytest
from integrate_ui import __version__
from integrate_ui.project import service as service_module
from integrate_ui.project.manifest import (
    MANIFEST_NAME,
    ManifestError,
    ManifestTooNew,
    ProjectManifest,
)
from integrate_ui.project.paths import InvalidProjectPath, PathOutsideProject
from integrate_ui.project.service import (
    MAX_ENTRIES,
    DirListing,
    NoProjectOpen,
    NotAProject,
    ProjectService,
)

POSIX_ONLY = pytest.mark.skipif(os.name == "nt", reason="relies on POSIX file semantics")

MANIFEST = {
    "name": "Demo",
    "created": "2026-10-20T10:00:00+00:00",
    "app_version": "0.0.0",
    "files": {"data/a.h5": "data", "prior.H5": "prior"},
}


def _symlink(link: Path, target: Path, *, directory: bool = False) -> None:
    try:
        link.symlink_to(target, target_is_directory=directory)
    except (OSError, NotImplementedError) as exc:
        pytest.skip(f"cannot create symlinks here: {type(exc).__name__}")


def _assert_clean(exc: BaseException, tmp_path: Path) -> None:
    text = str(exc) + repr(exc.args)
    assert str(tmp_path) not in text
    assert "/tmp" not in text and "pytest-of" not in text


@pytest.fixture
def project(tmp_path: Path) -> Path:
    folder = tmp_path / "proj"
    (folder / "data" / "sub").mkdir(parents=True)
    (folder / "data" / "a.h5").write_bytes(b"not really hdf5")
    (folder / "data" / "b.txt").write_text("hello")
    (folder / "prior.H5").write_bytes(b"x")
    (folder / ".hidden").write_text("h")
    (folder / MANIFEST_NAME).write_text(json.dumps(MANIFEST))
    return folder


@pytest.fixture
def svc(project: Path) -> ProjectService:
    service = ProjectService()
    service.open(str(project))
    return service


def _names(listing: DirListing) -> list[str]:
    return [entry.name for entry in listing.entries]


# --- open ---------------------------------------------------------------------------------------------


def test_open_existing_project(project: Path):
    service = ProjectService()
    summary = service.open(str(project))
    assert summary.name == "Demo"
    assert summary.folder_name == "proj"
    assert summary.schema_version == 1
    assert summary.created == MANIFEST["created"]
    assert summary.file_count == 2
    assert service.summary() == summary
    current = service.current()
    assert current is not None and current[0].path == project.resolve()


def test_summary_before_open_raises(tmp_path: Path):
    service = ProjectService()
    assert service.current() is None
    with pytest.raises(NoProjectOpen):
        service.summary()
    with pytest.raises(NoProjectOpen):
        service.list_dir("")


def test_close_is_idempotent(svc: ProjectService):
    svc.close()
    svc.close()
    assert svc.current() is None
    with pytest.raises(NoProjectOpen):
        svc.summary()


def test_folder_without_manifest_is_not_a_project(tmp_path: Path):
    folder = tmp_path / "plain"
    folder.mkdir()
    service = ProjectService()
    with pytest.raises(NotAProject) as info:
        service.open(str(folder))
    _assert_clean(info.value, tmp_path)
    assert service.current() is None
    assert not (folder / MANIFEST_NAME).exists()


def test_create_writes_a_manifest(tmp_path: Path):
    folder = tmp_path / "My Survey"
    folder.mkdir()
    service = ProjectService()
    summary = service.open(str(folder), create=True)
    assert summary.name == "My Survey"
    assert summary.file_count == 0
    written = json.loads((folder / MANIFEST_NAME).read_text())
    assert written["app_version"] == __version__
    assert written["schema_version"] == 1
    assert written["created"] == summary.created
    assert summary.created.endswith("+00:00")


def test_create_with_explicit_name(tmp_path: Path):
    folder = tmp_path / "f"
    folder.mkdir()
    assert ProjectService().open(str(folder), create=True, name="Given").name == "Given"


@pytest.mark.parametrize("bad", ["", "a\nb", "x" * 201])
def test_create_with_invalid_name_is_refused_cleanly(tmp_path: Path, bad: str):
    folder = tmp_path / "f"
    folder.mkdir()
    service = ProjectService()
    with pytest.raises(ManifestError) as info:
        service.open(str(folder), create=True, name=bad)
    _assert_clean(info.value, tmp_path)
    assert not (folder / MANIFEST_NAME).exists()
    assert service.current() is None


def test_create_with_a_folder_name_that_breaks_the_name_rules_uses_project(tmp_path: Path):
    folder = tmp_path / ("n" * 250)  # within the 255-byte limit, over the 200-character name limit
    folder.mkdir()
    assert ProjectService().open(str(folder), create=True).name == "project"


@POSIX_ONLY
def test_create_with_a_control_character_in_the_folder_name(tmp_path: Path):
    folder = tmp_path / "a\nb"
    folder.mkdir()
    assert ProjectService().open(str(folder), create=True).name == "project"


def test_create_does_not_overwrite_an_existing_manifest(project: Path):
    summary = ProjectService().open(str(project), create=True, name="Other")
    assert summary.name == "Demo"
    assert json.loads((project / MANIFEST_NAME).read_text()) == MANIFEST


def test_open_twice_replaces_the_project(project: Path, tmp_path: Path):
    other = tmp_path / "other"
    other.mkdir()
    service = ProjectService()
    service.open(str(project))
    assert service.open(str(other), create=True).folder_name == "other"
    assert service.summary().folder_name == "other"


def test_failed_open_keeps_the_previous_project(svc: ProjectService, tmp_path: Path):
    plain = tmp_path / "plain"
    plain.mkdir()
    with pytest.raises(NotAProject):
        svc.open(str(plain))
    assert svc.summary().name == "Demo"


@pytest.mark.parametrize(
    "bad",
    [
        "relative/dir",
        "proj",
        ".",
        "~",
        "~/x",
        "C:\\x",
        "C:x",
        "\\\\host\\share",
        "",
        "a\x00b",
        "/a\x00b",
    ],
)
def test_open_refuses_non_absolute_or_malformed_paths(bad: str, tmp_path: Path):
    service = ProjectService()
    if os.name == "nt" and bad.startswith(("C:", "\\\\")):
        pytest.skip("those are absolute on Windows")
    with pytest.raises(InvalidProjectPath) as info:
        service.open(bad)
    _assert_clean(info.value, tmp_path)
    assert service.current() is None


@pytest.mark.parametrize("bad", [None, 5, b"/tmp", Path("/tmp")])
def test_open_refuses_a_non_string_path(bad: object):
    with pytest.raises(InvalidProjectPath):
        ProjectService().open(bad)  # type: ignore[arg-type]


def test_open_a_file_is_invalid(project: Path, tmp_path: Path):
    with pytest.raises(InvalidProjectPath) as info:
        ProjectService().open(str(project / "prior.H5"))
    _assert_clean(info.value, tmp_path)


def test_open_a_missing_path_is_file_not_found_without_the_path(tmp_path: Path):
    with pytest.raises(FileNotFoundError) as info:
        ProjectService().open(str(tmp_path / "nope" / "deeper"))
    _assert_clean(info.value, tmp_path)


def test_open_a_symlink_to_a_file_is_invalid(project: Path, tmp_path: Path):
    link = tmp_path / "filelink"
    _symlink(link, project / "prior.H5")
    with pytest.raises(InvalidProjectPath) as info:
        ProjectService().open(str(link))
    _assert_clean(info.value, tmp_path)


def test_open_a_symlink_to_a_directory_opens_the_real_directory(project: Path, tmp_path: Path):
    link = tmp_path / "shortcut-name"
    _symlink(link, project, directory=True)
    service = ProjectService()
    summary = service.open(str(link))
    assert summary.folder_name == "proj"  # the real directory's base name, not the link's
    assert "shortcut-name" not in summary.model_dump_json()
    assert "data" in _names(service.list_dir(""))


def test_open_a_dangling_symlink_is_file_not_found(tmp_path: Path):
    link = tmp_path / "dangling"
    _symlink(link, tmp_path / "nowhere", directory=True)
    with pytest.raises(FileNotFoundError):
        ProjectService().open(str(link))


@POSIX_ONLY
def test_open_an_unreadable_directory_is_a_clean_permission_error(tmp_path: Path):
    if os.geteuid() == 0:
        pytest.skip("root ignores permissions")
    folder = tmp_path / "locked"
    folder.mkdir()
    folder.chmod(0)
    try:
        service = ProjectService()
        with pytest.raises(PermissionError) as info:
            service.open(str(folder))
        _assert_clean(info.value, tmp_path)
        with pytest.raises(PermissionError) as info2:
            service.open(str(folder), create=True)
        _assert_clean(info2.value, tmp_path)
    finally:
        folder.chmod(0o755)


def test_open_a_very_long_path_is_invalid_not_a_crash(tmp_path: Path):
    with pytest.raises((InvalidProjectPath, FileNotFoundError)) as info:
        ProjectService().open("/" + "/".join(["d" * 200] * 40))
    _assert_clean(info.value, tmp_path)


def test_open_root_directory_is_allowed_to_resolve():
    # "/" has no manifest: it is not a project, and nothing is written without create.
    root = Path(os.path.abspath(os.sep))
    with pytest.raises((NotAProject, PermissionError, ManifestError)):
        ProjectService().open(str(root))


# --- manifest problems surface as manifest errors, never with a path -------------------------------------


def test_manifest_problems_at_open(tmp_path: Path):
    cases: dict[str, str] = {
        "bad_json": "{nope",
        "too_new": json.dumps({**MANIFEST, "schema_version": 2}),
        "unknown": json.dumps({**MANIFEST, "x": 1}),
        "traversal": json.dumps({**MANIFEST, "files": {"../x": "data"}}),
    }
    for name, text in cases.items():
        folder = tmp_path / name
        folder.mkdir()
        (folder / MANIFEST_NAME).write_text(text)
        service = ProjectService()
        expected = ManifestTooNew if name == "too_new" else ManifestError
        with pytest.raises(expected) as info:
            service.open(str(folder))
        _assert_clean(info.value, tmp_path)
        assert service.current() is None


def test_open_with_a_directory_named_like_the_manifest(tmp_path: Path):
    folder = tmp_path / "f"
    (folder / MANIFEST_NAME).mkdir(parents=True)
    for create in (False, True):
        with pytest.raises(ManifestError) as info:
            ProjectService().open(str(folder), create=create)
        _assert_clean(info.value, tmp_path)


def test_open_with_a_symlinked_manifest_is_refused_even_with_create(tmp_path: Path):
    folder = tmp_path / "f"
    folder.mkdir()
    target = tmp_path / "real.json"
    target.write_text(json.dumps(MANIFEST))
    _symlink(folder / MANIFEST_NAME, target)
    for create in (False, True):
        with pytest.raises(ManifestError):
            ProjectService().open(str(folder), create=create)
    assert target.read_text() == json.dumps(MANIFEST)


# --- list_dir -----------------------------------------------------------------------------------------


def test_list_root_sorted_with_kinds_roles_and_h5(svc: ProjectService):
    listing = svc.list_dir("")
    assert listing.truncated is False
    assert _names(listing) == sorted(_names(listing))
    by_name = {entry.name: entry for entry in listing.entries}
    assert set(by_name) == {".hidden", MANIFEST_NAME, "data", "prior.H5"}
    assert by_name["data"].kind == "dir" and by_name["data"].size is None
    assert by_name[".hidden"].kind == "file" and by_name[".hidden"].is_h5 is False
    assert by_name[MANIFEST_NAME].kind == "file" and by_name[MANIFEST_NAME].role is None
    assert by_name["prior.H5"].role == "prior" and by_name["prior.H5"].is_h5 is True
    assert by_name["prior.H5"].size == 1
    modified = by_name["prior.H5"].modified
    assert modified is not None and modified.endswith("+00:00")
    assert svc.list_dir(".") == listing


def test_list_subdirectory_applies_roles_by_relative_path(svc: ProjectService):
    by_name = {entry.name: entry for entry in svc.list_dir("data").entries}
    assert by_name["a.h5"].role == "data" and by_name["a.h5"].is_h5
    assert by_name["b.txt"].role is None and not by_name["b.txt"].is_h5
    assert by_name["sub"].kind == "dir"
    assert svc.list_dir("data/") == svc.list_dir("data")


def test_is_h5_extensions_case_insensitive(project: Path):
    for name in ("x.h5", "x.HDF5", "x.Hdf5", "x.hdf", "x.h5.bak", "h5"):
        (project / name).write_bytes(b"")
    service = ProjectService()
    service.open(str(project))
    flags = {e.name: e.is_h5 for e in service.list_dir("").entries}
    assert [n for n, v in flags.items() if v] == sorted(["x.h5", "x.HDF5", "x.Hdf5", "prior.H5"])


def test_list_dir_never_opens_a_file(svc: ProjectService, monkeypatch: pytest.MonkeyPatch):
    calls: list[object] = []
    real_open, real_io_open, real_os_open = builtins.open, io.open, os.open

    def spy(real):
        def inner(*args, **kwargs):
            calls.append(args[:1])
            return real(*args, **kwargs)

        return inner

    monkeypatch.setattr(builtins, "open", spy(real_open))
    monkeypatch.setattr(io, "open", spy(real_io_open))
    monkeypatch.setattr(os, "open", spy(real_os_open))
    svc.list_dir("")
    svc.list_dir("data")
    assert calls == []


@pytest.mark.parametrize(
    "bad",
    [
        "..",
        "../x",
        "data/../..",
        "/",
        "/etc",
        "a//b",
        "data\\sub",
        "a\x00b",
        "NUL",
        "data/CON.h5",
        "C:\\x",
        "~",
        "...",
    ],
)
def test_list_dir_refuses_bad_paths(svc: ProjectService, tmp_path: Path, bad: str):
    with pytest.raises(InvalidProjectPath) as info:
        svc.list_dir(bad)
    _assert_clean(info.value, tmp_path)


def test_list_dir_missing_is_file_not_found(svc: ProjectService, tmp_path: Path):
    with pytest.raises(FileNotFoundError) as info:
        svc.list_dir("nope")
    _assert_clean(info.value, tmp_path)


def test_list_dir_on_a_file_is_not_a_directory(svc: ProjectService, tmp_path: Path):
    with pytest.raises(NotADirectoryError) as info:
        svc.list_dir("prior.H5")
    _assert_clean(info.value, tmp_path)
    with pytest.raises((NotADirectoryError, InvalidProjectPath)) as info2:
        svc.list_dir("prior.H5/child")
    _assert_clean(info2.value, tmp_path)


def test_symlink_to_outside_is_listed_as_other_and_refused_as_dir(
    project: Path, tmp_path: Path, svc: ProjectService
):
    outside = tmp_path / "outside"
    outside.mkdir()
    (outside / "secret.txt").write_text("s")
    _symlink(project / "link", outside, directory=True)
    _symlink(project / "filelink", outside / "secret.txt")
    by_name = {e.name: e for e in svc.list_dir("").entries}
    assert (
        by_name["link"].kind == "other"
        and by_name["link"].size is None
        and not by_name["link"].is_h5
    )
    assert by_name["filelink"].kind == "other"
    with pytest.raises(PathOutsideProject) as info:
        svc.list_dir("link")
    _assert_clean(info.value, tmp_path)


def test_symlinked_h5_is_other_and_has_no_role(project: Path, tmp_path: Path):
    _symlink(project / "linked.h5", project / "prior.H5")
    service = ProjectService()
    service.open(str(project))
    entry = next(e for e in service.list_dir("").entries if e.name == "linked.h5")
    assert entry.kind == "other" and entry.role is None and entry.size is None


def test_symlink_to_a_directory_inside_is_not_listed_into(
    project: Path, tmp_path: Path, svc: ProjectService
):
    _symlink(project / "alias", project / "data", directory=True)
    entry = next(e for e in svc.list_dir("").entries if e.name == "alias")
    assert entry.kind == "other"
    with pytest.raises(InvalidProjectPath) as info:
        svc.list_dir("alias")
    _assert_clean(info.value, tmp_path)
    with pytest.raises(InvalidProjectPath):
        svc.list_dir("alias/sub")


def test_symlink_loop(project: Path, tmp_path: Path, svc: ProjectService):
    _symlink(project / "loop-a", project / "loop-b", directory=True)
    _symlink(project / "loop-b", project / "loop-a", directory=True)
    kinds = {e.name: e.kind for e in svc.list_dir("").entries}
    assert kinds["loop-a"] == kinds["loop-b"] == "other"
    with pytest.raises(InvalidProjectPath) as info:
        svc.list_dir("loop-a")
    _assert_clean(info.value, tmp_path)


def test_a_big_directory_is_truncated_and_cheap(
    project: Path, svc: ProjectService, monkeypatch: pytest.MonkeyPatch
):
    big = project / "big"
    big.mkdir()
    for index in range(6000):
        (big / f"f{index:05d}.h5").touch()
    stats = {"count": 0}
    real_stat, real_lstat = os.stat, os.lstat

    def counting(real):
        def inner(*args, **kwargs):
            stats["count"] += 1
            return real(*args, **kwargs)

        return inner

    monkeypatch.setattr(os, "stat", counting(real_stat))
    monkeypatch.setattr(os, "lstat", counting(real_lstat))
    listing = svc.list_dir("big")
    assert len(listing.entries) == MAX_ENTRIES == 5000
    assert listing.truncated is True
    assert _names(listing) == sorted(_names(listing))
    assert stats["count"] <= MAX_ENTRIES + 20


def test_exactly_the_cap_is_not_truncated(project: Path, svc: ProjectService):
    exact = project / "exact"
    exact.mkdir()
    for index in range(MAX_ENTRIES):
        (exact / f"f{index}").touch()
    listing = svc.list_dir("exact")
    assert len(listing.entries) == MAX_ENTRIES and listing.truncated is False


def test_empty_directory(project: Path, svc: ProjectService):
    (project / "empty").mkdir()
    assert svc.list_dir("empty") == DirListing(entries=[], truncated=False)


@POSIX_ONLY
def test_weird_names_are_json_safe(project: Path, svc: ProjectService):
    weird = project / "weird"
    weird.mkdir()
    raw_dir = os.fsencode(weird)
    for raw in (b"bad-\xff\xfe.h5", b"ctrl-\x01-\x1b.txt", b"new\nline", b"tab\tname", b"del-\x7f"):
        with open(raw_dir + b"/" + raw, "wb"):
            pass
    long_name = "l" * 255
    (weird / long_name).touch()
    listing = svc.list_dir("weird")
    assert len(listing.entries) == 6
    text = listing.model_dump_json()  # never raises on surrogates
    text.encode("utf-8")
    for entry in listing.entries:
        assert all(ord(ch) >= 32 and ord(ch) != 127 for ch in entry.name)
        entry.name.encode("utf-8")
    names = _names(listing)
    assert "bad-\ufffd\ufffd.h5" in names
    assert long_name in names
    assert any(e.is_h5 for e in listing.entries if e.name.startswith("bad-"))


def test_an_entry_that_vanishes_between_scandir_and_stat_is_skipped(
    project: Path, svc: ProjectService, monkeypatch: pytest.MonkeyPatch
):
    real_scandir = os.scandir

    class Ghost:
        name = "ghost.h5"

        def is_symlink(self) -> bool:
            return False

        def is_dir(self, *, follow_symlinks: bool = True) -> bool:
            return False

        def is_file(self, *, follow_symlinks: bool = True) -> bool:
            return True

        def stat(self, *, follow_symlinks: bool = True):
            raise FileNotFoundError(2, "gone", "/secret/place/ghost.h5")

    class Wrapped:
        def __init__(self, inner):
            self.inner = inner

        def __enter__(self):
            self.inner.__enter__()
            return self

        def __exit__(self, *exc):
            return self.inner.__exit__(*exc)

        def __iter__(self):
            yield Ghost()
            yield from self.inner

    monkeypatch.setattr(service_module.os, "scandir", lambda p: Wrapped(real_scandir(p)))
    names = _names(svc.list_dir(""))
    assert "ghost.h5" not in names
    assert "data" in names


def test_roles_follow_manifest_keys_only_for_files(project: Path):
    manifest = {**MANIFEST, "files": {"data": "data", "data/a.h5": "posterior"}}
    (project / MANIFEST_NAME).write_text(json.dumps(manifest))
    service = ProjectService()
    service.open(str(project))
    top = {e.name: e for e in service.list_dir("").entries}
    assert top["data"].role is None  # a directory never gets a role
    assert {e.name: e.role for e in service.list_dir("data").entries}["a.h5"] == "posterior"


def test_manifest_is_not_reread_after_open(svc: ProjectService, project: Path):
    (project / MANIFEST_NAME).write_text("{broken")
    assert svc.summary().name == "Demo"
    assert svc.list_dir("data")  # still works with the manifest loaded at open


def test_list_dir_after_the_root_disappears_is_a_clean_error(
    svc: ProjectService, project: Path, tmp_path: Path
):
    import shutil

    shutil.rmtree(project)
    with pytest.raises((InvalidProjectPath, FileNotFoundError)) as info:
        svc.list_dir("")
    _assert_clean(info.value, tmp_path)


# --- state and threads --------------------------------------------------------------------------------


def test_two_services_do_not_share_state(project: Path, tmp_path: Path):
    first, second = ProjectService(), ProjectService()
    first.open(str(project))
    assert second.current() is None
    with pytest.raises(NoProjectOpen):
        second.summary()
    first.close()
    second.open(str(project))
    assert first.current() is None and second.current() is not None


def test_concurrent_opens_leave_a_consistent_state(tmp_path: Path):
    folders = []
    for index in range(8):
        folder = tmp_path / f"p{index}"
        folder.mkdir()
        folders.append(folder)
    service = ProjectService()
    errors: list[BaseException] = []
    barrier = threading.Barrier(len(folders))

    def work(folder: Path) -> None:
        try:
            barrier.wait()
            for _ in range(10):
                service.open(str(folder), create=True, name=folder.name)
        except BaseException as exc:  # noqa: BLE001
            errors.append(exc)

    threads = [threading.Thread(target=work, args=(f,)) for f in folders]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join()
    assert errors == []
    current = service.current()
    assert current is not None
    root, manifest = current
    assert isinstance(manifest, ProjectManifest)
    assert manifest.name == root.path.name == service.summary().folder_name
    for folder in folders:
        assert json.loads((folder / MANIFEST_NAME).read_text())["name"] == folder.name
        assert sorted(p.name for p in folder.iterdir()) == [MANIFEST_NAME]


# --- resolve_file -------------------------------------------------------------------------------------


def test_resolve_file_returns_the_real_path(svc: ProjectService, project: Path):
    assert svc.resolve_file("data/a.h5") == (project / "data" / "a.h5").resolve()
    assert svc.resolve_file("./data/./a.h5") == (project / "data" / "a.h5").resolve()
    assert svc.resolve_file(".hidden") == (project / ".hidden").resolve()


def test_resolve_file_requires_an_open_project(project: Path):
    with pytest.raises(NoProjectOpen):
        ProjectService().resolve_file("data/a.h5")


@pytest.mark.parametrize(
    "bad",
    [
        "",
        ".",
        "/etc/passwd",
        "../x.h5",
        "data/../../x",
        "a\\b",
        "C:/x",
        "~/x",
        "data//a.h5",
        "a\x00b",
    ],
)
def test_resolve_file_refuses_bad_paths(svc: ProjectService, tmp_path: Path, bad: str):
    with pytest.raises(InvalidProjectPath) as info:
        svc.resolve_file(bad)
    _assert_clean(info.value, tmp_path)


def test_resolve_file_missing_is_file_not_found(svc: ProjectService, tmp_path: Path):
    for missing in ("nope.h5", "data/nope.h5", "nodir/nope.h5"):
        with pytest.raises(FileNotFoundError) as info:
            svc.resolve_file(missing)
        _assert_clean(info.value, tmp_path)


def test_resolve_file_refuses_a_directory(svc: ProjectService, tmp_path: Path):
    with pytest.raises(InvalidProjectPath) as info:
        svc.resolve_file("data/sub")
    _assert_clean(info.value, tmp_path)


@POSIX_ONLY
def test_resolve_file_refuses_a_fifo(svc: ProjectService, project: Path, tmp_path: Path):
    if not hasattr(os, "mkfifo"):
        pytest.skip("no FIFOs here")
    os.mkfifo(project / "pipe.h5")
    with pytest.raises(InvalidProjectPath) as info:
        svc.resolve_file("pipe.h5")
    _assert_clean(info.value, tmp_path)


def test_resolve_file_through_a_file_is_invalid(svc: ProjectService, tmp_path: Path):
    for through in ("data/a.h5/inner", "prior.H5/x/y"):
        with pytest.raises(InvalidProjectPath) as info:
            svc.resolve_file(through)
        _assert_clean(info.value, tmp_path)


def test_resolve_file_refuses_a_symlink_to_a_file_inside(
    svc: ProjectService, project: Path, tmp_path: Path
):
    _symlink(project / "link.h5", project / "data" / "a.h5")
    with pytest.raises(InvalidProjectPath) as info:
        svc.resolve_file("link.h5")
    _assert_clean(info.value, tmp_path)


def test_resolve_file_refuses_a_path_through_a_symlinked_directory(
    svc: ProjectService, project: Path, tmp_path: Path
):
    _symlink(project / "dirlink", project / "data", directory=True)
    with pytest.raises(InvalidProjectPath) as info:
        svc.resolve_file("dirlink/a.h5")
    _assert_clean(info.value, tmp_path)


def test_resolve_file_refuses_symlinks_leaving_the_project(
    svc: ProjectService, project: Path, tmp_path: Path
):
    outside = tmp_path / "outside.h5"
    outside.write_bytes(b"x")
    _symlink(project / "out.h5", outside)
    _symlink(project / "dangling.h5", tmp_path / "nowhere.h5")
    for name in ("out.h5", "dangling.h5"):
        with pytest.raises(InvalidProjectPath) as info:
            svc.resolve_file(name)
        _assert_clean(info.value, tmp_path)


def test_resolve_file_is_allowed_when_the_root_itself_is_a_symlink(project: Path, tmp_path: Path):
    link = tmp_path / "rootlink"
    _symlink(link, project, directory=True)
    service = ProjectService()
    service.open(str(link))
    assert service.resolve_file("data/a.h5") == (project / "data" / "a.h5").resolve()


@POSIX_ONLY
def test_resolve_file_unreadable_parent_is_permission_error(
    svc: ProjectService, project: Path, tmp_path: Path
):
    locked = project / "locked"
    locked.mkdir()
    (locked / "x.h5").write_bytes(b"x")
    locked.chmod(0)
    try:
        if os.access(locked, os.R_OK | os.X_OK):
            pytest.skip("permissions are not enforced here (root?)")
        with pytest.raises(PermissionError) as info:
            svc.resolve_file("locked/x.h5")
        _assert_clean(info.value, tmp_path)
    finally:
        locked.chmod(0o700)
