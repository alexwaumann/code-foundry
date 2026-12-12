# Inspecting plugin pages from the CLI

A page has two kinds of state. Its model, granted reads, event snapshots
and declared actions can be inspected and exercised by the daemon. DOM state,
drafts and browser interactions stay in WebKit. The CLI never evaluates
a plugin document to discover its controls.

## One live view per operation

The existing surface commands accept mutually exclusive inspection flags.
`plugin surface --model` returns the model and action keys of inline and packaged
executable views. For a frontend-only package it returns the context together
with reads, commands, event sources and accepted argument names for this scope.
`--snapshot` reads the feed's complete initial batch up to 2 MiB. Some sources
have no initial event, others have several.

`plugin surface --read` and `plugin act --invoke` delegate to the same
CallFrontend implementation as the visible view. Only the CLI can use these
modes. The host holds the watch while looking up and applying the exact
binding. Package files, document handles, preferences and inline HTML stay
out of the result. A mutation cannot confirm itself or return the command's
private JSON. A result marked asked still needs the user's decision.

A one-shot request used to close the frontend immediately. The next command
then got a new version even for identical inputs, and an element act arrived
after the page had been unmounted. Keep a purely headless view through the
same idle grace as an executable instance. Invalidate on package or context
change. A mounted document still closes its event streams on release. No event
subscription or JS runtime is needed for a headless view. A version refers to
the view in one running daemon, independent of changes to the data it reads.

## Verification

With only a scratch daemon, inspected Pulse with and without an active thread.
Granted a test copy thread reads and pinning, changed a pin, opened the
linked thread and checked all initial thread events at one version. Restarting
the plugin rejected the prior version. A task terminal moved from missing to
open. In Hello, selected Runs, read the comparison rows, invoked the first
Rerun key and read the incremented queued count from the next model.
