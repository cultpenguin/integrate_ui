"""The explore routes: the arrays of a posterior (POST) file for the map and section views (plan "Explore, slice 1").

- `GET /api/project/explore/summary` is a normal typed JSON model (`ExploreSummary`).
- `GET /api/project/explore/map`, `.../section` and `POST .../profile` answer raw bytes (`application/octet-stream`: little-endian
  float32, C order, ADR-0007) with the description of the array and of its colours in the compact JSON header
  `X-Array-Meta` (`MapMeta`, `SectionMeta`, `ProfileMeta` in `adapter/post_arrays.py`). They are sync routes
  (threadpool). The profile is a POST because its polyline (up to 200 vertices) does not fit a query string.
- Same rules as the other file routes: the path is project-relative (`ProjectService.resolve_file`), errors are the
  constant bodies of `api/project.py`, no response carries a path, the library or h5py text, `Cache-Control:
  no-store`. A valid query for something the file does not hold is the constant `409`; a malformed one the
  constant `422`.
- The PRIOR named by `f5_prior` (and the DATA named by `f5_data`) is looked up relative to the POST file's folder
  first, then as the other forms the library may have stored (see `_reference_candidates`), each as given and with
  `.h5`, through `resolve_file`: it must be a regular file inside the project without a symlink on the way.

This module never imports `integrate`.
"""

import contextlib
import math
import os
import posixpath
import re
from pathlib import Path, PurePath, PurePosixPath
from typing import Annotated, Any

from fastapi import APIRouter, Query, Response
from fastapi.exceptions import RequestValidationError
from pydantic import BaseModel, ConfigDict, Field, Strict, StrictInt, model_validator

from integrate_ui.adapter.post_arrays import (
    MAX_PROFILE_VERTICES,
    ExploreSummary,
    FindPrior,
    Located,
    PriorFoundBy,
    explore_map,
    explore_profile,
    explore_section,
    explore_sounding,
    summarize,
)
from integrate_ui.api.project import (
    _INVALID_REQUEST,
    _PATH_ERRORS,
    _RESPONSES,
    Service,
    _error,
    _mapped,
)
from integrate_ui.project.service import ProjectService

ARRAY_HEADER = "X-Array-Meta"
HEADER_TEXT = (
    "Compact JSON describing the body: dtype ('float32'), endianness ('little'), order ('C'), byteAlignment (4), "
    "shape, columns, clim [low, high], log (bool), cmap (name), lut (256 '#rrggbb' colours of the library "
    "colormap; for kind 'categorical' one colour per entry of the classes' colormap, value v maps to "
    "lut[min(n - 1, floor((v - clim[0]) / (clim[1] - clim[0]) * n))]), label, colour_source, kind ('continuous' or "
    "'categorical'), classes ([{id, name, colour}] of a categorical array), plus stride and n_total (map: point i is sounding i * stride of the file) "
    "or line, n_layers, z and z_source (section: columns after the named ones are the layer values) or n_layers, "
    "z, z_source, buffer, polyline_length, n_vertices and origin [x0, y0] (profile: x and y are relative to "
    "origin; columns after the named ones are the layer values) or blocks "
    "[{name, offset in float32 elements, shape}] with data_found, prior_found, has_stats and the scalars of the "
    "sounding (sounding; it also carries clim, log, cmap, lut, colour_source of its model). "
    "colour_defined_in_prior, clim_defined, cmap_defined say whether the PRIOR's /M{k} defines the colour scale "
    "(false: library default or data range). prior_file is the project-relative path of the PRIOR used for the "
    "colours, depths and classes (null: none) and prior_found_by how it was found: 'reference' (what the POST "
    "file's f5_prior means) or 'name' (a fallback: the same name at the project root or next to the POST file) "
    "(map, section, profile). Never an absolute path."
)

router = APIRouter(prefix="/project/explore", tags=["explore"], responses=_RESPONSES)

