"""The posterior of a region of a POST file with depth, for the Explore Region panel (design contract
`docs/design/explore-region.md` §4, route `POST /api/project/explore/region`).

What comes from where:

- every per-sounding array is one `integrate_posterior_stats` wrote into the POST file: `/M{k}/{stat}` (`stat` one
  of `HarmonicMean`, `Median`, `Mean`, `LogMean`), `/M{k}/LogStd` (else `/M{k}/Std`) for a continuous model,
  `/M{k}/P` `[N, classes, layers]` and `/M{k}/Entropy` for a discrete one. They are read with `h5py`, the labelled
  deviation of `post_arrays.py` (the library has no array accessor yet, upstream request 10b): only the rows of the
  soundings asked for, slab by slab (`data_arrays._read_rows32`), never a whole array (a `P` of 155,820 x 8 x 30
  float64 is 300 MB).
- the aggregation over the region's soundings (percentiles, the mean of `P`, its arg-max) is aggregation of
  library-computed arrays, the same labelled pattern as `POST /api/project/data/region`: no new science. The p5,
  p50, p95 are `np.nanpercentile(rows, [5, 50, 95], axis=0)` (method 'linear', NaN ignored), computed here on a
  sorted transposed copy (`_percentiles`: the same numbers, 3-4 times faster than numpy's partition along axis 0).
- colours, limits and log/linear of a continuous model are those of the section and the sounding view
  (`post_arrays._profile_scale`, `plot_profile_continuous`); the classes of a discrete model and their colours are
  the library's (`post_arrays._class_table`); depths and the model name come from the PRIOR (`get_prior_model_info`).

Subsampling: the statistics use every selected sounding while `selected x width <= REGION_STATS_ELEMENTS` values
(`width` = layers, or classes x layers for `P`); above, a seeded random subsample (`data_arrays.region_subsample`).
The outside set (the file's soundings not in the region) has the same cap; its subsample is
`complement[sort(default_rng([seed, 1]).choice(complement.size, count, replace=False))]`. At most `REGION_CURVES`
curves, drawn from the statistics' soundings with the same seed.

Wire layout (the route adds `X-Array-Meta` = `ExploreRegionMeta`): little-endian float32 blocks, C order, listed in
`blocks`. Continuous: `value_pct [3, L]`, `n_valid [L]`, `curves [k, L]`, `curve_index [k]`, `unc_pct [3, L]` (with
an uncertainty), then with the outside: `out_value_pct [3, L]`, `out_n_valid [L]`, `out_unc_pct [3, L]`.
Discrete: `p_mean [C, L]`, `region_mode [L]`, `n_valid [L]`, `unc_pct [3, L]` (with `Entropy`), then
`out_p_mean [C, L]`, `out_mode [L]`, `out_n_valid [L]`, `out_unc_pct [3, L]`.
"""

from pathlib import Path
from typing import Any, Literal

from pydantic import BaseModel

from integrate_ui.adapter import data_arrays
from integrate_ui.adapter.data_arrays import (
    QUANTILES,
    _pack,
    _read_rows32,
    _region,
    region_seed,
    region_subsample,
)
from integrate_ui.adapter.post_arrays import (
    MAX_SECTION_LAYERS,
    ArrayBlock,
    ArrayResult,
    ClassInfo,
    FindPrior,
    NotPosterior,
    _categorical,
    _class_table,
    _colours,
    _dataset,
    _info,
    _kind_of,
    _meta_fields,
    _prior_depth,
    _prior_fields,
    _run,
    _usable_prior,
)

REGION_CURVES = 200  # sounding curves of a continuous model (design §4: k <= 200)
DEFAULT_STAT = "HarmonicMean"  # owner decision 2026-11-10
# when the asked statistic is not in the file (HarmonicMean in older POST files): the first of these present
STAT_FALLBACK = ("Median", "Mean", "LogMean")
VALUE_STATS = ("HarmonicMean", "Median", "Mean", "LogMean")
ValueStat = Literal["HarmonicMean", "Median", "Mean", "LogMean"]


class NoPosteriorStats(NotPosterior):
    """The posterior holds no statistics of the model (`integrate_posterior_stats` was not run for it): the route
    answers its own constant `409`."""


