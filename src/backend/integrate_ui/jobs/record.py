"""The decision record (R80): the question, the probability, the region, the volumes and where they come from,
assembled from FINISHED jobs and rendered as a short Markdown report. Pure Python: it reads the typed results the
registry holds, never an array or a file. File BASE NAMES only; no folder, no absolute path.
"""

from datetime import UTC, datetime
from pathlib import Path
from typing import NamedTuple

from integrate_ui import __version__
from integrate_ui.adapter.library import library_info
from integrate_ui.adapter.query_worker import MASK, RESULT
from integrate_ui.jobs.errors import InvalidJobRequest, NoJobResult
from integrate_ui.jobs.models import (
    DecisionRecord,
    QueryJobRequest,
    QueryResult,
    RecordProvenance,
    RecordRegion,
    RecordRequest,
    VolumeJobRequest,
)
from integrate_ui.jobs.registry import Job, JobRegistry
from integrate_ui.project.paths import ProjectRoot
from integrate_ui.project.results import ArraySource
from integrate_ui.project.results_models import (
    SavedArrays,
    SaveDecisionRequest,
    SavedInput,
    SavedInputs,
    SavedQuestion,
    SavedRecord,
    SavedRegion,
)
from integrate_ui.project.text import clean_text


def _cell(text: object) -> str:
    return str(text).replace("|", "\\|").replace("\n", " ")


def _table(header: list[str], rows: list[list[object]]) -> list[str]:
    lines = ["| " + " | ".join(header) + " |", "|" + "|".join("---" for _ in header) + "|"]
    return lines + ["| " + " | ".join(_cell(c) for c in row) + " |" for row in rows]


def _number(value: float | None, unit: str = "") -> str:
    if value is None:
        return "-"
    return f"{value:,.0f}{unit}" if abs(value) >= 1000 else f"{value:.4g}{unit}"


class FinishedJobs(NamedTuple):
    """The finished jobs of one decision, checked to belong together (same POST, the volume of the region). A
    volume of the whole survey (or of a lasso) needs no question: `query` is then None and `volume` is not."""

    query: Job | None
    region: Job | None
    volume: Job | None

    @property
    def first(self) -> Job:
        """The job that names the POST and its inputs: the question, else the volume."""
        job = self.query or self.volume
        assert job is not None
        return job


def finished_jobs(
    registry: JobRegistry, query_job: str | None, region_job: str | None, volume_job: str | None
) -> FinishedJobs:
    """The finished jobs by id (`NoSuchJob`, `NoJobResult`, `InvalidJobRequest`)."""
    query = _done(registry, query_job, "query") if query_job else None
    region = _done(registry, region_job, "region") if region_job else None
    volume = _done(registry, volume_job, "volume") if volume_job else None
    if query is None and (volume is None or region is not None):
        raise InvalidJobRequest("a record needs a question or a volume")
    first = query or volume
    assert first is not None
    for other in (region, volume):
        if other is not None and other.post != first.post:
            raise InvalidJobRequest("jobs of different posteriors")
    if volume is not None:
        assert isinstance(volume.request, VolumeJobRequest)
        if region is not None and volume.request.region.from_region_job not in (None, region.id):
            raise InvalidJobRequest("the volume is not of this region")
    return FinishedJobs(query, region, volume)


def build_record(registry: JobRegistry, request: RecordRequest) -> DecisionRecord:
    """The record of the finished jobs named by `request` (`NoSuchJob`, `NoJobResult`, `InvalidJobRequest`)."""
    jobs = finished_jobs(registry, request.query_job, request.region_job, request.volume_job)
    query, region, volume = jobs
    if query is not None:
        assert isinstance(query.request, QueryJobRequest) and query.result is not None
    metric = None
    if volume is not None:
        assert isinstance(volume.request, VolumeJobRequest)
        metric = volume.request.metric
    info = library_info()
    record_region = None
    if region is not None and region.region_result is not None:
        r = region.region_result
        record_region = RecordRegion(
            kind="coherent_area",
            n=r.n,
            area_m2=r.area_m2,
            p_min=r.p_min,
            seed_index=r.seed,
            max_area_m2=r.max_area_m2,
            n_polygon_vertices=r.n_vertices,
        )
    elif volume is not None and volume.volume_result is not None:
        v = volume.volume_result
        kind = "whole_area" if v.region_source == "whole" else "lasso"
        record_region = RecordRegion(kind=kind, n=v.n_in_region, area_m2=v.area_m2)
    first = jobs.first
    plan = first.plan
    spec = query.request.query if query is not None else None  # type: ignore[union-attr]
    record = DecisionRecord(
        question=spec,
        question_text=spec.describe() if spec is not None else None,
        probability=query.result if query is not None else None,
        region=record_region,
        volume=volume.volume_result if volume else None,
        volume_metric=metric,
        provenance=RecordProvenance(
            app_version=__version__,
            library_version=info.version,
            library_git_sha=info.git_sha,
            post_file=first.post.name,
            prior_file=_base(plan.prior_link),
            data_file=plan.data_name,
            n_soundings=plan.n_soundings,
            n_post=plan.n_post,
            created=datetime.now(UTC),
        ),
        library_calls=[
            *(query.calls() if query else []),
            *(region.calls() if region else []),
            *(volume.calls() if volume else []),
        ],
        notes=request.notes,
        markdown="",
    )
    return record.model_copy(update={"markdown": markdown(record)})