PathQuery = Annotated[
    str, Query(description="A POST (posterior) HDF5 file of the project, relative to its root.")
]
_NAME = r"^[A-Za-z][A-Za-z0-9_]{0,31}$"
ScalarQuery = Annotated[
    str | None,
    Query(
        pattern=_NAME, description="A per-sounding scalar of the summary's `scalars` (map only)."
    ),
]
ModelQuery = Annotated[
    int | None,
    Query(ge=1, le=99, description="The model `/M{model}` (the library's 1-based index)."),
]
StatQuery = Annotated[
    str | None, Query(pattern=_NAME, description="A statistic of the model, e.g. `Median`.")
]
LayerQuery = Annotated[
    int | None, Query(ge=0, le=100_000, description="0-based layer of the model (map only).")
]
# declared `int` (default `None`, so optional): the generated client type is `number`, not `number | null`, which keeps
# the web's `Record<string, string | number>` query builders valid
ClassQuery = Annotated[
    int,
    Query(
        ge=0,
        le=1_000_000,
        description="A class id of a discrete model (its `class_ids`): required with `stat=P`, refused otherwise.",
    ),
]
LineQuery = Annotated[int, Query(ge=0, le=2_000_000_000, description="A line id of the summary.")]
MAX_COORDINATE = 1e9  # m: far beyond any UTM coordinate, keeps the geometry finite
MAX_BUFFER = 1e7  # m
Coordinate = Annotated[
    float, Strict(), Field(ge=-MAX_COORDINATE, le=MAX_COORDINATE, allow_inf_nan=False)
]

# `Strict(False)` on the pair only so that a JSON array is a tuple (FastAPI validates the parsed body in Python mode);
# the coordinates themselves stay strict numbers
Vertex = Annotated[tuple[Coordinate, Coordinate], Strict(False)]


class ProfileRequest(BaseModel):
    """A profile along a polyline drawn on the map: the soundings within `buffer` m of it, with all layers of one
    statistic (the library's `plot_profile(..., ii=find_points_along_line_segments(X, Y, Xl, Yl, tolerance=buffer))`).
    """

    model_config = ConfigDict(extra="forbid", strict=True)

    path: str = Field(
        max_length=4096,
        description="A POST (posterior) HDF5 file of the project, relative to its root.",
    )
    model: Annotated[StrictInt, Field(ge=1, le=99)] = Field(
        description="The model `/M{model}` (the library's 1-based index)."
    )
    stat: str = Field(pattern=_NAME, description="A statistic of the model, e.g. `Median`.")
    class_id: Annotated[StrictInt, Field(ge=0, le=1_000_000)] | None = Field(
        default=None,
        description="A class id of a discrete model (its `class_ids`): required with `stat=P`, refused otherwise.",
    )
    polyline: list[Vertex] = Field(
        min_length=2,
        max_length=MAX_PROFILE_VERTICES,
        description="The vertices `[x, y]` of the polyline (UTM, m, finite), 2 to 200; segment k joins vertex k and k+1.",
    )
    buffer: float = Field(
        gt=0.0,
        le=MAX_BUFFER,
        allow_inf_nan=False,
        description="Half-width [m] of the corridor: soundings at most this far from the polyline are in the profile.",
    )

    @model_validator(mode="after")
    def _class_with_p(self) -> "ProfileRequest":
        if (self.stat == "P") != (self.class_id is not None):
            raise ValueError("class_id goes with stat=P and only with it")
        if not all(math.isfinite(v) for vertex in self.polyline for v in vertex):
            raise ValueError("the polyline must be finite")
        return self


_ABSENT = _error(
    409,
    "The file is not a posterior with the needed arrays (or the requested scalar, model, statistic, layer or "
    "line is not in it), or it could not be read.",
)
_COMMON = {
    **_PATH_ERRORS,
    **_INVALID_REQUEST,
    **_ABSENT,
    **_error(415, "The file is not an HDF5 file."),
    **_error(503, "The INTEGRATE library cannot be imported."),
}


def _binary(description: str) -> dict[int | str, dict[str, Any]]:
    return {
        200: {
            "description": description,
            "content": {
                "application/octet-stream": {"schema": {"type": "string", "format": "binary"}}
            },
            "headers": {ARRAY_HEADER: {"description": HEADER_TEXT, "schema": {"type": "string"}}},
        }
    }


_WINDOWS_ABSOLUTE = re.compile(r"^(?:[A-Za-z]:/|//)")


def _inside(text: str) -> str | None:
    """`text` (a `/` path) normalised lexically, or `None` when it climbs out of its base through `..`."""
    normal = posixpath.normpath(text)
    return None if normal == ".." or normal.startswith("../") else normal


