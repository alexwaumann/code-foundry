# Ember Focus and Preview

A preview is a local view of one task in the existing Ember pane. The board
and the resident chat remain shared. Opening a preview leaves the composer
in Main chat. A wide pane shows it on the right. Below 760 CSS pixels of
pane width it sits between the header and the conversation. Resizing preserves
the file, version and draft. Close preview also exits Focus.

Focus uses the request’s original user item id. Each message goes through
`thread.send` on the same resident with the usual `Continue request [<id>]`
first line and a `[Focus]` second line. The visible composer text keeps tags
and citations. All task families of that request share one discussion.
A result with no authoritative request allows a preview only. A missing or
changed link during Focus blocks sending and leaves the draft available.
The existing one-shot Continue button still attaches to the Main chat draft.

Back to main chat or Escape switches drafts and leaves the preview in place.
A second Escape closes the preview. Completion, dictation, find and open
dialogs get their own Escape first. The compose store persists text, citations
and attachment records per resident and request. Remounting the editor at a
scope change keeps undo history local. Canceling a queued message restores
the original draft even if the user has switched destinations.

## Reading a discussion

Only a successful standalone exchange with a visible original result folds
under its card. Live, failed, interrupted, mixed and split turns, new result
cards, and messages whose origin is missing remain in the timeline. Show work
restores chronological order. The reply count, Requests, Find and Go to source
can reveal an exchange without switching the composer. The transcript and
Ember’s memory inputs stay in their original order.

## Reviewing a version

The preview reads saved versions on demand. It defaults to the latest matching
result, with a separate Current view while a task is in progress or has no
matching snapshot. Compare reads the selected revision and the preceding one
by exact path. An absent capture means unknown. A recorded deletion is explicit.
A single text revision displays its saved base diff. An image shows its saved
result. File errors and partial snapshots stay visible. For pre-existing results
with no saved version, any checkout view is labeled live. Review on the card
remains the full live checkout and subtask review.

Only the current result accepts an approval. The existing review message and
receipt use the task id and board timestamp, so approving a version cannot
approve its successor or publish a change. The composer draft stays intact.
