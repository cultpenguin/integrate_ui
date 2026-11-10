"""The colour scale of a continuous model follows the PRIOR, and is sensible for models that are not resistivities.

The library's `plot_feature_2d` takes `h5_get_clim_cmap` for every continuous model, which gives jet and [10, 500] on a
log scale even for a model such as 'Number of layers'. `post_arrays._model_scale` takes the defaults of
`get_colormap_and_limits('resistivity')` instead (its colours for every model without a `cmap`, its limits for
resistivities without a `clim`), the same as the profile.
"""

import importlib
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


def test_a_resistivity_without_clim_or_cmap_takes_the_resistivity_default(prior: Path):
    clim, name = resistivity_default()
    c = scale(prior, 1)
    assert (c.clim, c.log, c.name, c.rule) == (clim, True, name, "library_default")
    assert c.clim == [0.1, 2600.0] and (c.clim_defined, c.cmap_defined) == (False, False)
    # the web's colour-source line keys on this prefix
    assert c.source.startswith("h5_get_clim_cmap(PRIOR, '/M1')")


def test_a_model_without_cmap_gets_the_resistivity_colours_not_jet(prior: Path):
    _, name = resistivity_default()
    for model in (2, 3, 4, 5, 6):
        assert scale(prior, model).name == name, model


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


# -- the section and the profile: plot_profile_continuous ---------------------------------------------------


def profile_scale(prior: Path | None, model: int, shown: np.ndarray | None = None):
    post_arrays._prior_model_facts.cache_clear()
    values = shown if shown is not None else np.array([1.0, 2.0, 3.0], dtype="f4")
    return post_arrays._colours(
        np, scalar=None, stat="Median", model=model, values=values, prior=prior, scheme="profile"
    )


def resistivity_default() -> tuple[list[float], str]:
    cmap, clim = importlib.import_module("integrate.integrate_plot").get_colormap_and_limits(
        "resistivity"
    )
    assert (
        cmap.name in post_arrays.GENERIC_CMAP_NAMES
    )  # a ListedColormap: the adapter names its source
    return [float(v) for v in np.ravel(clim)], RESISTIVITY_NAME


RESISTIVITY_NAME = "resistivity (get_colormap_and_limits)"


def test_colormap_names_say_where_the_colours_came_from(tmp_path: Path):
    # matplotlib names a ListedColormap 'unnamed'; neither the library default nor a PRIOR's stored cmap may show that
    rng = np.random.default_rng(4)
    colours = np.array([[0.1, 0.2, 0.3], [0.4, 0.5, 0.6], [0.7, 0.8, 0.9]])
    p = prior_with(
        tmp_path / "p.h5",
        {
            1: ("Resistivity", 10 ** rng.uniform(0, 3, (N, 5)), {}),
            2: ("Resistivity", 10 ** rng.uniform(0, 3, (N, 5)), {"cmap": colours.T}),
        },
    )
    for colours_of in (scale, profile_scale):
        assert colours_of(p, 1).name == RESISTIVITY_NAME
        assert colours_of(p, 2).name == "M2 colormap of the PRIOR"
        assert colours_of(p, 2).cmap_defined is True


def test_profile_without_prior_colours_uses_the_resistivity_default_on_a_log_scale(prior: Path):
    clim, name = resistivity_default()
    c = profile_scale(prior, 1)
    assert (c.clim, c.log, c.name, c.rule) == (clim, True, name, "library_default")
    assert c.clim == [0.1, 2600.0] and (c.clim_defined, c.cmap_defined) == (False, False)
    assert c.source == (
        "plot_profile_continuous: clim get_colormap_and_limits('resistivity'), "
        "cmap get_colormap_and_limits('resistivity'), LogNorm"
    )
    # a positive, non-integer model that does not say resistivity (an altitude, a conductance): the same
    for model in (3, 4):
        c = profile_scale(prior, model)
        assert c.clim == clim and c.log is True and c.rule == "library_default"


def test_profile_follows_the_priors_clim_always_on_a_log_scale(tmp_path: Path):
    rng = np.random.default_rng(2)
    p = prior_with(
        tmp_path / "p.h5",
        {1: ("Resistivity", 10 ** rng.uniform(0, 3, (N, 5)), {"clim": np.array([5.0, 300.0])})},
    )
    c = profile_scale(p, 1)  # 1.8 decades: the map is linear, plot_profile_continuous is LogNorm
    assert (c.clim, c.log, c.rule, c.clim_defined) == ([5.0, 300.0], True, "prior_attrs", True)
    assert c.name == resistivity_default()[1] and c.cmap_defined is False
    assert scale(p, 1).log is False  # the map keeps plot_feature_2d's rule


def test_profile_keeps_the_map_rule_for_a_model_that_is_not_a_resistivity(
    prior: Path, tmp_path: Path
):
    # 'Number of layers' (integers), with and without its own clim: never a log scale with resistivity colours
    for model in (2, 6):
        c = profile_scale(prior, model)
        assert (c.clim, c.log, c.name, c.rule) == (
            scale(prior, model).clim,
            False,
            scale(prior, model).name,
            scale(prior, model).rule,
        )
    rng = np.random.default_rng(3)
    water = prior_with(tmp_path / "w.h5", {1: ("Waterlevel", rng.uniform(-5, 5, (N, 1)), {})})
    c = profile_scale(water, 1)  # not all positive
    assert c.log is False and c.rule == "prior_values" and c.clim == scale(water, 1).clim


def test_profile_without_a_prior_uses_the_shown_values():
    c = profile_scale(None, 1, np.array([1.0, 30.0], dtype="f4"))
    assert c.rule == "data_range" and c.clim == [1.0, 30.0] and c.log is False


def test_profile_falls_back_to_the_default_limits_for_a_clim_lognorm_cannot_use(tmp_path: Path):
    p = prior_with(
        tmp_path / "p.h5",
        {1: ("Resistivity", np.full((N, 3), 50.0), {"clim": np.array([0.0, 100.0])})},
    )
    c = profile_scale(p, 1)
    assert c.clim == resistivity_default()[0] and c.clim_defined is False and c.log is True
