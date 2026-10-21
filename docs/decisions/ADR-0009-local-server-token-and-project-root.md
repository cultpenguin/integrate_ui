# ADR-0009: Per-launch API token and project-rooted file paths

Accepted 2026-10-20 (the owner accepted it as written). History: it was drafted as Proposed on 2026-10-20 under ruling
R45, when the owner had delegated the decision, and implemented on those defaults; the owner then accepted it and added
the follow-up decisions listed under "Owner decisions of 2026-10-20". This ADR does not edit AGENT.md or any other ADR;
where it touches ADR-0004 it says so under Consequences.

## Context

`integrate-ui serve` is a local tool with a REST API that Phase 1 extends with routes that read files and start jobs.
Part 1 of the local-server threat model (`docs/ROADMAP.md`, Phase 1, first item) is done and enforced in
`src/backend/integrate_ui/api/security.py`:

- **Host allow-list** (`AllowedHostMiddleware`): only `127.0.0.1`, `localhost`, `[::1]`, a specific IP-literal
  `--host`, a host name typed to `--host` (since 2026-10-20) and names given with `--allowed-host` are served;
  anything else gets `400 Invalid host header`. This stops DNS rebinding.
- **No CORS middleware.** The UI is same-origin (the built app served by `serve`, or the Vite proxy in development), so
  no cross-origin caller is legitimate and none gets a CORS answer.
- **JSON-only mutating calls** (`JsonOnlyMutations`): `POST`, `PUT`, `PATCH` and `DELETE` under `/api` answer `415`
  unless the Content-Type is `application/json`, so a cross-site form post or a request with no Content-Type is refused.
- `/api/health` no longer exposes the library's absolute path; the docs live at `/api/docs`, `/api/redoc` and
  `/api/openapi.json`; a non-loopback `--host` warns on stderr (since 2026-10-20 it is also refused without `--allow-network`).

What is still open, and why it matters now:

- **Any local process can call the API.** A loopback bind is reachable by every program on the machine (and by every
  local user on a multi-user host): the host check and JSON check only constrain what a *browser* may send. The API
  has no authentication at all.
- **No file or job route exists yet**, so nothing sensitive is exposed today. The first route that reads a file or
  starts a job changes that, and the client must never be able to name an arbitrary path (AGENT.md rule 8: the project
  is a folder; the server must stay inside it).
- A gap that existed when this ADR was drafted, now closed (see "Owner decisions of 2026-10-20"): a *host name* given
  as `--host` was not added to the allow-list automatically (only IP literals were), so the line-1 URL `serve` printed
  for it answered `400` unless the same name was also passed with `--allowed-host`.
- `serve` prints one stdout line today, `integrate-ui serving on http://HOST:PORT` (a contract the desktop shell
  relies on, ADR-0004). There is no token, no way to deliver one to the UI, and no path-confinement helper.

This ADR decides the token protocol, how the web UI and the desktop shell receive it, and the rule that confines
client-supplied paths to the open project.

## Decision

Every `/api` call needs a per-launch random bearer token, and every file path a client sends is resolved strictly
inside the open project folder. There is no switch that turns either off.

**Token generation.**
- One token per `serve` launch: `secrets.token_urlsafe(32)`, held in memory only. Our code never writes it to a file,
  a log, stderr or an error message (what the user's terminal, shell or process supervisor does with stdout is covered
  under residuals below).
- The environment variable `INTEGRATE_UI_TOKEN` fixes the token instead (for development and for the desktop shell).
  A supplied token must use only the characters `[A-Za-z0-9._~-]` (what `token_urlsafe` produces, and safe in a URL
  fragment without escaping) and be 16 to 128 characters long. Anything else makes `serve` exit with status 2 and a
  one-line error that states the rule and never contains the value. An empty or unset variable means "generate one".
- After reading it, `serve` deletes `INTEGRATE_UI_TOKEN` from its own `os.environ`, and worker processes that later
  jobs spawn get a scrubbed environment without it, so a job (and any library code it runs) never inherits the
  token.
- Length is not entropy and there is no rate limiting (follow-up): a short fixed token chosen by a person (for example
  `aaaaaaaaaaaaaaaa`) is guessable by any local process that tries. The generated token is the recommended default;
  a fixed one is for development and for the shell, which generates a random one.

