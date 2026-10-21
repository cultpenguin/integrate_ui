"""The decision record (R80): the question, the probability, the region, the volumes and where they come from,
assembled from FINISHED jobs and rendered as a short Markdown report. Pure Python: it reads the typed results the
registry holds, never an array or a file. File BASE NAMES only; no folder, no absolute path.
"""

from datetime import UTC, datetime

from integrate_ui import __version__
from integrate_ui.adapter.library import library_info
from integrate_ui.jobs.errors import InvalidJobRequest, NoJobResult
from integrate_ui.jobs.models import (
    DecisionRecord,
    QueryJobRequest,
    RecordProvenance,
    RecordRegion,
    RecordRequest,
    VolumeJobRequest,
)
from integrate_ui.jobs.registry import Job, JobRegistry


def _cell(text: object) -> str:
    return str(text).replace("|", "\\|").replace("\n", " ")


def _table(header: list[str], rows: list[list[object]]) -> list[str]:
    lines = ["| " + " | ".join(header) + " |", "|" + "|".join("---" for _ in header) + "|"]
    return lines + ["| " + " | ".join(_cell(c) for c in row) + " |" for row in rows]


def _number(value: float | None, unit: str = "") -> str:
    if value is None:
        return "-"
    return f"{value:,.0f}{unit}" if abs(value) >= 1000 else f"{value:.4g}{unit}"


def build_record(registry: JobRegistry, request: RecordRequest) -> DecisionRecord:
    """The record of the finished jobs named by `request` (`NoSuchJob`, `NoJobResult`, `InvalidJobRequest`)."""
    query = _done(registry, request.query_job, "query")
    region = _done(registry, request.region_job, "region") if request.region_job else None
    volume = _done(registry, request.volume_job, "volume") if request.volume_job else None
    for other in (region, volume):
        if other is not None and other.post != query.post:
            raise InvalidJobRequest("jobs of different posteriors")
    assert isinstance(query.request, QueryJobRequest) and query.result is not None
    metric = None
    if volume is not None:
        assert isinstance(volume.request, VolumeJobRequest)
        metric = volume.request.metric
        if region is not None and volume.request.region.from_region_job not in (None, region.id):
            raise InvalidJobRequest("the volume is not of this region")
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
        record_region = RecordRegion(kind="lasso", n=v.n_in_region, area_m2=v.area_m2)
    plan = query.plan
    record = DecisionRecord(
        question=query.request.query,
        question_text=query.request.query.describe(),
        probability=query.result,
        region=record_region,
        volume=volume.volume_result if volume else None,
        volume_metric=metric,
        provenance=RecordProvenance(
            app_version=__version__,
            library_version=info.version,
            library_git_sha=info.git_sha,
            post_file=query.post.name,
            prior_file=_base(plan.prior_link),
            data_file=plan.data_name,
            n_soundings=plan.n_soundings,
            n_post=plan.n_post,
            created=datetime.now(UTC),
        ),
        library_calls=[
            *query.calls(),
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
    lines = ["# Decision record", "", "## Question", "", f"`{record.question_text}`", ""]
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
    if record.region is not None:
        r = record.region
        lines += ["## Region", ""]
        rows = [["kind", "coherent area" if r.kind == "coherent_area" else "lasso (hand drawn)"]]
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
