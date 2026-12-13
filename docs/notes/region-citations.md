# Instant and region citations

Select text and choose **Cite** to insert it at the prompt caret. The adjacent
note button keeps the original comment-first flow. Option-click an element or
Option-drag a rectangle inside an answer, inline visual or Page card. **Cite an
area** arms the same gesture for one use. Escape cancels. Picking a Page card
leaves its dedicated viewer closed.

Numbering follows chip order in each draft and sent bubble. The small thumbnail
stays within the text line. Hover enlarges it and marks a visible source without
moving the thread. Click a chip to edit its note, or open the count above the
composer for all notes, remove controls and jumps to source. The review list
opens over the timeline so the draft stays put.

## Capture and source

The frontend recreates the selected subtree with inert markup, a subset of
resolved styles and any loaded image bytes. WebKit decodes an SVG data URL
containing that subtree into a cropped canvas. The PNG has a maximum edge of
2048 pixels. This is a snapshot of answer content. The surrounding window,
dedicated viewers and other apps are outside the capture. Complex CSS and
pseudo-elements can render differently. The capture skips scripts and external
URLs and rejects subtrees over 6000 descendants.

The source is a thread and item, an element path and tag, and a rectangle in
fractions of that element. Go to source unfolds the row, reopens the target's
tab and disclosures and positions a temporary highlight. The PNG stays the
same when the answer reflows. A highlight can shift on rewrapped prose.

## Drafts and messages

The draft immediately gets a chip. Send and restart wait for staging. A failed
capture keeps the draft editable. Only referenced PNGs count toward the existing
ten-file message limit, and removing a chip leaves no loose image. Crops follow
ordinary attachments. Stored links contain an attachment index. A link cannot
supply a path. Editing or canceling a message restores each crop to its chip.
The normal staged attachment retention period applies.

One plain quote retains its original link format. For regions or several
citations the agent gets numbered markers in the prose followed by quoted
sources in that order. Each source includes the thread and item, a quote and
its surrounding text or a label, normalized rectangle and nearby text, and
the optional user note. Crops travel as regular image attachments. The bubble
reconstructs chips from composer text, separately from the agent's message.

WebKit coverage lives in `e2e/region-citations.spec.ts`. It checks real PNG
pixels and crop geometry, the composer and review list, and returning to a
hidden chart after send. The store and message tests cover staging races,
restoration, attachment ordering and malformed region data.