**Enforcement.**
- Every request under `/api`, of every method including `OPTIONS`, needs the header `Authorization: Bearer <token>`.
  The scheme is case-insensitive; there must be exactly one `Authorization` header, exactly one space, and a non-empty
  token. The SHA-256 digests of the presented and the real token are compared with `hmac.compare_digest`.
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
  Content-Type is 415.
- Scopes: only `lifespan` passes through unchanged. A `websocket` scope under `/api` is always rejected by the token
  middleware (it closes before accepting, which the server answers with HTTP 403), with or without a token. Reason:
  browsers cannot set `Authorization` on a `WebSocket` or `EventSource`, and the token may not come from a query string
  or a cookie, so a future `/api` WebSocket would otherwise have to bypass the check. Progress streaming therefore
  uses `fetch` streaming (chunked or NDJSON responses read with `ReadableStream`), which can send the header; any other
  transport needs an amendment of this ADR. (For the record: `AllowedHostMiddleware` already checks `websocket` scopes
  and `JsonOnlyMutations` ignores every non-HTTP scope; the new rule does not depend on either.)

**Delivery to the web UI.**
- `serve` prints stdout line 1 exactly as today (`integrate-ui serving on http://HOST:PORT`) and, **only when it
  generated the token**, a second stdout line `integrate-ui open: http://HOST:PORT/#token=<token>`, flushed. When
  `INTEGRATE_UI_TOKEN` supplied the token, line 2 is not printed: the caller already has the token, and this keeps a
  supplied token out of terminal scrollback and out of any log that captures stdout. Line 1 is unchanged byte for
  byte; warnings stay on stderr. In line 2, HOST is the address this machine reaches the server at: the bound host for a loopback or
  specific IP bind, and the local address of a wildcard bind (`127.0.0.1` for `0.0.0.0` or an empty host, `[::1]` for
  `::`), the same rule as the existing wildcard warning.
- The token travels in the URL *fragment*, which a browser never sends to the server, so it does not reach the
  server's access log and is not put in a `Referer` header. It is still visible to the user and the browser on the
  client side (see the residual risks below).
- The UI reads `location.hash` at start and on every `hashchange`, keeps the token in `sessionStorage` (per tab, gone when the tab
  closes), removes the fragment with `history.replaceState`, and sends the `Authorization` header on every API call
  through one client wrapper. The token is not rendered in the page and not stored in `localStorage`.
- A `401` makes the client clear the stored token (it is stale: the server restarted with a new one) and show the
  message "Open the link printed by `integrate-ui serve`". Opening the `open:` URL again stores its token over the old
  one, also in a tab that is already open: the new URL differs from the current one only in its fragment, so the
  browser does not reload; the `hashchange` listener runs the same steps as at start (read, validate, store, remove the
  fragment) and the page fetches again, so it recovers without a reload. An invalid or unrelated fragment is removed
  and the stored token is kept.
- **Residual risks we accept** (the token lives only as long as the server process, which bounds all of them): the URL
  with its fragment sits in the address bar until `replaceState` has run, and a browser may have written it to its
  on-disk history, a bookmark, a tab-restore store or a synced profile before that; the `open:` line stays in the
  terminal's scrollback; if stdout is redirected to a file or a supervisor (`nohup`, systemd/journald, a CI log), line 2
  is written to disk there; a person looking at the screen can read it. None of these helps an attacker once the
  server has stopped.
- **XSS posture.** The token's confidentiality depends on no untrusted script running in the page's origin. Today the
  UI renders no untrusted HTML (no `innerHTML` or `dangerouslySetInnerHTML` in `src/web/src`), and a later feature that
  renders library or user text must keep it that way (escape, or sanitise with a reviewed library). No
  Content-Security-Policy is set yet (follow-up).
- **The exempt docs page.** `/api/docs` is public, same-origin, and loads Swagger UI from a CDN. If the user opens it in
  the same tab as the single-page app, a compromised CDN script would run in the origin that holds the
  `sessionStorage` token. Accepted for now; the mitigations are follow-ups: open the docs in a new tab (a separate
  `sessionStorage`), self-host the Swagger assets, and a CSP.

