# Reset Ember

Settings → Ember → Reset Ember is independent of the enable switch and of fresh sessions. Review the counts, type `RESET`, then press **Reset Ember**. Cancel or Escape dismisses the review. A busy resident, a live worker, an unanswered tool request or memory consolidation blocks the operation. Finish or stop work explicitly and review again. Future commitments and unanswered follow-up questions are cleared on confirmation. No deferred reset runs later.

## What remains

Ember keeps its resident thread ID, enabled state, settings and custom SOUL.md. The next message starts a new model session. Project files, shared memory, other threads, worker logs and aggregate usage stay in place. An enabled Ember nods off while the reset runs and wakes when it succeeds. An off Ember stays asleep. Reduced motion skips the animation.

The fresh composer links to the previous conversation. **Requests → Previous chats** also works after the first new message. Each nonempty reset keeps a local read-only transcript of visible message text. Attachment names can appear, without the file bytes. Tools, interactive cards, drafts and comparisons are excluded. Previously shared information can still be in a transcript. Reset provides a fresh start for Ember. It leaves provider data, backups and other copies on the computer untouched.

The daemon stores these transcripts separately in `residents/ember-chats`, outside the resident working directory. They never enter Ember's session seed, consolidation, task history, search or recall. Only the app window can request the archive through the command registry. The app renders plain text in pages of 50. This boundary controls application behavior and does not sandbox a process with filesystem access.

## Commit and recovery

The Settings review expires after five minutes and is tied to the current resident epoch, log, board, timers, memory and commitments. The daemon checks it again with explicit confirmation. The app's command origin is required. A CLI, a page, a plugin or Ember itself cannot invoke reset or archive commands through the registry.

The store fences sends and wakes, verifies the conversation and stops only an idle warm process. It saves the transcript and writes a pending reset record before destructive changes. A failed preparation may leave that process stopped, with the conversation intact. The thread transaction clears the active log, index entries, model context and owned wake subscriptions. The Ember store clears private facts and corrections, generated consolidation logs, requests, tasks, saved versions and follow-ups, then writes a clean seed and a new reset ID. No existing installation needs a migration.

If the app quits after the pending record is written, startup completes that reset before dispatching new work. A failure after that point keeps Ember gated for restart. A changed conversation or incomplete archive stops recovery. The board carries the reset ID across reconnects. Each window uses it to discard stale Focus state, drafts, feedback, undo history and pending UI callbacks without clearing a later draft on every visit.