def _base(name: str | None) -> str | None:
    return name.replace("\\", "/").rsplit("/", 1)[-1] if name else None


def _done(registry: JobRegistry, job_id: str, kind: str) -> Job:
    job = registry.job(job_id)  # NoSuchJob
    if job.kind != kind or job.state != "done":
        raise NoJobResult("the job has no result")
    return job


def markdown(record: DecisionRecord) -> str:
    """A short readable report of `record`: tables, no HTML."""
    p, prov = record.probability, record.provenance
    lines = ["# Decision record", ""]
    if record.question is not None and p is not None:
        lines += _question_lines(record, p)
    lines += _region_volume_lines(record)
    lines += ["## Provenance", ""]
    lines += _table(
        ["item", "value"],
        [
            ["integrate-ui", prov.app_version],
            [
                "integrate library",
                f"{prov.library_version or '-'} ({prov.library_git_sha or 'no git sha'})",
            ],
            ["posterior file", prov.post_file],
            ["prior file", prov.prior_file or "-"],
            ["data file", prov.data_file or "-"],
            ["soundings / realizations", f"{prov.n_soundings} / {prov.n_post}"],
            ["created (UTC)", prov.created.strftime("%Y-%m-%d %H:%M:%S")],
        ],
    )
    lines += ["", "## Library calls", ""] + [f"1. `{c}`" for c in record.library_calls]
    if record.notes.strip():
        lines += ["", "## Notes", "", "```text", record.notes.strip().replace("```", "'''"), "```"]
    return "\n".join(lines) + "\n"


def _question_lines(record: DecisionRecord, p: QueryResult) -> list[str]:
    assert record.question is not None
    lines = ["## Question", "", f"`{record.question_text}`", ""]
    rows = []
    for i, c in enumerate(record.question.constraints, 1):
        what = (
            f"class {', '.join(map(str, c.classes))}"
            if c.classes
            else f"value {c.value_comparison} {_number(c.value_threshold)}"
        )
        window = f"{_number(c.depth_min)} - {_number(c.depth_max)} m"
        rows.append(
            [
                i,
                f"M{c.im}",
                what,
                c.thickness_mode,
                f"{c.thickness_comparison} {_number(c.thickness_threshold)} m",
                window,
                "yes" if c.negate else "no",
            ]
        )
    lines += _table(
        ["#", "model", "selects", "thickness", "must be", "depth window", "negated"], rows
    )
    lines += ["", "All constraints must hold (AND).", "", "## Probability", ""]
    lines += _table(
        ["soundings", "mean P", "soundings with P > 0.5", "min P", "max P"],
        [[p.n, _number(p.mean), p.n_above_half, _number(p.min), _number(p.max)]],
    )
    lines += [
        "",
        f"Histogram of P ({len(p.histogram)} equal bins over 0..1): "
        + ", ".join(map(str, p.histogram)),
        "",
    ]
    if p.n_not_inverted:
        lines += [
            (
                f"{p.n_not_inverted} of {p.n} soundings were not inverted in this run: they have no P and "
                "are left out (of the summary, the region and the volume)."
            ),
            "",
        ]
    return lines


_REGION_KIND = {
    "coherent_area": "coherent area",
    "lasso": "lasso (hand drawn)",
    "whole_area": "whole survey",
}


def _region_volume_lines(record: DecisionRecord) -> list[str]:
    lines: list[str] = []
    if record.region is not None:
        r = record.region
        lines += ["## Region", ""]
        rows: list[list[object]] = [["kind", _REGION_KIND[r.kind]]]
        rows += [["soundings", r.n], ["area", _number(r.area_m2, " m2")]]
        if r.kind == "coherent_area":
            rows += [["p_min", _number(r.p_min)], ["seed (file index)", r.seed_index]]
            rows += [["max area", _number(r.max_area_m2, " m2")]]
            rows += [["polygon vertices", r.n_polygon_vertices]]
        lines += _table(["item", "value"], rows) + [""]
    if record.volume is not None and record.volume_metric is not None:
        v = record.volume
        lines += ["## Volume", "", f"Metric: `{record.volume_metric.describe()}`", ""]
        rows = [
            [f"p{p_:g}", _number(vol, " m3"), _number(t, " m")]
            for p_, vol, t in zip(v.percentiles, v.volumes_m3, v.mean_thickness_m, strict=True)
        ]
        lines += _table(["percentile", "volume", "mean thickness (volume / area, derived)"], rows)
        lines += [
            "",
            f"Summed over {v.n_in_region} soundings, {_number(v.area_m2, ' m2')}; {v.n_nan} NaN values counted as 0.",
            "",
        ]
        if v.n_not_inverted:
            lines += [
                f"{v.n_not_inverted} soundings of the region were not inverted in this run and are left out.",
                "",
            ]
    return lines