class ExploreRegionMeta(BaseModel):
    """`X-Array-Meta` of `POST /api/project/explore/region`: the blocks (see `blocks`) and how to draw them.

    `stat` is the statistic summarised (`P` for a discrete model), `stat_fallback` true when it is not the one asked
    (or the default `HarmonicMean`). `unc_source` names the per-sounding uncertainty behind `unc_pct` (`LogStd`:
    std of log10 of the realizations, in decades, `log_base` '10'; `Std` in the model's unit; `Entropy` 0..1); null
    when the file has none (the block is then absent). `clim`, `log`, `cmap`, `lut`, `colour_source` are the
    section's (continuous) or the classes' (discrete, `classes` in the order of the class axis of `P`). `n_stats`
    and `n_outside_stats` are the soundings behind the statistics (a seeded subsample when `stats_subsampled` /
    `outside_subsampled`); the outside blocks are present only when `compare` is true and `n_outside > 0`."""

    dtype: Literal["float32"] = "float32"
    endianness: Literal["little"] = "little"
    order: Literal["C"] = "C"
    byteAlignment: int = 4
    blocks: list[ArrayBlock]
    model: int
    model_name: str | None
    stat: Literal["HarmonicMean", "Median", "Mean", "LogMean", "P"]
    stat_fallback: bool
    kind: Literal["continuous", "categorical"]
    label: str
    n_layers: int
    z: list[float] | None
    z_source: Literal["prior", "none"]
    clim: list[float]
    log: bool
    cmap: str
    lut: list[str]
    colour_source: str
    colour_defined_in_prior: bool
    clim_defined: bool
    cmap_defined: bool
    colour_rule: str
    classes: list[ClassInfo] | None
    unc_source: Literal["LogStd", "Std", "Entropy"] | None
    log_base: Literal["10"] | None
    quantiles: list[float]
    n_selected: int  # distinct soundings of the request
    n_stats: int
    stats_subsampled: bool
    n_curves: int  # rows of `curves` (0 for a discrete model)
    compare: bool
    n_outside: int  # the file's soundings not in the region (0 without `compare`)
    n_outside_stats: int
    outside_subsampled: bool
    seed: int
    prior_file: str | None
    prior_found_by: Literal["reference", "name"] | None


def _percentiles(np: Any, values: Any) -> tuple[Any, Any]:
    """`(p5/p50/p95 [3, L] float32, finite values [L])` per column of `values [n, L]` (float32, non-finite = NaN):
    what `np.nanpercentile(values, QUANTILES, axis=0)` gives (method 'linear' over the finite values; a column
    without any is NaN, without numpy's warning). Done on a sorted transposed copy (NaN sort last), so a column's
    order statistics are `cols[l, :count]`; `values` is left as it was."""
    width = values.shape[1]
    out = np.full((3, width), np.nan, dtype=np.float32)
    cols = np.ascontiguousarray(values.T)
    cols.sort(axis=1)
    counts = np.count_nonzero(~np.isnan(cols), axis=1)
    has = np.flatnonzero(counts > 0)
    if has.size == 0:
        return out, counts
    last = counts[has] - 1
    for j, q in enumerate(QUANTILES):
        virtual = (q / 100.0) * last
        below = np.floor(virtual).astype(np.int64)
        above = np.minimum(below + 1, last)
        gamma = virtual - below
        low = cols[has, below].astype(np.float64)
        high = cols[has, above].astype(np.float64)
        diff = high - low
        result = low + diff * gamma
        np.subtract(high, diff * (1.0 - gamma), out=result, where=gamma >= 0.5)  # numpy's `_lerp`
        out[j, has] = result
    return out, counts


def _class_mean(np: Any, p: Any) -> tuple[Any, Any]:
    """`(p_mean [C, L] float64, n_valid [L])` of `p [n, C, L]` (float32, non-finite = NaN, overwritten): the
    element-wise `np.nanmean(p, axis=0)` (NaN where no sounding has a value, without numpy's warning), and per
    layer the soundings with a finite probability of at least one class."""
    finite = ~np.isnan(p)
    n_valid = np.count_nonzero(finite.any(axis=1), axis=0)
    counts = np.count_nonzero(finite, axis=0)
    p[~finite] = 0.0
    sums = p.sum(axis=0, dtype=np.float64)
    mean = np.full(sums.shape, np.nan)
    np.divide(sums, counts, out=mean, where=counts > 0)
    return mean, n_valid


def _class_mode(np: Any, mean: Any, ids: list[int]) -> Any:
    """`[L]` float64: the class id of `argmax_c mean[c, l]` (the first on ties, as `np.argmax`; classes without a
    value are skipped), NaN for a layer without any value."""
    filled = np.where(np.isnan(mean), -np.inf, mean)
    best = np.argmax(filled, axis=0)
    mode = np.asarray(ids, dtype=np.float64)[best]
    mode[np.isnan(mean).all(axis=0)] = np.nan
    return mode


