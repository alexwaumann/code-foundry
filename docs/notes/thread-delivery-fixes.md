# Thread delivery fixes (fuzz pass, group O)

Three daemon bugs about what a thread is told, or keeps, around a restart or a failed start,
and the restart notice's "child threads" wording.

## Restart notice: the message the cut turn was handling (O1)

- `restartWakes.ownTurn` quotes the last top-level user message Claude read
  (`lastReadUserMessage`: not Queued, not Unsent). Messages queued behind the cut turn sort
  after the one it was handling, so the old `lastUserMessage` quoted one Claude never got.
  `lastUserMessage` and `reportCoversTurn` are unchanged on purpose: skipping unread messages
  there would turn "interrupted" into "finished" for a turn with a final report and a queued
  message behind it (a row in `TestReportCoversTurn` pins it).
- A message another thread sent (SentBy) is "a message from thread "Tests" (s-1)" (or
  "another thread" once that thread is gone), not "the user's"; JSON `own_turn_message_from`.
  `keepLive` is unchanged: a selfOnly notice still goes for a peer's message, so a peer-driven
  turn cut by two restarts in a row is still resumed.
- The user's own messages queued behind the cut turn (`cutTurnUndelivered`: the cut turn only,
  walking back past the stop's synthetic turn end to the turn end or fork note before it) are
  counted, never quoted and never resent: "; 2 later messages from the user were not delivered
  to you and are still marked not sent: do not act on them unless they are sent again". JSON
  `undelivered_messages`. Decided by the lead: no automatic Re-send after the wake (the user
  still sees them not sent with Re-send; a silent resend could double work or deliver one the
  user meant to cancel), and no quoting (Claude would act on text the timeline still offers to
  Re-send).
- A selfOnly notice for a turn a wake started now sends nothing even with an unread user
  message behind it (it used to quote that message).

## Restart notice: children or threads you asked (R3, restart half)

`restartNotice.subscriber` is set where the plan is built; an interrupted thread is a child
when `CreatedBy == subscriber`. All children: the old strings, byte for byte. None: "1 thread
you asked was interrupted" / "2 threads you asked were interrupted". Mixed: "2 of the threads
you wait on were interrupted". The zero case: the planner has the subscriber's subscriptions,
so `restartNotice.peers` (a thread subscription on a live thread it did not create) words it
"none of the threads you wait on were interrupted"; otherwise "none of your child threads".
The status strings (waiting.go) are group R's.

## A message whose start failed is not sent (O2)

`Item.Unsent` already meant "a failed delivery"; a start that failed never set it, so Re-send
and Cancel refused the message as "already read by Claude". Now marked (`markUnsent`: not a
Queued one, which its queue's rules handle) at each point a start gives up its message:

- `startStopped`: the launch error (cwd or worktree gone), the spawn error, and the spawn
  refused because the daemon is stopping (`unsentStart`). The PendingFirst written just
  before it is not marked: it stays on the row for the next start.
- `runner.beginClose` and `maybeExited`'s "did not start" branch (`firstNotDelivered`): the
  handshake timeout, the process exiting before its handshake, a close while starting. Here a
  new thread's first message (PendingFirst) is marked too: these paths drop PendingFirst, so
  nothing would ever send it.
- `runner.shutdown`: a stopped thread's message whose process was still starting (not a
  PendingFirst, which the stop keeps).
- `runner.deliver`: the first message's write failing after the handshake (its staged image
  gone): `consume` is a no-op for a message that was never Queued.

Each is covered by a test that fails without it (`TestSendSpawnFailure` rows,
`TestCreateStartFailureKeepsThePrompt`, `TestFirstPromptGoesWithAClose`,
`TestSendBeforeTheHandshakeDaemonStops`, `TestFirstMessageWriteFailsIsUnsent`).

What the user sees: the bubble reads "not sent" with Re-send and Cancel, `thread read` says
"(not sent)", `thread message resend|cancel` work, and the composer's failed-prompt notice no
longer shows for it (composer-failed-notice.md: the rule now drops the failure that belongs to
the unsent message). Another thread's message is marked too and stays that thread's to take
back. Rows written before the fix keep the notice. The daemon's synthetic turn end for the
failed start stays: the timeline shows the bubble, then "Interrupted after …" with the error,
which read fine in the mock; after Cancel that interrupted turn stays without its prompt.

`HandledThrough` is unchanged: a pr.task forward to a thread that fails to start is still
counted handled by the synthetic turn end.

## Unread hold across a reconnect (O3)

See thread-mark-unread.md: a viewer rise no longer ends a held mark while the thread is the
layout's focused thread (the glue now reports every focus change, "" included, and the store
keeps it). A mark made with no viewer is not held. A thread in an unfocused pane still loses
its mark when its view reconnects (accepted).

## Gotchas

- The fake claude's `CF_FAKE_CLAUDE_RESUME_HANG` needs a saved conversation (`--resume`); the
  plain env starts fresh after a close, so the handshake-timeout row holds the handshake with
  `CF_FAKE_CLAUDE_INIT_GATE` instead.
- Two `TestHeldWakesSurviveARestart` rows changed wording: their top thread waits on a lead it
  did not create, which is now "the threads you wait on".
