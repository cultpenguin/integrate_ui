# Spike S3: schema-driven forms (ADR-0006)

Evidence for `docs/decisions/ADR-0006-forms.md`. Throwaway code, not product code, but it stays in the repo so the
numbers can be reproduced. `node_modules/` and `dist/` are git-ignored; `package-lock.json` is committed.

Re-run (from the repo root, Node 22, no sudo, nothing installed outside this folder):

```bash
uv run python spikes/s3-forms/specs.py              # pydantic ModuleSpec fragments -> schemas/*.json
uv run python spikes/s3-forms/discoverability.py    # signature vs **kwargs counts from docs/parity/api_snapshot.json
cd spikes/s3-forms && npm ci && node run.mjs        # bundle sizes + jsdom/axe checks -> results.json
```

- `specs.py`: the `ModuleSpec` field vocabulary (`param()` helper) and the three fragments.
- `src/custom.jsx` + `src/rules.js`: the ~100-line custom renderer and the shared rule evaluator.
- `src/rjsf.jsx`: `@rjsf/core` 6.11.0 glue (templates, widgets, `customValidate`).
- `run.mjs`: esbuild size measurement (minified, gzip) and a jsdom + axe-core 4.14.0 behaviour/a11y harness.
  It is not a browser test: no layout, no colour contrast, no real keyboard.
