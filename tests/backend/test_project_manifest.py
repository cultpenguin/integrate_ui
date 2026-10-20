"""`integrate_project.json`: strict read, atomic write, constant error messages (no path, no file content)."""

import json
import os
from pathlib import Path

import pytest
from integrate_ui.project.manifest import (
    MANIFEST_NAME,
    ManifestError,
    ManifestNotFound,
    ManifestTooNew,
    ProjectManifest,
    read_manifest,
    write_manifest,
)
from integrate_ui.project.paths import ProjectRoot
from pydantic import ValidationError

POSIX_ONLY = pytest.mark.skipif(os.name == "nt", reason="relies on POSIX file semantics")

VALID = {
    "schema_version": 1,
    "name": "Demo",
    "created": "2026-10-20T10:00:00+00:00",
    "app_version": "0.0.0",
    "files": {"data/a.h5": "data", "p.h5": "prior"},
}


def _symlink(link: Path, target: Path, *, directory: bool = False) -> None:
    try:
        link.symlink_to(target, target_is_directory=directory)
    except (OSError, NotImplementedError) as exc:
        pytest.skip(f"cannot create symlinks here: {type(exc).__name__}")


@pytest.fixture
def root(tmp_path: Path) -> ProjectRoot:
    project = tmp_path / "project"
    project.mkdir()
    return ProjectRoot(project)


def _put(root: ProjectRoot, content: object) -> Path:
    path = root.path / MANIFEST_NAME
    path.write_text(content if isinstance(content, str) else json.dumps(content), encoding="utf-8")
    return path


def _manifest(**changes: object) -> ProjectManifest:
    return ProjectManifest.model_validate({**VALID, **changes})


def test_valid_manifest_reads(root: ProjectRoot):
    _put(root, VALID)
    manifest = read_manifest(root)
    assert manifest.name == "Demo"
    assert manifest.files == {"data/a.h5": "data", "p.h5": "prior"}


def test_defaults(root: ProjectRoot):
    _put(root, {"name": "x", "created": "2026-10-20T10:00:00Z", "app_version": "1"})
    manifest = read_manifest(root)
    assert manifest.schema_version == 1
    assert manifest.files == {}


def test_missing_manifest_is_not_found_with_constant_message(root: ProjectRoot):
    with pytest.raises(ManifestNotFound) as info:
        read_manifest(root)
    assert str(root.path) not in str(info.value)


def test_directory_named_like_the_manifest(root: ProjectRoot):
    (root.path / MANIFEST_NAME).mkdir()
    with pytest.raises(ManifestError) as info:
        read_manifest(root)
    assert not isinstance(info.value, ManifestNotFound)
    assert str(root.path) not in str(info.value)
    with pytest.raises(ManifestError):
        write_manifest(root, _manifest())


def test_symlinked_manifest_is_refused_inside_and_outside(tmp_path: Path, root: ProjectRoot):
    real = tmp_path / "elsewhere.json"
    real.write_text(json.dumps(VALID))
    link = root.path / MANIFEST_NAME
    _symlink(link, real)
    with pytest.raises(ManifestError) as info:
        read_manifest(root)
    assert "elsewhere" not in str(info.value) and str(root.path) not in str(info.value)
    with pytest.raises(ManifestError):
        write_manifest(root, _manifest())
    assert real.read_text() == json.dumps(VALID)  # the link target was not touched

    link.unlink()
    inside = root.path / "inside.json"
    inside.write_text(json.dumps(VALID))
    _symlink(link, inside)
    with pytest.raises(ManifestError):
        read_manifest(root)


def test_dangling_symlink_is_a_manifest_error_not_missing(tmp_path: Path, root: ProjectRoot):
    _symlink(root.path / MANIFEST_NAME, tmp_path / "nowhere.json")
    with pytest.raises(ManifestError) as info:
        read_manifest(root)
    assert not isinstance(info.value, ManifestNotFound)


def test_over_one_megabyte_is_refused_without_reading_it_all(root: ProjectRoot):
    big = dict(VALID, name="x" * 200, files={})
    text = json.dumps(big) + " " * (1024 * 1024)
    _put(root, text)
    with pytest.raises(ManifestError) as info:
        read_manifest(root)
    assert "too large" in str(info.value)


def test_exactly_one_megabyte_is_accepted(root: ProjectRoot):
    text = json.dumps(VALID)
    _put(root, text + " " * (1024 * 1024 - len(text)))
    assert read_manifest(root).name == "Demo"


@pytest.mark.parametrize(
    "content",
    [
        "{not json",
        "",
        "[]",
        "null",
        '"x"',
        '{"name": "a", "name": "b", "created": "2026-10-20T10:00:00Z", "app_version": "1"}',
        '{"name": NaN}',
        "[" * 100000,
        "\ufeff{}",
    ],
)
def test_invalid_json_is_a_constant_manifest_error(root: ProjectRoot, content: str):
    _put(root, content)
    with pytest.raises(ManifestError) as info:
        read_manifest(root)
    assert str(root.path) not in str(info.value)
    assert content[:20] not in str(info.value) or content[:20] == ""