def _inside(root: ProjectRoot, file: Path) -> str:
    """The project-relative `/` path of the real file `file`; `InvalidJobRequest` when it is not inside."""
    try:
        return file.relative_to(root.path).as_posix()
    except ValueError:
        raise InvalidJobRequest("the file is not in the open project") from None


def build_saved(
    registry: JobRegistry, root: ProjectRoot, body: SaveDecisionRequest
) -> tuple[SavedRecord, ArraySource]:
    """The record to save (`id`, `created` and `arrays` are set by the store) and where its arrays come from.

    The jobs belong to the open project (the registry is cleared when the project changes); the POST is checked to
    be unchanged since the query ran (`NotPosterior`), the paths are made project-relative from the real files.
    """
    query, region, volume = finished_jobs(
        registry, body.query_job, body.region_job, body.volume_job
    )
    if query is None:
        raise InvalidJobRequest("a saved decision needs a question")
    assert isinstance(query.request, QueryJobRequest) and query.result is not None
    registry.ensure_unchanged(query)
    if volume is not None:
        assert isinstance(volume.request, VolumeJobRequest)
        if volume.request.region.from_region_job is not None and region is None:
            raise InvalidJobRequest("the volume needs its region job")
        if volume.request.region.whole:
            raise InvalidJobRequest("saving a volume of the whole survey is not supported yet")
    plan, info = query.plan, library_info()
    inputs = SavedInputs(
        post=SavedInput(path=_inside(root, query.post), size=query.stat[0], mtime_ns=query.stat[1])
    )
    if plan.prior_target is not None and plan.prior_stat is not None:
        inputs.prior = SavedInput(
            path=_inside(root, plan.prior_target),
            size=plan.prior_stat[0],
            mtime_ns=plan.prior_stat[1],
        )
    if plan.data_target is not None and plan.data_stat is not None:
        inputs.data = SavedInput(
            path=_inside(root, plan.data_target), size=plan.data_stat[0], mtime_ns=plan.data_stat[1]
        )
    saved_region = None
    source = ArraySource(p_file=query.private / RESULT, n=plan.n_soundings)
    if region is not None and region.region_result is not None and region.polygon is not None:
        r = region.region_result
        saved_region = SavedRegion(
            kind="coherent",
            n=r.n,
            area_m2=r.area_m2,
            p_min=r.p_min,
            seed=r.seed,
            max_area_m2=r.max_area_m2,
            polygon_vertices=r.n_vertices,
            simplify_tolerance_m=r.simplify_tolerance_m,
        )
        source = ArraySource(
            source.p_file,
            source.n,
            mask_file=region.private / MASK,
            rings=tuple(tuple((p[0], p[1]) for p in ring) for ring in region.polygon.rings),
        )
    elif volume is not None and volume.volume_result is not None:
        assert isinstance(volume.request, VolumeJobRequest)
        v = volume.volume_result
        saved_region = SavedRegion(kind="indices", n=v.n_in_region, area_m2=v.area_m2)
        indices = volume.request.region.indices
        assert indices is not None
        source = ArraySource(source.p_file, source.n, mask_indices=tuple(indices))
    metric = volume.request.metric if volume is not None else None  # type: ignore[union-attr]
    percentiles = volume.request.percentiles if volume is not None else None  # type: ignore[union-attr]
    text = query.request.query.describe()
    title = clean_text(body.title).strip() or text[:120]
    record = SavedRecord(
        id="pending",
        title=title,
        notes=body.notes,
        created=datetime.now(UTC),
        question=SavedQuestion(
            constraints=query.request.query.constraints,
            metric=metric,
            percentiles=percentiles,
            text=text,
        ),
        probability=query.result,
        region=saved_region,
        volumes=volume.volume_result if volume else None,
        inputs=inputs,
        n_soundings=plan.n_soundings,
        n_post=plan.n_post,
        app_version=__version__,
        library_version=info.version,
        library_git_sha=info.git_sha,
        library_calls=[
            *query.calls(),
            *(region.calls() if region else []),
            *(volume.calls() if volume else []),
        ],
        parent_id=body.parent_id,
        arrays=SavedArrays(
            file="pending.npz", n=plan.n_soundings, has_region_mask=False, n_rings=0
        ),
    )
    return record, source
