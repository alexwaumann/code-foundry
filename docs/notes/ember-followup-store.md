# Ember follow-up store

A follow-up is a one-shot commitment in the existing resident conversation.
The command registry checks the caller. The store checks the user message,
the proposed changes and the receipt for each transition. See also
[Ember follow-up commands](ember-followup-commands.md).

## Review and history

- A new follow-up belongs to an existing request. The scheduling message
  must be a delivered user item in the resident chat. It can be different
  from the original request, especially for a batch across projects.
- Proposing assigns a fresh proposal ID and reserves IDs for new entries.
  An existing entry contributes its original instruction, title, project,
  request, time and current revision to the review. A move changes only
  the time. A proposal has no effect on the scheduler.
- Approval rechecks the source, deadlines, states and revisions. The store
  removes the proposal and applies the whole batch in one write. A stale
  proposal remains available to reject. Replaying a consumed ID cannot
  apply it again.
- Each transition adds one event and increments the revision. The first
  event links to the scheduling message. An approved batch edit links to
  its own message. A direct move or cancellation can beat an unclaimed
  deadline. Once claimed, the new receipt wins.
- A question stays in `needs` until an explicit answer or cancellation.
  Any nonempty answer can resume it, including free text. The next wake
  carries its questions, answers and original constraints. A delivered
  result retains its delivery time in `UpdatedAt`. The UI uses that time
  to move it into history after 24 hours. Nothing expires a decision.

## Durability and dispatch

The daemon is the single writer of `residents/ember/followups.json` (0600).
The file includes its format version, pending proposals and all confirmed
entries. No database migration is needed. Edits under the Ember mutex copy
the affected slices, check the last file digest, sync a temporary file and
rename it before publishing the new snapshot. Unreadable or unknown data
stays untouched. A write error leaves the old receipts intact and appears
on the board. A failed claim never sends a wake.

The scheduler uses a wall-clock deadline with a one-second recheck for
sleep and clock changes. Two seconds of scheduling jitter are allowed.
Deadlines passed during startup, while disabled or after that window
become `missed`. A busy resident, a pending permission, consolidation or a
wake limit also produces a miss. An explicit Run or Answer while busy
leaves the existing record alone and tells the user to retry.

All eligible entries due together enter `running` in one durable claim.
The scheduler releases Ember's lock before calling `thread.Manager.Send`
with one `OriginWake` message. Its JSON contains `kind: "followup"` and
`followUps` with the exact IDs and running revisions. The runner checks
the guard again at delivery, including after a cold start. It has up to
15 seconds from the claim to start a fresh turn. An expired wake cannot
join a busy turn or survive a disable and re-enable. This path shares the
resident gate, failed-start backoff, hourly wake limit and reminder
attention behavior. Ordinary subscription timers keep their own queue,
catch-up and retry rules.

Acceptance by Send can precede the Claude handshake. The scheduler follows
the exact item and its handled ordinal, with a periodic check for dropped
events. A failed start, dropped message, disconnected process, turn end
without an outcome or 30 minutes without progress makes only the remaining
running entries retryable. A resident report must still match the active
wake and revision. Saving an outcome or asking a question settles that
entry even if another member of the same group fails.

A restart cannot establish which side effects an interrupted turn had.
Any persisted running entry becomes missed before the resident is enabled.
The user can inspect it, run it now, move it or cancel it. There is no
automatic replay or guarantee of exactly-once external effects.

## Verification

The Go race tests cover atomic decisions, conflicting receipts, file
errors, grouping, answers, misses and recovery. The thread manager tests
use the fake Claude process with a controlled handshake to check expiry,
disable, busy turns, wake limits and ordinary wake behavior.
