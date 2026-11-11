# Golden reference: generic prior (seed and Copy as Python)

ADR-0014 makes a seed reproduce a prior through `np.random.seed(seed)` before the library call, and makes the
Copy-as-Python text the call the app makes. Both hold only while the library draws every random number from numpy's
global generator ("Known limits"). This golden catches a change at the next pin bump.

| File | What it is |
|---|---|
| `make_prior_reference.py` | Generator. One small case per offered generator (N = 200, `z_max` = 30, a fixed seed), layered twice: its chi2 branch and its `RHO_dist='lognormal'` marginal (works since `db571a7`). It asks the app's `POST /api/modules/{id}/call` (`create_app` + `TestClient`, a temporary empty project) for the Copy-as-Python text, runs that text as a plain script in an empty temporary folder and fingerprints the `/M*` datasets of the file. |
| `prior_reference.json` | Output, about 20 KB: per case the request, the call line, the Python text and per dataset `shape`, `dtype`, `sha256`, `head` (the first two realizations, NaN as null), `sum` (float64, NaN ignored), `nan_count`. |
| `test_prior_reference.py` | Pytest. |

## What is compared

- `test_the_call_route_still_gives_the_committed_python`: the text is unchanged, byte for byte (it is what every file's
  provenance stores).
- `test_the_python_text_as_a_plain_script_reproduces_the_reference` (slow, one per case): the committed text,
  run as a script, gives the committed fingerprints. Shapes, dtypes and NaN counts exactly; values to 1e-6 relative.
  The SHA-256 is not compared across machines (a different SIMD or BLAS path may move a last bit of a float32), a
  changed draw moves the values by far more.
- `test_a_job_run_and_its_python_text_write_the_same_bytes_and_a_rerun_of_the_seed_too` (slow): for every generator
  through the app's job (worker, staging write path): the provenance's call is the text, the file's `/M*` bytes equal
  **exactly** those of the text run as a script and those of a second job with the same seed (placed at `_2`), and the
  fingerprints match the reference.

Not repeated here: `tests/backend/test_module_jobs.py` covers the uniform branch of layered for the same-seed
rerun and the script-reproduces-the-file check, plus the write path itself (cancel, failure, collision, read-only).

## Regenerate

```bash
uv run python tests/golden/prior_generic/make_prior_reference.py
uv run pytest tests/golden/prior_generic -q -W error
```

A failure after a library pin bump means the same seed no longer gives the same prior: find out why (a new random
generator? a changed draw order?) and record it in `docs/parity/` before regenerating. A failure of the call-text
test after a backend change means every new file's provenance text changes: review it with core-dev.
`meta` (versions) is not compared.

## History

- 2026-11-12, pin `df8eda6` to `db571a7` (both 1.0.2; `docs/parity/UPSTREAM.md`, inventory
  `docs/parity/modules/prior-generic.md` section 0). Only blocky changed, and the library explains both parts: its spec
  no longer sends `RHO_ref` (the call line loses `RHO_ref=100.0`), and the top layer is now drawn log-uniform on
  `[RHO_min, RHO_max]` instead of fixed at `RHO_ref`, so `/M1` and `/M2` moved (`M1.head[0]` 100.0 to 2.4587, `/M1`
  sum 871250 to 461895); core-dev confirmed `RHO_ref` no longer affects `/M*`. Layered (chi2), smooth and sharp kept
  their call text and fingerprints. New case `layered_lognormal` (`RHO_mean` 100, `RHO_std` 80, seed 14142).