**Desktop shell.**
- The shell generates its own token, passes it to the backend child as `INTEGRATE_UI_TOKEN` in the child's
  environment, and opens its window at `http://127.0.0.1:PORT/#token=<token>` (the same flow, with the shell playing
  the part of the terminal). It parses stdout line 1 for the port exactly as ADR-0004 describes and ignores line 2.
- Readiness probing: `/api/health` needs the token, so the shell sends it when it waits for the backend.
- A shell that supplies the token gets no `open:` line (the rule above), which is what it wants.

**Development workflow.**
- `INTEGRATE_UI_TOKEN=<value> uv run integrate-ui serve` and `INTEGRATE_UI_TOKEN=<value> npm --prefix src/web run dev`.
  The Vite proxy adds the `Authorization` header from the same variable, so the dev page needs no fragment and keeps
  working with `Host: localhost:5173`. Without the variable the dev server still starts, but API calls get 401 until the
  variable is set (the page shows the 401 message). The recipes put the token on the command line, so it lands in the
  shell's history; use a throwaway development value, or `export` it once, and never reuse a real secret.

**Project-rooted paths.**
- The server has at most one open project root, a directory chosen by the user. How it is chosen (a launch option or a
  token-protected route) is not decided here: the first project route defines it, and that is the only place an
  absolute path is accepted. Until then no route takes a path at all. Every other route takes project-relative paths.
- A single function, `resolve_inside(root, relative)` in `integrate_ui/project/paths.py`, turns a client-supplied
  relative path into a real path. The empty path `""` and `"."` return the resolved root itself. It rejects (with a specific
  error, never by returning a path): absolute paths (POSIX, Windows drive such as `C:\x`, UNC such as `\\host\share`), a leading `~`, NUL bytes,
  backslashes that would act as separators on Windows, any `..` segment, and any path whose fully resolved real path
  (symlinks followed) is not inside the resolved real root. The root itself may be a symlink; it is resolved first.
- Implementer cautions, to be stated in the code and tests: there is a time-of-check to time-of-use gap between
  `resolve_inside` and the later `open` (a symlink can be swapped in between), which a single-user local tool accepts
  and a route that writes should narrow (open then verify, or `O_NOFOLLOW`); Windows has drive-relative paths (`C:x`)
  and reserved device names (`CON`, `NUL`) that must be rejected; on case-insensitive file systems (default on
  Windows and macOS) the inside check must compare resolved real paths, not raw strings.
- Library error text is sanitised before it reaches a response: the `error` field of `/api/health` must contain no
  absolute path, and the full detail goes to stderr through `logging`, without the token.

**No bypass.** There is no `--no-token` flag, no environment variable that disables the check, and no "trusted
network" mode. A developer who finds the token inconvenient sets `INTEGRATE_UI_TOKEN` to a fixed value.

## Alternatives considered

- **Cookie token** (set by the server on first load): a cookie is sent automatically by the browser on every request,
  including cross-site ones, which reintroduces the cross-site problem the token is meant to remove (it would need its
  own CSRF defence), and it needs a trusted first request to set it.
- **Token in the query string:** it ends up in the server access log, `Referer` headers, and every proxy or log that
  sees the request line, and it is sent with every request; the fragment is not sent to the server at all (it is still
  visible client-side, see the residual risks).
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

1. **DNS rebinding:** stopped by the host allow-list (part 1); the token adds a second wall, because the rebinding page
   has no token and cannot obtain one (it is never in a response body, only in a URL the user opened and in the tab's
   own storage).
2. **Cross-site requests from a page in the user's browser:** stopped by no CORS, JSON-only mutating calls (part 1),
   and the token, which such a page does not have and cannot send as a simple request.
