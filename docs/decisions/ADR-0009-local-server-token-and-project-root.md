# ADR-0009: Per-launch API token and project-rooted file paths

Proposed 2026-10-20. The owner delegated this decision (they said "carry on" with no further input), so the defaults
below were chosen by the controller under ruling R45 and implementation proceeds on them. The owner may amend or
reject any of them; the cost if they do is the rework of one middleware, one CLI line and one client wrapper. This ADR
does not edit AGENT.md or any other ADR; where it touches ADR-0004 it says so under Consequences.

## Context

`integrate-ui serve` is a local tool with a REST API that Phase 1 extends with routes that read files and start jobs.
Part 1 of the local-server threat model (`docs/ROADMAP.md`, Phase 1, first item) is done and enforced in
`src/backend/integrate_ui/api/security.py`:

- **Host allow-list** (`AllowedHostMiddleware`): only `127.0.0.1`, `localhost`, `[::1]`, a specific IP-literal
  `--host`, and names given with `--allowed-host` are served; anything else gets `400 Invalid host header`. This stops
  DNS rebinding.
- **No CORS middleware.** The UI is same-origin (the built app served by `serve`, or the Vite proxy in development), so
  no cross-origin caller is legitimate and none gets a CORS answer.
- **JSON-only mutating calls** (`JsonOnlyMutations`): `POST`, `PUT`, `PATCH` and `DELETE` under `/api` answer `415`
  unless the Content-Type is `application/json`, so a cross-site form post or a request with no Content-Type is refused.
- `/api/health` no longer exposes the library's absolute path; the docs live at `/api/docs`, `/api/redoc` and
  `/api/openapi.json`; a non-loopback `--host` warns on stderr.

What is still open, and why it matters now:

- **Any local process can call the API.** A loopback bind is reachable by every program on the machine (and by every
  local user on a multi-user host): the host check and JSON check only constrain what a *browser* may send. The API
  has no authentication at all.
- **No file or job route exists yet**, so nothing sensitive is exposed today. The first route that reads a file or
  starts a job changes that, and the client must never be able to name an arbitrary path (AGENT.md rule 8: the project
  is a folder; the server must stay inside it).
- `serve` prints one stdout line today, `integrate-ui serving on http://HOST:PORT` (a contract the desktop shell
  relies on, ADR-0004). There is no token, no way to deliver one to the UI, and no path-confinement helper.

This ADR decides the token protocol, how the web UI and the desktop shell receive it, and the rule that confines
client-supplied paths to the open project.

## Decision

Every `/api` call needs a per-launch random bearer token, and every file path a client sends is resolved strictly
inside the open project folder. There is no switch that turns either off.

**Token generation.**
- One token per `serve` launch: `secrets.token_urlsafe(32)`, held in memory only, never written to disk, a log, stderr
  or an error message.
- The environment variable `INTEGRATE_UI_TOKEN` fixes the token instead (for development and for the desktop shell).
  It must be at least 16 characters; a shorter value makes `serve` exit with status 2 and a one-line error that does
  not print the value. An empty or unset variable means "generate one".

**Enforcement.**
- Every request under `/api`, of every method including `OPTIONS`, needs the header `Authorization: Bearer <token>`.
  The scheme is case-insensitive; there must be exactly one `Authorization` header, exactly one space, and a non-empty
  token. The comparison is `hmac.compare_digest` on the encoded values.
- Failure answers `401`, JSON body `{"detail": "missing or invalid token"}`, header `WWW-Authenticate: Bearer`. The
  body never echoes what the client sent.
- Exempt, exactly these three `GET` paths: `/api/docs`, `/api/redoc`, `/api/openapi.json` (the schema is public and
  contains no token). Variants (trailing slash, `/api/docs/oauth2-redirect`, a different method or case) are not
  exempt.
- The token is never accepted from a query string or a cookie. UI files (`/`, `/assets/...`, single-page-app paths)
  stay public: they carry no data, and the UI must load before it can hold a token. `/api/health` is protected like
  every other API route.