def _reference_candidates(
    service: ProjectService, folder: PurePosixPath, name: str
) -> list[tuple[str, PriorFoundBy]]:
    """Project-relative places where the file `name` (an `f5_prior` / `f5_data` attribute) may be, in order, each
    with how it relates to the reference: `reference` (what the attribute means: relative to the POST file's folder,
    or the absolute path itself) or `name` (a fallback: the same relative path or name at the project root, or the
    same file name next to the POST file).

    The library writes these attributes exactly as its caller passed the file name, so a real project holds bare
    names (the usual case), paths relative to the POST file's folder (the library's own `get_prior_model_info` reads
    them so), paths relative to the folder the script ran in (here: the project root), absolute paths, and
    Windows paths. In order: relative to the POST file's folder (`..` allowed while it stays inside the project);
    an absolute path that lies inside the project; a relative path from the project root; for an absolute path
    that is not inside the project (a project copied from another machine) the same file name next to the POST
    file. Every candidate still goes through `resolve_file` (inside the project, regular file, no symlink).
    """
    text = name.replace("\\", "/")
    absolute = text.startswith("/") or _WINDOWS_ABSOLUTE.match(text) is not None
    found: list[tuple[str | None, PriorFoundBy]] = []
    if absolute:
        with contextlib.suppress(ValueError):  # not below the project root
            below = PurePath(os.path.normpath(name)).relative_to(service.root().path)
            found.append((_inside(below.as_posix()), "reference"))
        found.append(((folder / PurePosixPath(text).name).as_posix(), "name"))
    else:
        found.append((_inside((folder / text).as_posix()), "reference"))
        found.append((_inside(text), "name"))
    unique: dict[str, PriorFoundBy] = {}
    for place, by in found:
        if place and place != "." and place not in unique:
            unique[place] = by
    return list(unique.items())


class _ProjectFinder:
    """`find(f5_prior) -> real path | None` (see `_reference_candidates`), each place as written and with `.h5`;
    `locate` also says where it was found (project-relative) and how (`Located`)."""

    def __init__(self, service: ProjectService, relative: str) -> None:
        self._service = service
        self._folder = PurePosixPath(relative).parent

    def locate(self, name: str) -> Located | None:
        for place, by in _reference_candidates(self._service, self._folder, name):
            for candidate in (place, f"{place}.h5"):
                with contextlib.suppress(
                    Exception
                ):  # not found, outside, a symlink, not a regular file
                    return Located(self._service.resolve_file(candidate), candidate, by)
        return None

    def __call__(self, name: str) -> Path | None:
        found = self.locate(name)
        return None if found is None else found.path


def _prior_finder(service: ProjectService, relative: str) -> FindPrior:
    """The resolver of the files a POST file names (`_ProjectFinder`), for the adapter's `find_prior`."""
    return _ProjectFinder(service, relative)


def _invalid() -> RequestValidationError:
    return RequestValidationError([])  # the app answers the constant 422 body


def _check_class(stat: str | None, class_id: int | None) -> None:
    """`class_id` goes with `stat=P` and only with it: anything else is a malformed query (constant 422)."""
    if (stat == "P") != (class_id is not None):
        raise _invalid()


def _array(result: Any) -> Response:
    return Response(
        content=result.body,
        media_type="application/octet-stream",
        headers={
            ARRAY_HEADER: result.meta.model_dump_json(),
            "Access-Control-Expose-Headers": ARRAY_HEADER,
            "Cache-Control": "no-store",
        },
    )


@router.get("/summary", response_model=ExploreSummary, responses=_COMMON)
def explore_summary_route(service: Service, path: PathQuery, response: Response) -> ExploreSummary:
    """Structure of a posterior for the explore views: size, extent, lines, scalars, models, depths.

    Reads coordinates and line numbers only (never a statistics array). `models[].depth` comes from the PRIOR named
    by the file's `f5_prior` when it is a regular file inside the project, else `source` is `none`.
    """
    response.headers["Cache-Control"] = "no-store"
    with _mapped():
        file = service.resolve_file(path)
        return summarize(file, _prior_finder(service, path))