3. **A malicious local web app on another loopback port:** a different port is a different origin, so it cannot read
   our UI or its `sessionStorage`; without the token its requests get 401. The port is not a security boundary: the
   token is. A local program that binds the default port 8000 *before* the user starts `serve` can impersonate the
   server (the user's browser would then send the token to it); `serve` fails with a bind error when the port is
   taken, which is the visible signal, and `--port 0` avoids a predictable port.
4. **Another local user or process (not the launching user):** needs the token; our code never writes it to disk, a log
   or `ps` arguments (the web flow prints it only to the launching terminal's stdout, and the shell passes it in the
   environment, which on Linux only the same user and root can read).
5. **A same-user attacker:** out of scope. The same user can read `/proc/<pid>/environ` and process memory, read the
   user's own project files directly, and attach a debugger; no control inside the server helps against that.

Also out of scope, stated so nobody assumes otherwise: browser extensions with access to the page or its URL, malware
running as the user, shoulder-surfing, terminal or supervisor logging of stdout (a residual risk above), and the
browser's own history. There is no rate limiting, so a weak fixed token can be guessed (see the token rules).

**Network exposure.** The token travels in cleartext over HTTP, and the `open:` line puts it in a URL. A non-loopback
`--host` therefore stays unsupported and at risk: anyone on the path can read the token, so the token does not make a
network bind safe. Since the owner's decision of 2026-10-20 a non-loopback `--host` (anything but `127.0.0.0/8`, `::1`
or `localhost`, including the wildcards and an empty value) is **refused** unless `--allow-network` is also given:
`serve` prints `error: refusing to bind <host>: ...; pass --allow-network to allow it` on stderr, exits with status 2
and binds nothing. With the flag it still prints the stderr warning (`cli.py`): "warning: serving on <host> exposes the
UI and the API to the network; every API call needs the launch token, but over plain HTTP it is sent in clear text
(unsupported, at risk); ..." followed by how to reach it locally and which `--allowed-host` to give. Use a
TLS-terminating proxy or an SSH tunnel and keep the server on loopback.

## Consequences

- **ADR-0004 (desktop shell, Proposed) is not decided here;** it carries an "Update 2026-10-20 (token)" section that records the shell side. It gains a second stdout line after line 1 (which it must
  ignore), a token generated by the shell and passed as `INTEGRATE_UI_TOKEN` in the backend child's environment, a
  window URL with `#token=...`, and a readiness probe that sends the token (a plain unauthenticated
  `/api/health` poll now gets 401). The owner should fold this into ADR-0004 when deciding it; line 1, `--port 0` and
  the child-lifetime consequences are unchanged. Its note that "the JS bridge is callable by whatever page the window
  shows" matters more now: the page holds the token.
- **Web client** (`src/web`): one wrapper reads the fragment, stores the token in `sessionStorage`, strips the
  fragment, and adds the header to every call; a 401 clears the stored token and shows the "open the link" message. Opening the bare URL, or a
  second tab on it, has no token and shows that message; the user pastes the `open:` link again. A page reload keeps
  working (the token is in `sessionStorage`).
- **Dev workflow:** two terminals as before, with the same `INTEGRATE_UI_TOKEN` value in both; the README and the
  Vite config say so. `curl` against a running server needs `-H "Authorization: Bearer ..."`.
- **OpenAPI contract:** gains a bearer security scheme and `401` responses on `/api` operations, regenerated with
  `tools/gen_api.py` and `npm --prefix src/web run gen:api`; no other contract change.
- **`/api/health` is protected too.** Liveness checks that used to call it unauthenticated (the desktop shell's
  readiness wait, CI smoke steps, scripts) must send the token.
- **Every later file route** takes project-relative paths and calls `resolve_inside`; code that opens a client-named
  path any other way is a defect. The first file route must:
  1. call `resolve_inside` / `ProjectRoot.resolve` and nothing else to turn a client path into a file system path;
  2. map `InvalidProjectPath` and `PathOutsideProject` to `400` (or `404`) with a constant body, and
     `FileNotFoundError`, `IsADirectoryError` and `PermissionError` to `404` or `403` without any path, never to a `500`;
  3. return and echo only project-relative paths, never the resolved path or the root;
  4. pass every library or h5py exception text that reaches a response through `sanitize_error_text` (today it is wired
     only to `/api/health`; h5py and library errors routinely contain the absolute path);
  5. cap response sizes and stream large reads;
  6. for writes, open without following a final symlink where possible (`O_NOFOLLOW`, or open then `fstat` and
     re-resolve), because the check and the open are separate steps;
  7. keep the open-project route the only place an absolute path is accepted: it must still refuse a non-directory and
     never echo the path.
- Stdout is now a contract of one or two lines: line 1 always (the port), line 2 only when `serve` generated the token.
  Anything that parses it reads line 1 for the port and treats line 2 as optional.
