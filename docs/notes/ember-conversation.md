# Ember’s conversation

Ember still has one resident thread. Its existing watch supplies the transcript and
the shared board watch supplies current task state. Neither the daemon nor the
conversation stores a second history.

`lib/emberConversation.ts` projects the rows from `buildEmberRows` into one virtual
list. A successful folded reply comes first, with the work toggle, Copy and time
underneath. Opening the toggle restores the steps, cost and model. Show work keeps
the chronological turn layout. Live, interrupted, failed and split turns keep their
headers. The original text rows still own Markdown, code, citations and Find.
Approvals and questions still use the thread’s request IDs and composer.

Only a standalone `cf-task` link in Ember’s reply associates a task with a request.
The first link to a family gets one result row keyed by its board ID. A child shares
its parent’s result when that parent exists. A later link jumps to the row even
after a different request or an epoch change. Later prose stays where Ember wrote it.
A wake with a newly linked task gets its own result at that reply. A board read, a
name, a nearby user message or a worker’s activity supplies no attribution. Missing
tasks keep their board links. Unlinked tasks stay on the board.

The list observes task IDs and parent IDs. Only mounted results need the task detail.
A result shows the board’s outcome or progress and exposes worker threads through
the existing thread opener. A pending worker question changes the status. A worker
report by itself cannot mark a task complete. The board lists at most ten descendants
per lead, so a larger team shows the board’s remainder count. Disclosure state lives
under the result key and survives virtual unmounts.