- Middleware order, outermost first: host check (400), token check (401), JSON-only check (415). So a bad `Host`
  without a token is 400; a good `Host`, no token and a bad Content-Type is 401, not 415; a valid token with a bad
  Content-Type is 415. Non-HTTP scopes (`lifespan`, `websocket`) pass through unchanged, as in the existing
  middleware.

**Delivery to the web UI.**
- `serve` prints stdout line 1 exactly as today (`integrate-ui serving on http://HOST:PORT`) and then a second stdout
  line `integrate-ui open: http://HOST:PORT/#token=<token>`, flushed. Line 1 is unchanged byte for byte; warnings stay
  on stderr. In line 2, HOST is the address this machine reaches the server at: the bound host for a loopback or
  specific IP bind, and the local address of a wildcard bind (`127.0.0.1` for `0.0.0.0` or an empty host, `[::1]` for
  `::`), the same rule as the existing wildcard warning.
- The token travels in the URL *fragment*, which a browser never sends to the server, to logs, or in a `Referer`.
- The UI reads `location.hash` once at start, keeps the token in `sessionStorage` (per tab, gone when the tab
  closes), removes the fragment with `history.replaceState`, and sends the `Authorization` header on every API call
  through one client wrapper. The token is not rendered in the page and not stored in `localStorage`.
- A `401` shows the message "Open the link printed by `integrate-ui serve`".

**Desktop shell.**
- The shell generates its own token, passes it to the backend child as `INTEGRATE_UI_TOKEN` in the child's
  environment, and opens its window at `http://127.0.0.1:PORT/#token=<token>` (the same flow, with the shell playing
  the part of the terminal). It parses stdout line 1 for the port exactly as ADR-0004 describes and ignores line 2.
- Readiness probing: `/api/health` needs the token, so the shell sends it when it waits for the backend.

**Development workflow.**
- `INTEGRATE_UI_TOKEN=<value> uv run integrate-ui serve` and `INTEGRATE_UI_TOKEN=<value> npm --prefix src/web run dev`.
  The Vite proxy adds the `Authorization` header from the same variable, so the dev page needs no fragment and keeps
  working with `Host: localhost:5173`. Without the variable the dev server still starts, but API calls get 401 until the
  variable is set (the page shows the 401 message).

**Project-rooted paths.**
- The server has at most one open project root: a directory chosen by the user at launch or, later, through a
  token-protected call. That call is the only place an absolute path is accepted. Every other route takes
  project-relative paths.
- A single function, `resolve_inside(root, relative)` in `integrate_ui/project/paths.py`, turns a client-supplied
  relative path into a real path. It rejects (with a specific error, never by returning a path): an empty path,
  absolute paths (POSIX, Windows drive such as `C:\x`, UNC such as `\\host\share`), a leading `~`, NUL bytes,
  backslashes that would act as separators on Windows, any `..` segment, and any path whose fully resolved real path
  (symlinks followed) is not inside the resolved real root. The root itself may be a symlink; it is resolved first.
  The plan defines the treatment of `.` (the root itself) and tests it.
- Library error text is sanitised before it reaches a response: the `error` field of `/api/health` must contain no
  absolute path, and the full detail goes to stderr through `logging`, without the token.

**No bypass.** There is no `--no-token` flag, no environment variable that disables the check, and no "trusted
network" mode. A developer who finds the token inconvenient sets `INTEGRATE_UI_TOKEN` to a fixed value.

## Alternatives considered

- **Cookie token** (set by the server on first load): a cookie is sent automatically by the browser on every request,
  including cross-site ones, which reintroduces the cross-site problem the token is meant to remove (it would need its
  own CSRF defence), and it needs a trusted first request to set it.
- **Token in the query string:** it ends up in the server access log, browser history, `Referer` headers and
  screenshots; the fragment avoids all four.
- **`--no-token` flag:** a flag that disables authentication will be used and forgotten, and then every other control
  assumes a protection that is absent; a fixed `INTEGRATE_UI_TOKEN` already covers development.
- **Per-request signed URLs:** needs a signing key, expiry and clock handling, and changes every client call; the
  threat here is another process, not an intermediary, so a bearer token held by the page is enough.
