# thread respond on a request that is no longer pending

A review of a user's sessions found agents retrying `code-foundry thread respond --request <id>`
with an id that had already been answered or cancelled. All they got back was "thread X has no
pending request <id>" as a usage error (exit 2, with a pointer to help). That told them neither
what had happened nor whether their answer still counted.

## What the verb does now

When `--request <id>` names a request that is not pending, the verb looks for that request's
item in the thread. It already lists the items to find the pending one.

- Resolved with the answer the caller gives now: success (exit 0), e.g. `Edit README.md: already
  allowed (allow); nothing pending`, followed by what is still pending as after a fresh answer.
  - allow matches allowed (either decision) and deny matches denied, whatever the deny reason.
  - A question matches only when the parsed answers equal the recorded ones. A missing or
    unreadable `--answer` does not match.
  - `allow-session` on a request allowed without the session grant prints `already allowed, not
    for the session (its rule was not kept)`. The rule is never claimed.
- Resolved with another answer: `command.Failed` (exit 1, no help pointer), e.g. `request r1
  (Edit README.md) was already allowed (allow); it cannot be changed`.
- Cancelled: `command.Failed` with the reason: `request r1 (Edit README.md) was cancelled
  (withdrawn by Claude); it can no longer be answered`.
- No such request in the thread: still a usage error, now with the ids it could have meant:
  `thread s1 has no request r9; pending: r2, q2` (or `; nothing is pending`).
- No `--request` and nothing pending: `command.Failed` (exit 1). Nothing about the arguments is
  wrong. Only this verb's errors changed. The CLI's general mapping of NotFound and
  FailedPrecondition to a usage exit stays as it is.

## The race

The verb reads the items and then calls Respond. A request can resolve in between: the user
answers in the GUI, Claude withdraws it, or the thread closes. Two changes cover it:

- Store (`internal/store/thread/respond_resolved.go`): Respond's not-pending error names the
  resolution when the thread's items keep the request: `request r1 on thread s1 is no longer
  pending: allowed (allow)`, `... cancelled: the thread was closed`. This covers all three places
  that said "no pending request": the runner's lookup, Claude withdrawing the request while it is
  being answered, and a stopped thread. Each keeps its error kind (ErrNotFound for a running
  thread, ErrFailedPrecondition for a stopped one), so the API codes and the GUI do not change.
  Only the wording is clearer.
- Verb: when Respond answers NotFound or FailedPrecondition, the verb reads the items again. If
  the request is now resolved, it answers exactly as it would have if the request had been
  resolved before its first read. It does not parse the store's message. A typed error detail
  carried across the API would be the alternative, but the items are already the record, and one
  more read on a failure path costs nothing.

The store does not make Respond idempotent: the same answer given twice is still an error there.
Only the CLI verb treats it as success, because only the verb knows the caller is retrying.

## Also

- `--message` (the deny reason) takes `@<path>` and `-` (FileOrStdin) and is trimmed, because a
  reason piped in ends with a newline that broke the one-line output.
- `threadtest.Fake.BeforeRespond` lets a test resolve the request between the verb's read and
  its answer.

## Verified end to end

On a scratch home and scratch repo, with a real Haiku 5.5 supervised thread asking for Bash:
allow, then allow again (already allowed, exit 0), allow-session (not for the session), deny
(exit 1, cannot be changed), an unknown id (exit 2 with nothing pending), no `--request` with
nothing pending (exit 1), a deny reason from stdin and from `@file`, deny again (already denied),
allow after the deny (exit 1), and a request withdrawn by an interrupt (exit 1, withdrawn by
Claude). The question branches and the race are covered by Go tests only.