def outside_subsample(np: Any, seed: int, unique: Any, n: int, count: int) -> Any:
    """`count` distinct soundings of `0..n-1` not in the sorted `unique` (all of them when `count` reaches their
    number), sorted: `complement[sort(default_rng([seed, 1]).choice(complement.size, count, replace=False))]`,
    computed from the ranks without building the complement when it is subsampled."""
    size = n - int(unique.size)
    if size <= 0 or count <= 0:
        return np.zeros(0, dtype=np.int64)
    if count >= size:
        keep = np.ones(n, dtype=bool)
        keep[unique] = False
        return np.flatnonzero(keep).astype(np.int64)
    ranks = np.sort(np.random.default_rng([seed, 1]).choice(size, size=count, replace=False))
    # the r-th outside sounding is r plus the number of region soundings before it
    shifted = unique - np.arange(unique.size, dtype=np.int64)
    return (ranks + np.searchsorted(shifted, ranks, side="right")).astype(np.int64)


def _extremes(np: Any, values: Any) -> list[float]:
    """The finite minimum, maximum and smallest positive value of `values` (those that exist): all that the
    colour rules read from the shown values (`_model_scale`'s data range and log test)."""
    finite = ~np.isnan(values)
    found = []
    if finite.any():
        found.append(float(np.min(values, initial=np.inf, where=finite)))
        found.append(float(np.max(values, initial=-np.inf, where=finite)))
        positive = finite & (values > 0)
        if positive.any():
            found.append(float(np.min(values, initial=np.inf, where=positive)))
    return found


def _pick_stat(stats: tuple[str, ...], asked: str | None) -> tuple[str, bool]:
    """The statistic summarised and whether it differs from the one asked (`HarmonicMean` when none is)."""
    wanted = asked or DEFAULT_STAT
    chain = dict.fromkeys((wanted, *STAT_FALLBACK, *VALUE_STATS))
    used = next((s for s in chain if s in stats), None)
    if used is None:
        raise NoPosteriorStats("no statistics")
    return used, used != wanted


