# ADR-0013: Show the library's message when a job fails

## Context

R67 (plan `docs/superpowers/plans/2026-10-21-web-project-view.md`) says the UI chooses every error text
itself, from the HTTP status or the job's `error_code`, and never prints a server body or a raw exception.
For library failures that hides the reason. On 2026-11-02 the 3D build failed on a DAUGAARD file with
"The library could not build the 3D model." The library's own message ("soundings with identical X, Y")
would have explained it at once. The owner asked for the message to be passed through.

## Decision

A failed job with `error_code = "library_error"` carries an optional `error_detail`. It holds the
exception type and message raised by the `integrate` call, without the traceback, at most about 500
characters. The UI shows it below its own headline, as selectable plain text with a copy button
(`docs/design/view-3d.md` §5.1). This applies to every job kind.

R67 still holds everywhere else:
- the headline stays the UI's constant text by `error_code`;
- HTTP error bodies are not shown;
- timeouts, out-of-memory, cancel and errors in our own code get no detail.

## Consequences

- The user sees why the library refused, and can quote it in an upstream issue.
- The detail is library text the UI does not control. It is rendered as text, never as HTML, and the
  server truncates it.
- It can contain file paths from the user's own project. That is acceptable for a local, single-user
  app. A future multi-user deployment must revisit this.

## Status

Accepted, 2026-11-02 (owner request). It narrows R67 and does not replace it.