- Progress streaming for jobs must use `fetch` streaming; WebSocket and `EventSource` are not available under `/api`
  without amending this ADR (the lines of `docs/PLAN.md` that mention WebSocket or SSE for progress, lines 74 and 129, were aligned with that
  rule in this range).
- **Follow-ups, explicitly not done now:** a route to open a project (the only place an absolute path is accepted; it
  also decides how the root is chosen), session expiry, token rotation or revocation, per-route scopes (read-only
  versus job-starting tokens), rate limiting of failed attempts, and a Content-Security-Policy with self-hosted
  Swagger assets (not optional: it is a gate before the first route that returns user data, see "Owner decisions of
  2026-10-20"; done 2026-10-21, see "Update 2026-10-21"). The hostname `--host` gap is closed.

## Owner decisions of 2026-10-20

The owner accepted this ADR as written and decided the three open follow-ups:

1. **Network bind needs an explicit flag.** A non-loopback `--host` is refused (exit 2, nothing bound) unless
   `--allow-network` is given; with the flag the stderr warning is still printed. The token travels in clear text over
   plain HTTP, so even then the bind is unsupported and at risk.
2. **A typed host name is allowed automatically.** With `--allow-network`, a host name given to `--host` is added to the
   `Host` allow-list (as a specific IP address already was), so the URL `serve` prints for it answers; wildcard binds
   (`0.0.0.0`, `::`, empty) allow only loopback plus `--allowed-host`, and are reached locally at `127.0.0.1` or `[::1]`.
   DNS rebinding: a typed name is trusted as a `Host`; keep the name under your own DNS; the token still protects the
   API.
3. **CSP and self-hosted API-docs assets are a gate.** A Content-Security-Policy and self-hosted Swagger/ReDoc assets
   (the docs page loads scripts from a CDN today) must be done before the first route that returns user data, that is
   before the h5 inspector. `docs/ROADMAP.md` carries the gate.

## Status

Accepted, 2026-10-20 (the owner accepted it as written). It was drafted under R45 and implemented per
`docs/superpowers/plans/2026-10-20-token-and-project-root.md`; the owner's follow-up decisions are recorded above. It
does not supersede any ADR; ADR-0004 should absorb the shell consequences when it is decided (it carries an "Update
2026-10-20 (token)" section meanwhile).

## Update 2026-10-21

The CSP gate of the owner decision 2026-10-20 (item 3) is implemented (local commits, not pushed):

- **Security headers on every HTTP response**, errors included (an outermost middleware sets them and overwrites any
  value an inner layer produced): `Content-Security-Policy: default-src 'none'; script-src 'self'; style-src 'self';
  img-src 'self' data:; font-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none';
  object-src 'none'`, plus `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, `X-Frame-Options: DENY`,
  `Cross-Origin-Opener-Policy: same-origin`, `Cross-Origin-Resource-Policy: same-origin` and
  `Permissions-Policy: camera=(), microphone=(), geolocation=(), payment=(), usb=()`.
- **The Swagger page is self-hosted.** `GET /api/docs` is a small page whose stylesheet and scripts are same-origin
  files under `/docs-assets/`: the Swagger UI files (4.15.5, Apache-2.0) are served read-only from the installed
  `swagger-ui-bundle` package (an allow-list of three names; no directory listing, no source maps), and the start-up call
  is our own `swagger-initializer.js` (no inline script). `validatorUrl` is null. The OAuth redirect page stays disabled.
  The bundled UI reads only OpenAPI 3.0.n while FastAPI emits 3.1.0, so the initializer re-labels the version in the
  browser for display; the document served at `/api/openapi.json` is unchanged.
- **ReDoc is removed** (`/api/redoc` is now an unknown `/api` path: 401 without a token, 404 with one).
- **The token-exempt set is now exactly two GET paths:** `/api/docs` and `/api/openapi.json` (was three). Every other
  spelling or method still needs the token.
- **No `style-src` exception was needed:** the built UI and the Swagger page rendered in headless Chromium under
  `style-src 'self'` with no CSP violation. `script-src` stays `'self'` everywhere.
- **The CDN part of the residual risk named in "Consequences" is closed:** no page loads anything from another origin,
  and the CSP forbids it. **A same-origin part remains, stated honestly:** `/api/docs` is exempt from the token and
  shares its origin with the web app, and the bundled Swagger UI (4.15.5, from 2022) is old: its sanitiser and spec
  rendering have had later-fixed injection bugs and there is no fix in the 4.x line. If the docs page is opened in the
  SAME TAB as the web app, a script-execution bug in it could read the token from `sessionStorage` (the tab shares
  it) and call the API from the same origin, which the CSP does not stop. Mitigating facts: the page loads only the
  app's own `/api/openapi.json` (no `?url=` or `configUrl` handling in this version), the schema is not user data,
  `script-src 'self'` and `connect-src 'self'` stop exfiltration to other origins, and `Cross-Origin-Opener-Policy:
  same-origin` isolates windows opened from other origins. Hence the advice to open the docs in a NEW tab or window
  (README). Follow-ups: move the web app's token out of `sessionStorage` (for example an in-memory token that the
  fragment flow hands over, so no page in the same tab can read it from storage), or bump the bundle when an upstream 5.x release is packaged for pip. The initializer
  relabels `openapi: 3.1.0` as 3.0.3 in the browser only, so 3.1-only constructs (`const`, `prefixItems`,
  `type: [..., "null"]`) are shown as 3.0 constructs: a display limitation, not a change of the served schema.

## Update 2026-10-21 (owner): the per-launch token is dropped

The owner decided that the UI is a local, single-user tool and the token is overkill. **Superseded by this update:** the
bearer token, the `INTEGRATE_UI_TOKEN` variable, stdout line 2 (`integrate-ui open: ...#token=`), the web client's token
handling and the token-exempt docs paths. `/api/docs` and `/api/openapi.json` are public like every other route.

**Kept (cheap, no user-visible cost):** the loopback Host allow-list (DNS rebinding), JSON-only mutating requests (a
cross-site page cannot send them without a CORS preflight, and the API sends no CORS headers), the security headers
and CSP, project-rooted paths (`resolve_inside`), constant error bodies, and the refusal of a non-loopback `--host`
unless `--allow-network` (the message now says the API has no authentication).

**Consequence, stated plainly:** any program running as the same user on the machine can call the API and read files
under the open folder. That is no more than that program could do directly; the token only ever stopped other web
pages and other local users, which the host check, the JSON-only rule and the loopback bind cover. Binding to a
network address (`--allow-network`) now exposes the folder to the network with no authentication: do not do that on
an untrusted network. The same-origin Swagger residual risk above no longer concerns a token (there is none); its
remaining effect is that a script bug in the docs page could call the API, which any local program can do anyway.

**Opening a folder:** the open-project route accepts a folder with no `integrate_project.json`, writes nothing to it,
and there is no "create project" step; the manifest stays optional (file roles later). This does not change the path
rules.

## Update 2026-10-21 (owner request): a folder chooser lists local directories

The owner wants a button to choose the working folder instead of typing its path. A browser cannot give a page the
absolute path of a native folder, so the UI shows an in-page folder browser backed by `GET /api/fs/dirs?path=`.

- **A second place that returns an absolute path (deliberate exception).** The route returns the real absolute path of
  the directory being browsed, its parent and a few "places" (home, root or drives), and the names of the
  sub-directories (directories only: never file names, sizes, times or contents; at most 2000 entries, hidden
  directories only on request). It is the only route besides `POST /api/project/open` that accepts an absolute path,
  and the only one whose success body contains one. Error bodies stay constant and path-free. Everything else about the
  project routes is unchanged (project-rooted files, no absolute path in their responses).
- **Why this is acceptable:** the server is loopback-only and unauthenticated by owner decision (see the update above);
  any local program could list directories itself. The route reveals directory names only.
- **Safety switch:** the route answers a constant 404 when the server is started with `--allow-network` on a
  non-loopback host (`cli.browse_filesystem_enabled`). A network-exposed server must never offer a browsable
  filesystem to unauthenticated clients. `--allow-network` with a loopback host keeps the route on. Known gap, left as
  is: extra `--allowed-host` names do not switch it off (it is still a loopback bind).
- **Not tested on Windows** (hidden attribute, drive letters via `os.listdrives()` on Python 3.12+).