@router.get(
    "/map",
    response_class=Response,
    responses={**_binary("Float32 `[4, M]`: x, y, value, line_id."), **_COMMON},
)
def explore_map_route(
    service: Service,
    path: PathQuery,
    scalar: ScalarQuery = None,
    model: ModelQuery = None,
    stat: StatQuery = None,
    layer: LayerQuery = None,
    class_id: ClassQuery = None,  # type: ignore[assignment]
) -> Response:
    """One value per sounding at its coordinates: a scalar (`scalar=`), or a statistic at a layer
    (`model=&stat=&layer=`); exactly one of the two forms, else a constant `422`.

    For a discrete model (summary `is_discrete`) `stat` is `Mode`, `Entropy` or `P`; `P` needs `class_id`, which is
    refused with any other statistic and with `scalar=` (constant `422`); an unknown class id is the constant `409`.

    Raw little-endian float32, shape `[4, M]` (rows `x, y, value, line_id`), `X-Array-Meta` as documented. Above
    200,000 soundings the server takes every `stride`-th sounding; point `i` is sounding `i * stride` of the file.
    NaN marks a missing value. Colours (`lut`, `clim`, `log`) are the library's for this kind of data.
    """
    by_scalar = scalar is not None
    by_statistic = None not in (model, stat, layer)
    if by_scalar == by_statistic or (
        by_scalar and any(v is not None for v in (model, stat, layer, class_id))
    ):
        raise _invalid()
    _check_class(stat, class_id)
    with _mapped():
        file = service.resolve_file(path)
        result = explore_map(
            file,
            _prior_finder(service, path),
            scalar=scalar,
            model=model,
            stat=stat,
            layer=layer,
            class_id=class_id,
        )
    return _array(result)


@router.get(
    "/section",
    response_class=Response,
    responses={
        **_binary(
            "Float32 `[n, 3 + L]`: distance, elevation, sounding_index, then L layer values."
        ),
        **_COMMON,
    },
)
def explore_section_route(
    service: Service,
    path: PathQuery,
    line: LineQuery,
    model: Annotated[int, Query(ge=1, le=99, description="The model `/M{model}`.")],
    stat: Annotated[
        str, Query(pattern=_NAME, description="A statistic of the model, e.g. `Median`.")
    ],
    class_id: ClassQuery = None,  # type: ignore[assignment]
) -> Response:
    """The soundings of one line, in file order, with all layers of one statistic.

    Raw little-endian float32, shape `[n, 3 + L]`: `distance` (m, cumulative euclidean), `elevation` (m, NaN when
    absent), `sounding_index` (index into the file), then the `L` layer values. At most 20,000 soundings and 1,000
    layers (else `409`). `X-Array-Meta` carries `z` (layer depths from the PRIOR, or null) and the colours.

    For a discrete model `stat` is `Mode` (class ids, `kind: categorical`, `lut` = the classes' colours, `classes`),
    `Entropy` (0..1) or `P` with the required `class_id` (probability of that class, 0..1). An unknown class id or
    a statistic the model does not hold is the constant `409`; `class_id` without `stat=P` (or `P` without it) `422`.
    """
    _check_class(stat, class_id)
    with _mapped():
        file = service.resolve_file(path)
        result = explore_section(
            file, _prior_finder(service, path), line=line, model=model, stat=stat, class_id=class_id
        )
    return _array(result)


