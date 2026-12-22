# Requests from a plugin page to its executable

A page with a form needs to send a value and get an answer. In UI 2 the
executable advertises the allowed names on each revision of its page and
implements `pluginsdk.SurfaceRequester` on the same surface. The executable
can omit the names on a host without `view.page.request.v1`. Executable
protocol 1 and existing no-input actions are unchanged.

## Choosing a path

- Use `cfView.act` for a fixed operation that also fits in Details.
- Use `cfView.request` from a user gesture for a named operation with JSON
  input and a result for the caller. Use `Host.UpdatePage` for any shared
  state. The starter returns the previous count and publishes the new one.
- Use host resources and commands for Code Foundry data and actions.
  A backend request grants no general access to host operations.

## Lifetime and limits

The shell supplies the document binding and current instance and revision.
The daemon waits for the surface to open and checks its running executable,
session, live page, watchers, revision and published name before dispatch.
The handler runs without the surface lock. A model update on the same page
during the handler is expected. A replacement page or executable invalidates
the reply. A hidden capture cannot send a request.

Actions and requests share 128 unique names. Input must be a JSON object
of at most 8 KiB. Use `pluginsdk.DecodePageInput` with a struct and validate
required fields, targets and business rules in the handler. Choose targets
from the opened surface context. Replies are JSON up to 256 KiB. Keep
credentials and private state out of both replies and error messages.

The daemon limits calls per plugin to 32 per second. The SDK supplies a
10-second handler deadline. Honor the context. Aborting a wait or closing
the document can discard a reply after work has started. Reconcile from
the latest model before offering a retry. Never automatically replay writes.

## Verification

The SDK test host, daemon with a real plugin process, Connect service, CLI
and shell cover the request and reply paths. Tests include undeclared and
withdrawn names, invalid input, oversized payloads, stale bindings and
replacement during a call. In an isolated macOS Wails window, submitting
42 in Minimal updated the model seen by the CLI. Setting the count to zero
via CLI returned 42. A negative value, an extra field and a stale version
were refused. Both themes fit at 320 and 840 pixels.
