"""The cross-file facts of a DATA and a PRIOR file for `integrate_rejection` (ADR-0015, inventory R-B1, design §2).

Read with h5py the way the library reads them (`integrate_io.load_data` IO:603, `load_prior_data` IO:373, and the
likelihood choice R:1510 to R:1565), shapes and attributes only (no array values beyond `/D{i}/i_use` and the scalar
`id_prior`):

- per `/D{i}` of the DATA file with a 1-D or 2-D `d_obs`: the noise the likelihood uses (`Cd` wins over `d_std`; a
  3-D `Cd` is per sounding, a 2-D one shared; `multinomial`; anything else contributes nothing, so the row cannot be
  used), the number of values, `/D{i}/i_use`, `id_prior` (the scalar dataset, else the attribute, else `i`);
- the PRIOR's forward-modelled data `/D{k}` and models `/M{k}` (shapes and bytes), and whether `/D{id_prior}` has as
  many columns as `d_obs` (the match). Multinomial rows only need the key (their widths differ by design).

Nothing is written, the library is not imported. Same guards as the other readers (`post_arrays._run`: signature
check, links never followed, constant errors).
"""

import re
from pathlib import Path
from typing import Any

from integrate_ui.adapter.data_arrays import NotDataFile, _id_prior
from integrate_ui.adapter.h5 import NotHdf5, UnreadableHdf5, _clean_text
from integrate_ui.adapter.post_arrays import NotPosterior, _dataset, _numeric, _run, _text
from integrate_ui.modules import inversion_rejection
from integrate_ui.modules.inversion_rejection import (
    PREVIEW_SOUNDINGS,
    InversionDataType,
    InversionInputs,
    cores,
    default_ncpu,
    start_method,
)

_KEY = re.compile(r"D([1-9][0-9]{0,2})")
_MODEL = re.compile(r"M([1-9][0-9]{0,2})")
MAX_KEYS = 1000
NO_NOISE_MODEL = "No noise_model attribute: the library would skip this type silently."
UNKNOWN_NOISE = "Unknown noise_model: the library would skip this type silently."
NO_GAUSSIAN_NOISE = "Gaussian noise without d_std or Cd: the library cannot use this type."
NOISE_TEXT = {
    "d_std": "gaussian, d_std per value",
    "Cd_per_sounding": "gaussian, Cd per sounding",
    "Cd_shared": "gaussian, Cd shared",
    "multinomial": "multinomial",
    "none": "none",
}


class PriorNotReadable(Exception):
    """The PRIOR file is not a readable HDF5 file."""


def _sorted_keys(group: Any, pattern: re.Pattern[str]) -> list[tuple[int, str]]:
    found = []
    for key in list(group.keys())[:MAX_KEYS]:
        match = pattern.fullmatch(key)
        if match is not None:
            found.append((int(match.group(1)), key))
    return sorted(found)


def _bytes(ds: Any) -> int:
    size = 1
    for n in ds.shape:
        size *= int(n)
    return size * int(ds.dtype.itemsize)


def _data_types(h5py: Any, np: Any, path: Path) -> tuple[int, list[dict[str, Any]]]:
    with h5py.File(str(path), "r") as f:
        n = 0
        rows: list[dict[str, Any]] = []
        for data_id, key in _sorted_keys(f, _KEY):
            obs = _dataset(h5py, f, key, "d_obs")
            if obs is None or not _numeric(obs) or len(obs.shape) not in (1, 2, 3):
                continue
            if obs.shape[0] < 1 or (n and obs.shape[0] != n):
                continue
            n = n or int(obs.shape[0])
            width = int(obs.shape[1]) if len(obs.shape) >= 2 else 1
            group = f[key]
            model = _text(group.attrs.get("noise_model"))
            std = _dataset(h5py, f, key, "d_std")
            cd = _dataset(h5py, f, key, "Cd")
            has_std = std is not None and _numeric(std)
            reason = None
            if model == "gaussian":
                if cd is not None and _numeric(cd) and len(cd.shape) == 3:
                    noise = "Cd_per_sounding"
                elif cd is not None and _numeric(cd) and len(cd.shape) == 2:
                    noise = "Cd_shared"
                elif has_std:
                    noise = "d_std"
                else:
                    noise, reason = "none", NO_GAUSSIAN_NOISE
            elif model == "multinomial":
                noise = "multinomial"
            else:
                noise = "none"
                reason = NO_NOISE_MODEL if model is None else UNKNOWN_NOISE
            used = None
            use_ds = _dataset(h5py, f, key, "i_use")
            if use_ds is not None and _numeric(use_ds) and use_ds.shape and use_ds.shape[0] == n:
                used = int(np.count_nonzero(np.asarray(use_ds[:]).ravel()[:n]))
            rows.append(
                {
                    "id": data_id,
                    "key": key,
                    "name": _clean_text(_text(group.attrs.get("name")) or "", 80) or None,
                    "noise_model": _clean_text(model, 64) if model else None,
                    "noise": noise,
                    "d_std_unused": noise.startswith("Cd") and has_std,
                    "n_values": width,
                    "n_soundings_used": used,
                    "id_prior": _id_prior(h5py, group, data_id),
                    "reason": reason,
                }
            )
    if not rows:
        raise NotDataFile("no observed data")
    return n, rows


