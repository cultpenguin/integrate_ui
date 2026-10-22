"""The colour scale of a continuous model follows the PRIOR, and is sensible for models that are not resistivities.

The library's `plot_feature_2d` takes `h5_get_clim_cmap` for every continuous model, which gives [10, 500] on a log
scale even for a model such as 'Number of layers'. `post_arrays._model_scale` keeps that default for resistivities only.
"""

from pathlib import Path

import h5py
import numpy as np
import pytest
from integrate_ui.adapter import post_arrays

N = 400


def prior_with(path: Path, models: dict[int, tuple[str, np.ndarray, dict]]) -> Path:
    with h5py.File(path, "w") as f:
        for k, (name, values, attrs) in models.items():
            ds = f.create_dataset(f"M{k}", data=values.astype("f4"))
            ds.attrs["name"] = name
            ds.attrs["is_discrete"] = 0
            for key, value in attrs.items():
                ds.attrs[key] = value
    return path


def scale(prior: Path | None, model: int, shown: np.ndarray | None = None):
    post_arrays._prior_model_facts.cache_clear()
    values = shown if shown is not None else np.array([1.0, 2.0, 3.0], dtype="f4")
    return post_arrays._colours(
        np, scalar=None, stat="Median", model=model, values=values, prior=prior
    )


@pytest.fixture
def prior(tmp_path: Path) -> Path:
    rng = np.random.default_rng(1)
    return prior_with(
        tmp_path / "prior.h5",
        {
            1: ("Resistivity", 10 ** rng.uniform(0, 3.5, (N, 20)), {}),
            2: ("Number of layers", rng.integers(1, 31, (N, 1)).astype(float), {}),
            3: ("Tx_altitude", rng.uniform(25, 45, (N, 1)), {}),
            4: ("Conductance", 10 ** rng.uniform(-3, 1, (N, 1)), {}),
            5: (
                "Resistivity",
                10 ** rng.uniform(0, 3.5, (N, 20)),
                {"clim": np.array([0.1, 2600.0])},
            ),
            6: (
                "Number of layers",
                rng.integers(1, 31, (N, 1)).astype(float),
                {"clim": np.array([1.0, 30.0])},
            ),
        },
    )


def test_a_resistivity_without_clim_keeps_the_library_default(prior: Path):
    c = scale(prior, 1)
    assert (c.clim, c.log, c.name, c.rule) == ([10.0, 500.0], True, "jet", "library_default")


def test_number_of_layers_is_linear_and_follows_the_range_of_the_prior(prior: Path):
    c = scale(prior, 2)
    assert c.clim == [1.0, 30.0] and c.log is False and c.rule == "prior_values"
    assert "M2" in c.source and "linear" in c.source


def test_a_narrow_positive_model_is_linear_with_the_prior_range(prior: Path):
    c = scale(prior, 3)
    assert c.log is False and 25.0 <= c.clim[0] < c.clim[1] <= 45.0 and c.rule == "prior_values"


def test_a_model_over_four_decades_is_log(prior: Path):
    c = scale(prior, 4)
    assert c.log is True and c.clim[1] / c.clim[0] >= 100 and c.rule == "prior_values"


def test_a_clim_defined_in_the_prior_wins_and_decides_log_by_its_span(prior: Path):
    wide = scale(prior, 5)
    assert wide.clim == [0.1, 2600.0] and wide.log is True and wide.rule == "prior_attrs"
    assert wide.clim_defined is True
    narrow = scale(prior, 6)
    assert narrow.clim == [1.0, 30.0] and narrow.log is False and narrow.rule == "prior_attrs"


def test_without_a_prior_the_shown_values_decide(tmp_path: Path):
    few = scale(None, 3, np.array([1.0, 30.0], dtype="f4"))
    assert few.log is False and few.clim == [1.0, 30.0] and few.rule == "data_range"
    many = scale(None, 1, np.array([1.0, 3000.0], dtype="f4"))
    assert many.log is True and many.clim == [1.0, 3000.0]


def test_a_constant_model_gets_a_nonempty_range(tmp_path: Path):
    p = prior_with(tmp_path / "c.h5", {1: ("Count", np.full((N, 1), 7.0), {})})
    c = scale(p, 1)
    assert c.clim[0] < c.clim[1] and c.log is False
