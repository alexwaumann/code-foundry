# Contextual feedback in Ember

Use Open preview on a task card. The task picker includes completed subtasks.
Focus stays on the family's request, while each piece has its own saved
versions and feedback. Only a saved version matching the current, completed
board result accepts new anchors. The full live Review and older versions
keep their existing roles. A draft in Preview replaces its approval footer
while being prepared. Approval remains a separate review action.

## Anchors

- Click a screenshot or drag a rectangle. From the keyboard use arrows,
  Option for single pixels, Shift to extend, then Enter or Space. Positions
  are integer pixels from the top left of the intrinsic image. The overlay
  scales with the image. A numbered pin focuses its note.
- Click or drag line numbers in a diff, or use Comment on lines and enter
  a range like 3–7. Choose one side at a time. A saved base line refers to
  the base captured with that result. Compare only takes new comments on
  the latest side. Line numbers start at one and include both ends.
- Select a passage in the outcome and choose Comment on selection. For a
  keyboard selection use Comment on outcome, Shift and arrows, then Enter.
  The anchor keeps the quote and half-open UTF-16 offsets into that summary.
  Line and outcome quotes are limited to 2,000 characters each.

Add comment or Command-Enter collects a note. Edit and remove act on the
draft. Send as feedback only leaves the task closed. Request changes asks
Ember to revise it. Neither action answers a permission or authorizes
publishing. No worker stream or alternate conversation is opened.

## Delivery and follow-up

One thread.send carries the existing review marker, verdict and receipt,
a version label and an ordered list of anchors and notes. The user bubble
has a readable numbered copy. The authoritative request comes from the
board, inherited from a parent when applicable. An ungrouped task uses
Review task. The GUI checks the board before staging and again after
checking the newest saved receipt. A race after dispatch is still possible.
Ember must check the receipt with ember task revise before revising.

Each referenced screenshot is read once for sending from the version
archive and staged as a full attachment, in first-mention order. No live
file read or user-supplied attachment path is involved. The composer limit
of ten images applies. PNG, JPEG, GIF and WebP can be sent. AVIF stays
viewable only. Missing or expired bytes block the batch and keep the draft.

The window stores unfinished notes and explicit reviewer checkmarks in
code-foundry.emberFeedback in localStorage. Draft identity includes resident,
request, task, timestamp and version. A stale draft stays available to copy
or discard. A failed command keeps the editor's work. Restore feedback on a
queued or dropped review returns the notes to that same scope. Retry goes
through Preview so the target is checked again. Main chat and Focus have
independent drafts.

Sent notes come from loaded resident user messages. Queued reviews remain
pending and unsent items supply no verdict. Compare can pair a commented
version directly with the latest even across intervening revisions. Exact
paths and the saved-version retention limits still apply. A deleted line
from a saved base opens its original diff. Only Mark addressed records
resolution, against the revision being checked. Reopen clears it. The
checklist is local to the app profile and keyed by receipt, review item and
comment index. Revisions, replies and approvals never check off a comment.