def read_inputs(
    data: Path, data_relative: str, prior: Path | None, prior_relative: str | None
) -> InversionInputs:
    """The facts of the DATA file `data` and (when given) the PRIOR `prior`; `NotDataFile` when `data` holds no
    observed data, the usual constant errors of `post_arrays._run` otherwise."""

    def from_data(h5py: Any, np: Any) -> tuple[int, list[dict[str, Any]]]:
        return _data_types(h5py, np, data)

    n, rows = _run(data, from_data)
    prior_d: dict[int, tuple[int, int, int]] = {}  # k -> (rows, columns, bytes)
    models: list[tuple[str, int, int, int]] = []  # key, rows, columns, bytes
    if prior is not None:

        def from_prior(h5py: Any, np: Any) -> None:
            with h5py.File(str(prior), "r") as f:
                for k, key in _sorted_keys(f, _KEY):
                    ds = _dataset(h5py, f, key)
                    if ds is not None and _numeric(ds) and len(ds.shape) in (1, 2) and ds.shape[0]:
                        cols = int(ds.shape[1]) if len(ds.shape) == 2 else 1
                        prior_d[k] = (int(ds.shape[0]), cols, _bytes(ds))
                for _, key in _sorted_keys(f, _MODEL):
                    ds = _dataset(h5py, f, key)
                    if ds is not None and _numeric(ds) and len(ds.shape) in (1, 2) and ds.shape[0]:
                        cols = int(ds.shape[1]) if len(ds.shape) == 2 else 1
                        models.append((key, int(ds.shape[0]), cols, _bytes(ds)))

        try:
            _run(prior, from_prior)
        except (NotPosterior, NotHdf5, UnreadableHdf5) as exc:
            raise PriorNotReadable("the PRIOR cannot be read") from exc
    types = []
    data_bytes = 0
    for row in rows:
        k = row["id_prior"]
        reason = row.pop("reason")
        found = prior_d.get(k)
        if prior is None or reason is not None:
            usable = False
        elif found is None:
            usable, reason = False, f"PRIOR has no /D{k}."
        elif row["noise"] != "multinomial" and found[1] != row["n_values"]:
            usable = False
            reason = (
                f"PRIOR /D{k} has {found[1]:,} values, DATA /D{row['id']} has {row['n_values']:,}."
            )
        else:
            usable = True
            data_bytes += found[2]
        types.append(
            InversionDataType(
                **row,
                noise_text=NOISE_TEXT[row["noise"]]
                + (" (d_std also present, not used)" if row["d_std_unused"] else ""),
                prior_key=f"D{k}",
                prior_values=found[1] if found else None,
                usable=usable,
                reason=reason,
            )
        )
    prior_n = None
    if prior_d:
        prior_n = next(iter(prior_d.values()))[0]
    elif models:
        prior_n = models[0][1]
    if prior is None:
        forward = "no_prior"
    elif not prior_d:
        forward = "no_forward_data"
    elif not any(t.usable for t in types):
        forward = "no_match"
    else:
        forward = "ok"
    return InversionInputs(
        data=data_relative,
        prior=prior_relative,
        n_soundings=n,
        data_types=types,
        prior_n=prior_n,
        prior_data_keys=[f"D{k}" for k in prior_d],
        prior_models=[m[0] for m in models],
        prior_data_bytes=data_bytes,
        prior_model_bytes=max((m[3] for m in models), default=0),
        prior_model_width=max((m[2] for m in models), default=0),
        forward=forward,  # type: ignore[arg-type]
        default_id_use=[t.id for t in types if t.usable],
        backend=inversion_rejection.resolve_backend(),
        jax_installed=inversion_rejection.jax_installed(),
        cores=cores(),
        default_ncpu=default_ncpu(),
        start_method=start_method(),
        preview_soundings=PREVIEW_SOUNDINGS,
    )