def explore_region(
    path: Path,
    find_prior: FindPrior,
    *,
    model: int,
    soundings: Any,
    stat: str | None = None,
    compare: bool = True,
    seed: int | None = None,
    sample_key: str,
) -> ArrayResult:
    """The posterior of the soundings `soundings` (file indices, any order, duplicates ignored) of the POST file
    with depth, as float32 blocks (module docstring), with the same over the other soundings of the file when
    `compare`.

    Continuous model: the p5/p50/p95 across the region's soundings of their posterior `stat` (`HarmonicMean` when
    absent; a statistic the file lacks falls back to `Median`, `Mean`, `LogMean`, the first present), the count of
    finite values per layer, up to `REGION_CURVES` sounding curves, and the p5/p50/p95 of `LogStd` (else `Std`).
    Discrete model: the mean over the soundings of `P` (`stat` ignored), the class of its arg-max per layer, and
    the p5/p50/p95 of `Entropy`. `seed` (default `region_seed(sample_key, model, sorted distinct soundings)`) drives
    every subsample. An index outside the file, or a file of more than 2**24 soundings, is `RegionOutOfRange`; a
    model without statistics `NoPosteriorStats`."""

    def work(h5py: Any, np: Any) -> ArrayResult:
        info = _info(h5py, path)
        unique = _region(np, soundings, info.n)
        stats, layers, n_classes, discrete = _kind_of(info, model)
        if layers > MAX_SECTION_LAYERS:
            raise NotPosterior("too many layers")
        if discrete:
            if "P" not in stats or n_classes < 1:
                raise NoPosteriorStats("no class probabilities")
            used, fell_back = "P", False
            unc: str | None = "Entropy" if "Entropy" in stats else None
            width = n_classes * layers
        else:
            used, fell_back = _pick_stat(stats, stat)
            unc = next((s for s in ("LogStd", "Std") if s in stats), None)
            width = layers
        used_seed = seed if seed is not None else region_seed(sample_key, model, unique)
        cap = max(1, data_arrays.REGION_STATS_ELEMENTS // width)
        inside = region_subsample(np, used_seed, unique, cap)
        n_outside = info.n - int(unique.size) if compare else 0
        outside = outside_subsample(np, used_seed, unique, info.n, cap if n_outside else 0)
        prior = _usable_prior(h5py, info, find_prior)
        table = _class_table(np, prior, model, n_classes) if discrete else None

        blocks: list[tuple[str, Any]] = []
        out_blocks: list[tuple[str, Any]] = []
        shown: list[float] = []
        n_curves = 0
        with h5py.File(str(path), "r") as f:
            value_ds = _dataset(h5py, f, f"M{model}", used)
            unc_ds = _dataset(h5py, f, f"M{model}", unc) if unc is not None else None
            if value_ds is None:
                raise NoPosteriorStats("array missing")

            def uncertainty(rows: Any) -> Any:
                values = _read_rows32(np, unc_ds, rows, layers)
                return _percentiles(np, values)[0]

            if table is not None:
                for rows, prefix, mode_name in (
                    (inside, "", "region_mode"),
                    (outside, "out_", "out_mode"),
                ):
                    if rows is outside and not outside.size:
                        continue
                    p = _read_rows32(np, value_ds, rows, width).reshape(-1, n_classes, layers)
                    mean, n_valid = _class_mean(np, p)
                    del p
                    target = blocks if not prefix else out_blocks
                    target.append((f"{prefix}p_mean", mean))
                    target.append((mode_name, _class_mode(np, mean, table.ids)))
                    target.append((f"{prefix}n_valid", n_valid))
                    if unc_ds is not None:
                        target.append((f"{prefix}unc_pct", uncertainty(rows)))
            else:
                values = _read_rows32(np, value_ds, inside, layers)
                chosen = region_subsample(
                    np, used_seed, inside, min(REGION_CURVES, int(inside.size))
                )
                curves = values[np.searchsorted(inside, chosen)]
                shown += _extremes(np, values)
                value_pct, n_valid = _percentiles(np, values)
                del values
                blocks += [
                    ("value_pct", value_pct),
                    ("n_valid", n_valid),
                    ("curves", curves),
                    ("curve_index", chosen.astype(np.float32)),
                ]
                n_curves = int(chosen.size)
                if unc_ds is not None:
                    blocks.append(("unc_pct", uncertainty(inside)))
                if outside.size:
                    values = _read_rows32(np, value_ds, outside, layers)
                    shown += _extremes(np, values)
                    out_pct, out_valid = _percentiles(np, values)
                    del values
                    out_blocks += [("out_value_pct", out_pct), ("out_n_valid", out_valid)]
                    if unc_ds is not None:
                        out_blocks.append(("out_unc_pct", uncertainty(outside)))
        if unc_ds is None:
            unc = None

        name, z = _prior_depth(h5py, np, prior, model, layers)
        if table is not None:
            colours = _categorical(table)
        else:
            colours = _colours(
                np,
                scalar=None,
                stat=used,
                model=model,
                values=np.asarray(shown, dtype=np.float64),
                prior=prior,
                scheme="profile",
            )
        label = f"M{model} {used}" + (f" ({name})" if name else "")
        fields = _meta_fields(np, colours, label)
        described, body = _pack(np, blocks + out_blocks)
        meta = ExploreRegionMeta(
            blocks=described,
            model=model,
            model_name=name,
            stat=used,  # type: ignore[arg-type]
            stat_fallback=fell_back,
            kind="categorical" if table is not None else "continuous",
            label=label,
            n_layers=layers,
            z=z,
            z_source="prior" if z is not None else "none",
            clim=fields["clim"],
            log=fields["log"],
            cmap=fields["cmap"],
            lut=fields["lut"],
            colour_source=fields["colour_source"],
            colour_defined_in_prior=fields["colour_defined_in_prior"],
            clim_defined=fields["clim_defined"],
            cmap_defined=fields["cmap_defined"],
            colour_rule=fields["colour_rule"],
            classes=table.classes() if table is not None else None,
            unc_source=unc,  # type: ignore[arg-type]
            log_base="10" if unc == "LogStd" else None,
            quantiles=list(QUANTILES),
            n_selected=int(unique.size),
            n_stats=int(inside.size),
            stats_subsampled=bool(inside.size < unique.size),
            n_curves=n_curves,
            compare=compare,
            n_outside=n_outside,
            n_outside_stats=int(outside.size),
            outside_subsampled=bool(outside.size < n_outside),
            seed=used_seed,
            **_prior_fields(info, find_prior, prior),
        )
        return ArrayResult(body, meta)  # type: ignore[arg-type]

    return _run(path, work)


__all__ = [
    "DEFAULT_STAT",
    "REGION_CURVES",
    "STAT_FALLBACK",
    "VALUE_STATS",
    "ExploreRegionMeta",
    "NoPosteriorStats",
    "ValueStat",
    "explore_region",
    "outside_subsample",
]