def test_invalid_utf8_is_a_manifest_error(root: ProjectRoot):
    (root.path / MANIFEST_NAME).write_bytes(b'{"name": "\xff\xfe"}')
    with pytest.raises(ManifestError):
        read_manifest(root)


@pytest.mark.parametrize(
    "changes",
    [
        {"name": 5},
        {"name": ""},
        {"name": "x" * 201},
        {"name": "a\nb"},
        {"name": "a\x00b"},
        {"created": "yesterday"},
        {"created": "2026-10-20T10:00:00"},  # no time zone
        {"created": "2026-10-20T10:00:00+02:00"},  # not UTC
        {"created": 5},
        {"app_version": 1},
        {"app_version": ""},
        {"schema_version": "1"},
        {"schema_version": 1.0},
        {"schema_version": True},
        {"schema_version": 0},
        {"files": []},
        {"files": {"a.h5": "weird"}},
        {"files": {"a.h5": 1}},
        {"files": {"../a.h5": "data"}},
        {"files": {"a/../b.h5": "data"}},
        {"files": {"/etc/passwd": "data"}},
        {"files": {"C:/x.h5": "data"}},
        {"files": {"a\\b.h5": "data"}},
        {"files": {"a\x00b": "data"}},
        {"files": {"": "data"}},
        {"files": {".": "data"}},
        {"files": {"a//b.h5": "data"}},
        {"files": {"./a.h5": "data"}},  # not canonical
        {"files": {"a/": "data"}},  # not canonical
        {"files": {"NUL.h5": "data"}},
        {"files": {"~/x.h5": "data"}},
        {"extra": 1},
    ],
)
def test_invalid_content_is_a_constant_manifest_error(
    root: ProjectRoot, changes: dict[str, object]
):
    _put(root, {**VALID, **changes})
    with pytest.raises(ManifestError) as info:
        read_manifest(root)
    assert not isinstance(info.value, ManifestTooNew)
    assert str(info.value) == "project manifest is invalid"


def test_schema_version_2_is_too_new_even_with_unknown_fields(root: ProjectRoot):
    _put(root, {**VALID, "schema_version": 2, "future_field": {"x": 1}})
    with pytest.raises(ManifestTooNew) as info:
        read_manifest(root)
    assert isinstance(info.value, ManifestError)
    assert str(root.path) not in str(info.value)


def test_model_rejects_unknown_fields_and_bad_keys():
    with pytest.raises(ValidationError):
        ProjectManifest.model_validate({**VALID, "x": 1})
    with pytest.raises(ValidationError):
        ProjectManifest.model_validate({**VALID, "files": {"../x": "data"}})


# --- write --------------------------------------------------------------------------------------------


def test_write_then_read_round_trip(root: ProjectRoot):
    manifest = _manifest()
    write_manifest(root, manifest)
    assert read_manifest(root) == manifest
    text = (root.path / MANIFEST_NAME).read_text(encoding="utf-8")
    assert text.endswith("}\n")
    assert text.startswith('{\n  "app_version"')  # sorted keys, indent 2
    assert [p.name for p in root.path.iterdir()] == [MANIFEST_NAME]


@POSIX_ONLY
def test_write_mode_is_0644_whatever_the_umask(root: ProjectRoot):
    old = os.umask(0o077)
    try:
        write_manifest(root, _manifest())
    finally:
        os.umask(old)
    assert (root.path / MANIFEST_NAME).stat().st_mode & 0o777 == 0o644


def test_write_replaces_an_existing_manifest(root: ProjectRoot):
    write_manifest(root, _manifest(name="one"))
    write_manifest(root, _manifest(name="two"))
    assert read_manifest(root).name == "two"
    assert [p.name for p in root.path.iterdir()] == [MANIFEST_NAME]


def test_failed_replace_leaves_no_temp_file_and_keeps_the_old_manifest(
    root: ProjectRoot, monkeypatch: pytest.MonkeyPatch
):
    write_manifest(root, _manifest(name="old"))
    before = (root.path / MANIFEST_NAME).read_bytes()

    def boom(*_args: object, **_kwargs: object) -> None:
        raise OSError(28, "No space left on device", str(root.path))

    monkeypatch.setattr(os, "replace", boom)
    with pytest.raises(ManifestError) as info:
        write_manifest(root, _manifest(name="new"))
    assert str(root.path) not in str(info.value)
    assert (root.path / MANIFEST_NAME).read_bytes() == before
    assert [p.name for p in root.path.iterdir()] == [MANIFEST_NAME]


def test_failed_write_in_an_unwritable_directory_is_a_constant_permission_error(root: ProjectRoot):
    if os.name == "nt" or os.geteuid() == 0:
        pytest.skip("needs POSIX permissions and a non-root user")
    root.path.chmod(0o555)
    try:
        with pytest.raises(PermissionError) as info:
            write_manifest(root, _manifest())
        assert str(root.path) not in str(info.value)
    finally:
        root.path.chmod(0o755)
