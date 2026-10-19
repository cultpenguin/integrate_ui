# integrate-ui

A project-centric workbench UI for [`integrate_module`](https://github.com/AUProbGeo/integrate_module),
the Python library for localized probabilistic data integration (electromagnetic inversion with
prior information).

Open a project folder, see the lineage of its data and results (DATA, PRIOR, PRIOR+forward,
POSTERIOR), explore results through linked views, run the pipeline from schema-driven forms, and
turn posterior probabilities into decisions. Everything the UI does is also available through an
API, a CLI and exported Python.

Status: **pre-alpha**. Nothing here is usable yet.

Local development needs a sibling checkout of `integrate_module` at `../integrate_module`, at the commit
pinned in [`docs/parity/UPSTREAM.md`](docs/parity/UPSTREAM.md) (`UPSTREAM_SHA`):

```bash
git clone https://github.com/AUProbGeo/integrate_module.git ../integrate_module
git -C ../integrate_module checkout 0b5e6bffa73bc6198938852d5c6cbf816fcc2a28
```

The pin file is authoritative: when it changes, check out the new SHA there. Without this checkout `uv sync` fails.

### Working in a git worktree

`pyproject.toml` points at the library with the path source `../integrate_module`, which `uv` resolves from the
project root. A git worktree of this repository must therefore sit next to `integrate_module`, as a sibling of
this checkout; anywhere else `uv sync` fails with "Distribution not found". Create one with:

```bash
git worktree add ../integrate_ui-<topic> -b agent/<role>/<topic>
```

## Running the UI

Today (development setup) you start two things: the Python backend and the web UI's dev server.
You need [uv](https://docs.astral.sh/uv/) and, for the web UI only, Node.js 22 with npm (see below).

First time only:

```bash
uv sync                          # Python environment
npm --prefix src/web ci          # web UI dependencies (downloads once into src/web/node_modules)
```

Every time, in two terminals:

```bash
uv run integrate-ui serve        # terminal 1: backend API on http://127.0.0.1:8000
npm --prefix src/web run dev     # terminal 2: web UI, prints its address (normally http://localhost:5173)
```

Open the address printed by terminal 2 in your browser. The dev server forwards `/api` requests to the
backend, so both terminals must be running. The page is still a skeleton: it only shows the library
version (for example "integrate 1.0.0"). To check the backend alone, open
http://127.0.0.1:8000/api/health.

### What npm is for

npm is the package and build tool of Node.js. The web UI is written in TypeScript and React; npm
downloads its dependencies and compiles that source into plain HTML, JavaScript and CSS files that any
browser runs. The compiled UI does not need Node or npm at run time.

So npm is a **developer** tool, not something an end user should need. The plan is that a release
ships the already compiled UI inside the Python package and `integrate-ui serve` serves it, so that
`integrate-ui serve` is the only command (no Node, no npm, no second terminal). That is **not
implemented yet**: `serve` currently starts the API only (follow-up recorded in
[ADR-0004](docs/decisions/ADR-0004-desktop-shell.md)). Until then, the two-terminal workflow above is
required.

## More

- Working agreement for contributors and AI agents: [AGENT.md](AGENT.md)
- Plan and architecture: [docs/PLAN.md](docs/PLAN.md)
- Architecture decisions: [docs/decisions/](docs/decisions/)

License: MIT. See [LICENSE](LICENSE).
