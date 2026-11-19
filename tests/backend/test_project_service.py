"""`ProjectService`: open/close a folder as the project and resolve its files (no HTTP, no file contents).

Real files and real symlinks in `tmp_path`; where the OS refuses a symlink the test skips. Every error raised by
the service must be free of paths (constant messages): `_assert_clean` checks `str(exc)`.
"""

import json
import os
import threading
from pathlib import Path

import pytest
from integrate_ui.project.manifest import (
    MANIFEST_NAME,
)
from integrate_ui.project.paths import InvalidProjectPath
from integrate_ui.project.service import (
    NoProjectOpen,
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


# --- open ---------------------------------------------------------------------------------------------


def test_open_existing_project(project: Path):
    service = ProjectService()
    summary = service.open(str(project))
    assert summary.name == "Demo"
    assert summary.folder_name == "proj"
    assert summary.has_manifest is True
    assert service.summary() == summary
    current = service.current()
    assert current is not None and current[0].path == project.resolve()


def test_summary_and_root_before_open_raise():
    service = ProjectService()
    assert service.current() is None
    with pytest.raises(NoProjectOpen):
        service.summary()
    with pytest.raises(NoProjectOpen):
        service.root()


def test_a_folder_without_a_manifest_opens_and_nothing_is_written(tmp_path: Path):
    folder = tmp_path / "plain"
    folder.mkdir()
    (folder / "a.h5").write_bytes(b"x")
    service = ProjectService()
    summary = service.open(str(folder))
    assert (summary.name, summary.folder_name, summary.has_manifest) == ("plain", "plain", False)
    assert sorted(p.name for p in folder.iterdir()) == ["a.h5"]
    assert service.root().path == folder.resolve()


def test_open_a_symlink_to_a_directory_opens_the_real_directory(project: Path, tmp_path: Path):
    link = tmp_path / "shortcut-name"
    _symlink(link, project, directory=True)
    summary = ProjectService().open(str(link))
    assert summary.folder_name == "proj"  # the real directory's base name, not the link's
    assert "shortcut-name" not in summary.model_dump_json()


def test_manifest_is_not_reread_after_open(svc: ProjectService, project: Path):
    (project / MANIFEST_NAME).write_text("{broken")
    assert svc.summary().name == "Demo"


def test_close_is_idempotent(svc: ProjectService):
    svc.close()
    svc.close()
    assert svc.current() is None
    with pytest.raises(NoProjectOpen):
        svc.summary()


@POSIX_ONLY
def test_a_folder_name_with_a_control_character_is_cleaned_in_the_summary(tmp_path: Path):
    folder = tmp_path / "a\nb"
    folder.mkdir()
    summary = ProjectService().open(str(folder))
    assert summary.name == summary.folder_name == "a\ufffdb"


def test_open_twice_replaces_the_project(project: Path, tmp_path: Path):
    other = tmp_path / "other"
    other.mkdir()
    service = ProjectService()
    service.open(str(project))
    assert service.open(str(other)).folder_name == "other"
    assert service.summary().folder_name == "other"


def test_failed_open_keeps_the_previous_project(svc: ProjectService, tmp_path: Path):
    with pytest.raises(FileNotFoundError):
        svc.open(str(tmp_path / "missing"))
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


def test_open_a_dangling_symlink_is_file_not_found(tmp_path: Path):
    link = tmp_path / "dangling"
    _symlink(link, tmp_path / "nowhere", directory=True)
    with pytest.raises(FileNotFoundError):
        ProjectService().open(str(link))


@POSIX_ONLY
@pytest.mark.posix_only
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
    finally:
        folder.chmod(0o755)


def test_open_a_very_long_path_is_invalid_not_a_crash(tmp_path: Path):
    with pytest.raises((InvalidProjectPath, FileNotFoundError)) as info:
        ProjectService().open("/" + "/".join(["d" * 200] * 40))
    _assert_clean(info.value, tmp_path)


def test_open_root_directory_is_allowed():
    # "/" has no manifest: it opens like any folder, and nothing is written.
    try:
        summary = ProjectService().open(os.path.abspath(os.sep))
    except PermissionError:
        pytest.skip("cannot open the file system root")
    assert summary.has_manifest is False


# --- an unusable manifest never blocks browsing ------------------------------------------------------


def test_manifest_problems_mean_no_manifest_not_an_error(tmp_path: Path):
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
        summary = ProjectService().open(str(folder))
        assert (summary.name, summary.has_manifest) == (name, False)
        assert (folder / MANIFEST_NAME).read_text() == text  # never rewritten


def test_a_directory_or_a_symlink_named_like_the_manifest_is_no_manifest(tmp_path: Path):
    folder = tmp_path / "f"
    (folder / MANIFEST_NAME).mkdir(parents=True)
    assert ProjectService().open(str(folder)).has_manifest is False
    other = tmp_path / "g"
    other.mkdir()
    target = tmp_path / "real.json"
    target.write_text(json.dumps(MANIFEST))
    _symlink(other / MANIFEST_NAME, target)
    assert ProjectService().open(str(other)).has_manifest is False
    assert target.read_text() == json.dumps(MANIFEST)


# --- list_dir -----------------------------------------------------------------------------------------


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
                service.open(str(folder))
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
    assert manifest is None
    assert root.path.name == service.summary().folder_name
    for folder in folders:
        assert list(folder.iterdir()) == []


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
@pytest.mark.posix_only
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
