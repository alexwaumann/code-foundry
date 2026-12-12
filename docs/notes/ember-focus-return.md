# Leaving and resuming Ember Focus

One resident thread has one virtualized conversation. Previewing a second
result keeps the composer on its current request until an explicit switch.
`switchTo(taskId, expectedRequestId)` takes the original user item's ID.
It checks the live board, both links and both drafts at click time. A stale
link can block sending and switching, but Back and Escape still let the user
return with the draft intact. The first Escape returns to Main chat and the
next closes Preview. Close preview exits Focus directly.

The pane remembers a reading position and a ProseMirror selection per draft
key. The compose store already owns text, citations and attachments. A
selection bookmark preserves direction and tag positions across the keyed
editor remount. A draft changed while away opens at its end. The timeline
bridge belongs to this view, so another view of the resident cannot take the
jump. The list follows the bottom or restores its top row and offset while
measurements settle. First entry tries the original prompt, then its result.
Back restores the previous Main chat preview when there was one. Otherwise
the last focused task stays open. The pane remembers subtask, explicitly
chosen version, comparison and saved file per task. Version and file data
are read again when the preview remounts. These positions and choices live
for the pane's lifetime.

## Optional summary

On return the pane offers a summary only when there is something to quote.
The sources are the focused task's recorded outcome, the most recent
delivered decision linked by the board, and the latest completed answer
to a standalone Focus message for this request. The excerpts are bounded
and labeled. Failed, interrupted and mixed turns, live work and drafts
supply no answer. This is a snapshot on return. No model call is needed.

The user can keep writing, skip, or review and edit in a popover. The pane
remembers edits and dismissals while the same evidence applies. Share in
main chat sends the reviewed text through the existing `thread.send` on the
resident. Neither draft contributes a request reference, text or attachments
to that send. A failed send keeps the edited summary available for retry.

Vitest covers click-time guards, attribution, dismissal and retry. The WebKit
spec `ember-focus-return.spec.ts` exercises two linked requests, editor and
timeline restoration, the saved preview and sharing through the mock daemon.
