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

You need [uv](https://docs.astral.sh/uv/). Node.js 22 with npm is needed only to build or change the web UI
(see "What npm is for" below), never to run a released version.

### From a source checkout (contributors)

First time only:

```bash
uv sync                          # Python environment
npm --prefix src/web ci          # web UI dependencies (downloads once into src/web/node_modules)
npm --prefix src/web run build   # compiles the UI into src/web/dist (repeat after changing the UI)
```

Then one command serves the UI and the API together:

```bash
uv run integrate-ui serve        # UI and API on http://127.0.0.1:8000
```

Open the link on the `open:` line (see the token below). `--port 0` picks a free port and prints it
(`integrate-ui serving on http://127.0.0.1:<port>`). Without a built `src/web/dist`, `serve` runs the API
only.

**Using the UI (slice 1).** The page shows the library version and a project form. Type the absolute path of a
project folder (tick **Create** to make a new project in a folder that is not one yet, with an optional name) and
press **Open project**. The folder is listed; click a folder name to go in (the path above the list takes you back)
and click an `.h5` file to see its type (DATA, PRIOR, POST), size, attributes, datasets with shape and type, and the
PRIOR model parameters. **Close project** returns to the form. This is all the UI does so far: no editing, no
plots, no jobs. The typed path is sent once and not shown or stored again. No Node.js is needed to use it, only to
build it from a source checkout.

**The launch token.** Every `serve` launch makes a random token, and every `/api` call must send it as
`Authorization: Bearer <token>` (otherwise `401`). Only the API docs (`GET /api/docs`,
`/api/openapi.json`) and the UI files are public. `serve` prints a second line with the link to open:

```text
integrate-ui serving on http://127.0.0.1:8000
integrate-ui open: http://127.0.0.1:8000/#token=<token>
```

The token is in the URL fragment, which the browser never sends to the server. The server keeps it in memory
only and it changes with every launch. The page reads it from the link, keeps it in `sessionStorage` (this tab
only, gone when the tab closes), removes it from the address bar and sends it with every API call, so reloading
the page works. Opening the bare address (or a new tab or browser) shows "Open the link printed by
`integrate-ui serve`"; pasting the link into a tab that is already open also works (no reload needed).
To use the API directly:

```bash
curl -H "Authorization: Bearer <token>" http://127.0.0.1:8000/api/health
```

For development you can fix the token with `INTEGRATE_UI_TOKEN` (16 to 128 characters from `A-Z a-z 0-9 . _ ~ -`;
anything else exits with status 2). `serve` then prints no `open:` line (you already know the token) and removes
the variable from its own environment. Use a throwaway value: it lands in your shell history.

```bash
INTEGRATE_UI_TOKEN=dev-token-0123456789 uv run integrate-ui serve
```

The server answers only to loopback host names (`127.0.0.1`, `localhost`, `[::1]`); a request with any other
`Host` header gets `400`. Behind a proxy or on a lab machine, name the host you expect with
`--allowed-host NAME` (repeatable; a bare host name or IP, no port). A `--host` that is not loopback
(`127.0.0.0/8`, `::1`, `localhost`) is refused (exit status 2, nothing is bound) unless you also pass
`--allow-network`: it exposes the UI and API to the network, and although the API needs the launch token, over
plain HTTP the token is sent in clear text, so this is unsupported and at risk (use an SSH tunnel or a TLS
proxy and keep the server on loopback). With the flag, `serve` prints a warning. A specific IP address or a host
name typed to `--host` is allowed as a `Host` automatically, so the printed URL works (a typed name is trusted as a
`Host`: keep the name under your own DNS; the token still protects the API); `--host 0.0.0.0` (or
`::`) is reached locally at `http://127.0.0.1:<port>`, and other machines need `--allowed-host` for the name or
IP they use. An invalid `--host` (a port, a path, spaces, a trailing dot) is a usage error. A reverse proxy in front of the server exposes the
API and the token path to its network just as a non-loopback `--host` does, and no warning is printed in that
case; serving under a path prefix (`root_path`) is not supported. The API documentation is
at http://127.0.0.1:8000/api/docs; it works offline (the Swagger UI files come from the `swagger-ui-bundle`
package and are served by the app itself; there is no ReDoc page). Open it in a NEW tab or window, not in the tab that
holds the web app: the bundled Swagger UI is an old release (4.15.5) and shares the web app's origin (see ADR-0009).

### Working on the UI (two terminals)

For live reload while you change the UI, run the backend and the Vite dev server separately:

```bash
uv run integrate-ui serve        # terminal 1: backend API on http://127.0.0.1:8000
npm --prefix src/web run dev     # terminal 2: web UI, prints its address (normally http://localhost:5173)
```

Open the address printed by terminal 2. The dev server forwards `/api` requests to the backend, so both
terminals must be running. The backend needs the launch token, so give both terminals the same throwaway value
(16 to 128 characters from `A-Z a-z 0-9 . _ ~ -`):

```bash
INTEGRATE_UI_TOKEN=dev-token-0123456789 uv run integrate-ui serve        # terminal 1
INTEGRATE_UI_TOKEN=dev-token-0123456789 npm --prefix src/web run dev     # terminal 2
```