- **Unix socket or named pipe for the desktop shell:** removes the TCP port for the shell, but needs a different
  transport in the backend and the webview (the webview loads an http URL), differs per OS, and still
  leaves the web path to protect; a token over loopback covers both with one mechanism.
- **A database of sessions:** AGENT.md rule 8 says there is no database and files are the state; a single in-memory
  token for the life of the process needs no storage and cannot outlive the server.
- **Token in `localStorage`:** it persists across tabs, restarts and the browser profile, is readable by every page on
  the same origin for ever, and would outlive the server's token (stale 401s); `sessionStorage` lives and dies with
  the tab.

## Threat model

1. **DNS rebinding:** stopped by the host allow-list (part 1); the token adds a second wall, because a rebinding page
   cannot read the fragment of a URL it was never given.
2. **Cross-site requests from a page in the user's browser:** stopped by no CORS, JSON-only mutating calls (part 1),
   and the token, which such a page does not have and cannot send as a simple request.
3. **A malicious local web app on another loopback port:** a different port is a different origin, so it cannot read
   our UI or its `sessionStorage`; without the token its requests get 401. The port is not a security boundary: the
   token is.
4. **Another local user or process (not the launching user):** needs the token; it is never on disk, in a log or in
   `ps` arguments (the web flow prints it only to the launching terminal, and the shell passes it in the environment).
   Out of scope: a process that can read the terminal output or the shell's child environment, which in practice is
   the same user.
5. **A same-user attacker:** out of scope. The same user can read `/proc/<pid>/environ` and process memory, read the
   user's own project files directly, and attach a debugger; no control inside the server helps against that.

## Consequences

- **ADR-0004 (desktop shell, Proposed) is not edited here.** It gains a second stdout line after line 1 (which it must
  ignore), a token generated by the shell and passed as `INTEGRATE_UI_TOKEN` in the backend child's environment, a
  window URL with `#token=...`, and a readiness probe that sends the token (a plain unauthenticated
  `/api/health` poll now gets 401). The owner should fold this into ADR-0004 when deciding it; line 1, `--port 0` and
  the child-lifetime consequences are unchanged. Its note that "the JS bridge is callable by whatever page the window
  shows" matters more now: the page holds the token.
- **Web client** (`src/web`): one wrapper reads the fragment, stores the token in `sessionStorage`, strips the
  fragment, and adds the header to every call; a 401 shows the "open the link" message. Opening the bare URL, or a
  second tab on it, has no token and shows that message; the user pastes the `open:` link again. A page reload keeps
  working (the token is in `sessionStorage`).
- **Dev workflow:** two terminals as before, with the same `INTEGRATE_UI_TOKEN` value in both; the README and the
  Vite config say so. `curl` against a running server needs `-H "Authorization: Bearer ..."`.
- **OpenAPI contract:** gains a bearer security scheme and `401` responses on `/api` operations, regenerated with
  `tools/gen_api.py` and `npm --prefix src/web run gen:api`; no other contract change.
- **`/api/health` is protected too.** Liveness checks that used to call it unauthenticated (the desktop shell's
  readiness wait, CI smoke steps, scripts) must send the token.
- **Every later file route** takes project-relative paths and calls `resolve_inside`; code that opens a client-named
  path any other way is a defect.
- Stdout is now a contract of two lines; anything that parses it must read line 1 for the port and may read line 2 for
  the token.
- **Follow-ups, explicitly not done now:** a route to open a project (the only place an absolute path is accepted;
  until it exists the root is chosen at launch), session expiry, token rotation or revocation, per-route scopes
  (read-only versus job-starting tokens), and rate limiting of failed attempts.

## Status

Proposed, 2026-10-20. Defaults chosen by the controller under R45 because the owner delegated the decision; the
implementation follows `docs/superpowers/plans/2026-10-20-token-and-project-root.md` on these defaults. Becomes
Accepted when the owner accepts it or amends it; if amended, the plan's middleware, the CLI line and the web client
wrapper are the pieces to rework. It does not supersede any ADR; ADR-0004 should absorb the shell consequences when it
is decided.