@router.post(
    "/profile",
    response_class=Response,
    responses={
        **_binary(
            "Float32 `[n, 7 + L]`: distance, x, y (relative to the meta's origin), elevation, sounding_index, "
            "offset, line_id, then L layer values."
        ),
        **_COMMON,
    },
)
def explore_profile_route(service: Service, body: ProfileRequest) -> Response:
    """The soundings within `buffer` m of a drawn polyline, sorted along it, with all layers of one statistic.

    The selection and `offset` (m, distance from the sounding to its closest segment) are the library's
    `find_points_along_line_segments(X, Y, Xl, Yl, tolerance=buffer)`; `distance` (m) is the chainage of the
    sounding's projection onto that segment: the length of the segments before it plus the position along it.

    Raw little-endian float32, shape `[n, 7 + L]`: `distance`, `x`, `y` (m, relative to the meta's `origin`
    `[x0, y0]`, the first vertex rounded to whole metres: `x = UTMX - x0`, `y = UTMY - y0`), `elevation` (m, NaN when
    absent), `sounding_index` (index into the file), `offset`, `line_id` (the sounding's LINE, NaN when the file has
    none), then the `L` layer values; rows sorted by `distance`, ties by `sounding_index`. No sounding within the
    buffer is a `200` with `n = 0`. At most 20,000 soundings and 1,000 layers (else the constant `409`).
    `X-Array-Meta` (`ProfileMeta`) carries `z` (layer depths from the PRIOR, or null), `buffer`, `polyline_length`
    (m), `n_vertices`, `origin`, the colours, and `prior_file` / `prior_found_by` (the PRIOR used, project-relative,
    and whether `f5_prior` names it or a fallback found a file of that name).

    Same statistics as `/section`: for a discrete model `Mode`, `Entropy` or `P` with the required `class_id`. An
    unknown class id or a statistic the model does not hold is the constant `409`; `class_id` without `stat=P` (or
    `P` without it), fewer than 2 or more than 200 vertices, a non-finite coordinate or a buffer that is not
    positive is the constant `422`.
    """
    with _mapped():
        file = service.resolve_file(body.path)
        result = explore_profile(
            file,
            _prior_finder(service, body.path),
            model=body.model,
            stat=body.stat,
            polyline=[(float(x), float(y)) for x, y in body.polyline],
            buffer=body.buffer,
            class_id=body.class_id,
        )
    return _array(result)


@router.get(
    "/sounding",
    response_class=Response,
    responses={
        **_binary(
            "Float32 blocks (see `blocks` in `X-Array-Meta`): d_obs [G], d_std [G], d_pred [nr, G], models [nr, L], "
            "post_median [L], post_std [L], z [L], d_prior [nr_prior, G] last (a discrete model: post_mode [L], post_entropy [L], post_p [classes, L] "
            "instead of post_median and post_std, kind 'categorical', classes); blocks whose source is missing are left out."
        ),
        **_COMMON,
    },
)
def explore_sounding_route(
    service: Service,
    path: PathQuery,
    index: Annotated[
        int, Query(ge=0, le=2_000_000_000, description="Sounding index in the POST file.")
    ],
    nr: Annotated[
        int, Query(ge=1, le=500, description="Accepted realizations to return (first of i_use).")
    ] = 100,
    model: Annotated[int, Query(ge=1, le=99, description="The model `/M{model}`.")] = 1,
    nr_prior: Annotated[
        int,
        Query(
            ge=0,
            le=500,
            description="Random PRIOR realizations (`/D1` rows) for the block `d_prior`; 0 = none.",
        ),
    ] = 100,
) -> Response:
    """The observed data with its noise, the data predicted by the accepted prior realizations, their models and
    the posterior statistic for ONE sounding, as the library's `plot_data_prior_post` reads them.

    One raw little-endian float32 body; `X-Array-Meta.blocks` lists `{name, offset (float32 elements), shape}`.
    The DATA and PRIOR files are those named by the POST file (`f5_data`, `f5_prior`) next to it; when one is not
    found inside the project the blocks that need it are left out and `data_found` / `prior_found` are false
    (still 200). Realizations are `i_use[index, :nr]` in stored order (duplicates kept), clipped so that the body
    stays near 2 MB (`nr_returned` says how many). An index outside the file is the constant `409`.

    A discrete model (`kind: categorical`, `classes` in the meta) returns its class ids in `models` and the stored
    `Mode`, `Entropy` and `P` rows as `post_mode`, `post_entropy`, `post_p` (classes on the first axis, in the order
    of the PRIOR's `class_id`) instead of the median and std blocks.

    The last block `d_prior [nr_prior_returned, G]` is a random sample of the PRIOR's `/D1` rows (as the library's
    "d_prior" lines): distinct rows, the same sample for the same request (`prior_sample_seed` in the meta, derived
    from the POST path, the PRIOR's size and mtime, the sounding and `nr_prior`), clipped to the prior size and the
    body size cap; omitted (`nr_prior_returned` 0) when the PRIOR or its `/D1` is missing or does not fit `d_obs`.
    """
    with _mapped():
        file = service.resolve_file(path)
        result = explore_sounding(
            file,
            _prior_finder(service, path),
            index=index,
            nr=nr,
            model=model,
            nr_prior=nr_prior,
            sample_key=PurePosixPath(path).as_posix(),
        )
    return _array(result)