The dev server's proxy adds `Authorization: Bearer <token>` to every `/api` request from that variable, so the
dev page needs no `#token=` link. Without the variable on terminal 2 the dev page shows "Open the link printed by
`integrate-ui serve`". A value outside the allowed form stops the dev server at start without printing it.

Because the proxy injects the token, any local *process* that can reach the dev port (5173 by default) gets an
authenticated gateway to the API as long as the variable is set; this is inherent to proxy injection. Use a
throwaway token and do not run the dev server alongside untrusted local software. The dev server's own CORS
handling is switched off (`server.cors: false`), so a page on another local origin cannot read responses through the proxy or send JSON
mutations from the browser.

### End users

Released wheels will include the compiled UI, so end users will need neither Node nor npm: install the
package and run `integrate-ui serve`. No release has been published yet, so this applies once a release
is published.

### Building a wheel with the UI

```bash
npm --prefix src/web ci && npm --prefix src/web run build && INTEGRATE_UI_REQUIRE_WEB_DIST=1 uv build --wheel
```

Do not run a plain `uv build`: it builds the wheel from an sdist, and the sdist does not contain the
git-ignored `src/web/dist`, so you would get a wheel without the UI that looks fine. With
`INTEGRATE_UI_REQUIRE_WEB_DIST=1` the wheel build fails loudly when `src/web/dist/index.html` is missing.
CI runs exactly this build and checks that the wheel contains `integrate_ui/web_dist/index.html`.

### What npm is for

npm is the package and build tool of Node.js. The web UI is written in TypeScript and React; npm
downloads its dependencies and compiles that source into plain HTML, JavaScript and CSS files that any
browser runs. The compiled UI does not need Node or npm at run time, so npm is a **developer** tool:
a contributor builds the UI once, and a release ships the compiled files inside the Python package.
The desktop shell will start `integrate-ui serve --port 0`, see [ADR-0004](docs/decisions/ADR-0004-desktop-shell.md).

## Projects

A project is a folder with an `integrate_project.json` manifest (a name, a creation time and the role of its files).
The server can have one project open; opening another replaces it. This is a backend-only slice: the routes work,
the web UI does not use them yet. Opening a folder is the only call that takes an absolute path; every other path
is relative to the project, and no response contains an absolute path (the summary has the folder's base name only).

```bash
TOKEN=<the token>; URL=http://127.0.0.1:8000
# open a folder; "create": true writes integrate_project.json when the folder has none (otherwise 409)
curl -X POST -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"path": "/home/me/my-survey", "create": true}' $URL/api/project/open
curl -H "Authorization: Bearer $TOKEN" $URL/api/project                  # summary of the open project
curl -H "Authorization: Bearer $TOKEN" "$URL/api/project/files?dir=sub"  # list a folder (empty dir = the root)
curl -X POST -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" -d '{}' $URL/api/project/close
```

A listing returns name, kind (`file`, `dir` or `other`; a symbolic link is `other` and never followed), size,
modification time, the manifest role and whether the name ends in `.h5` or `.hdf5` (no file is read). It stops at
5000 entries (`truncated: true`). Errors have fixed texts, for example `404 {"detail": "no project is open"}`.

## Inspecting HDF5 files

With a project open, `GET /api/project/h5?path=<project-relative file>` returns the metadata of an HDF5 file: its type
as the library classifies it (`DATA`, `PRIOR`, `POST`, `FORWARD` or `UNKNOWN`), the root attributes, every dataset with
its shape, dtype and attributes, and, for a `PRIOR` file, the model parameters (name, discrete or not, depth range,
number of layers, class names). It reads metadata only, never data values, and no data statistics are computed. The file
type, attributes and names come from the library's `hdf5_info` and `get_prior_model_info`; shape, dtype and per-dataset
attributes come from a small `h5py` walk because the library does not return them (the response's `source` field says which is which;
see `docs/parity/upstream-requests.md`). There is no web UI for this yet.

```bash
curl -H "Authorization: Bearer $TOKEN" "$URL/api/project/h5?path=prior/DAUGAARD_CMP_PRIOR_N1000.h5"
```

Limits: at most 2000 datasets (then `truncated: true`), at most 100 attributes per object, attribute values are reduced
to JSON-safe forms (long arrays are summarised by shape and dtype), files that contain HDF5 external links are refused,
and the HDF5 signature must be at offset 0 of the file. Symbolic links on the path are refused. The first call is slow
(seconds) because it imports the library. Errors have fixed texts: `400 invalid path`, `403 permission denied`,
`404 not found` or `no project is open`, `409 unreadable HDF5 file` (valid signature, but it could not be read, or it has
external links), `415 not an HDF5 file`, `422 invalid request` (no `path` given), `503 library unavailable`.

## More

- Working agreement for contributors and AI agents: [AGENT.md](AGENT.md)
- Plan and architecture: [docs/PLAN.md](docs/PLAN.md)
- Architecture decisions: [docs/decisions/](docs/decisions/)

License: MIT. See [LICENSE](LICENSE).
