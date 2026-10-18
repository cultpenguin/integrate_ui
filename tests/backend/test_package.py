"""Smoke test: the package and the pinned upstream library are importable."""


def test_version_and_library_importable():
    import integrate_ui

    assert integrate_ui.__version__ == "0.0.0"

    import integrate

    assert "integrate_module" in integrate.__file__  # local path source
