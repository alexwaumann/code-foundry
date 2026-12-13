# Citations: cite text from Claude's answers into the composer

For the current one-click flow, area gestures, review list and message format,
see [Instant and region citations](region-citations.md). The implementation history
below describes the original text-only flow.

Status: branch `cf/citations`. GUI only: no daemon, proto or command change. Approved by
Alex 2026-10-18 from the HTML sketch (`/tmp/cf-cite-sketch/index.html`, `light.html`),
with one change: a multi-line comment field with Cancel and Save at the bottom right.

## What landed

| Path | What |
|---|---|
| `gui/frontend/src/lib/citation.ts` | pure: `Citation`/`CitationBody`, draft token, `citeLink` (projection), `parseCiteLink`, `splitCiteLinks`, `citeLabel`, `quoteAt`, `locateQuote` (re-anchoring), `citableItem`, `placeCite` (placement rules) |
| `gui/frontend/src/lib/prompt.ts`, `lib/userMessage.ts` | the `cite` tag kind; projection and `sentComposerText` take a citation lookup; the bubble reads citation links from either text |
| `gui/frontend/src/stores/compose.ts`, `stores/threadActions.ts` | `Draft.citations`, `putCitation`, `findCitation`, `useCitation`; both sends project citations |
| `gui/frontend/src/stores/cite.ts`, `stores/citeComment.ts` | the flow's shared state: per thread the chip being edited and the open comment with its text (since "The comment stays open" below), Go to source requests, the composer's cite target, the timeline's handle; save, cancel and a chip's click |
| `gui/frontend/src/components/thread/cite/` | `CiteLayer` (Cite button and comment popover), `CiteChip` (the sent chip and its popover), `citeDom` (plain text, offsets, ranges, paint), `reveal` (unfold, scroll, find), `cite.css` (`::highlight`) |
| `components/compose/{TagView,QuoteGlyph,tagContext,tagStyle,PromptEditor}.tsx` | the composer chip (amber, quote glyph, tooltip, click to edit, ring), `insertCite`, `focusCollapsed` |
| `components/thread/{rows,Timeline,ThreadPane,ThreadComposer,UserBubble}.tsx` | `data-cite-item` on the thread's own answers, the timeline handle, the layer, the target, the bubble chip |
| `gui/frontend/e2e/citations.spec.ts` | mock e2e |

## Decisions

* **No command.** Citing is pointer-driven and selection-only, like Copy on a code block
  (`code-block-actions.md`: Copy has no command, Run in terminal does because the daemon
  types). There is no keybinding to register, so nothing goes in `internal/command`.
* **Citable**: the thread's own assistant text items (`TextRow` with an empty
  `parentToolUseId`, in the thread timeline, not the subagent view). Both ends of the
  selection must be inside the same answer (`citableItem`); a selection that runs into a
  tool row, a bubble, another answer or the header shows no button. The exception: an end
  past the answer with no selectable text selected there (`clampToRoot`; a triple-click
  ends at the start of the next block, which can be the next answer, past tool rows whose
  text is `user-select: none`) cites the part in the answer. Intermediate text between
  tool calls counts as an answer too (it is Claude's prose). A subagent's text does not.
* **Plain text**: an answer's text nodes in order with one newline between blocks
  (`plainText`): no button text (Copy, Run), no whitespace-only nodes between blocks.
  The quote is that text between the selection's ends, trimmed; offsets, prefix and
  suffix (32 characters each, one fewer where the 32nd would split an emoji's surrogate
  pair: a lone surrogate does not percent-encode) are into it. The quote is therefore
  exactly what was rendered: inline code without backticks, paragraphs on their own
  lines (table cells too, one per line).
* **Re-anchoring** (`locateQuote`): the offsets when the text there is still the quote
  and the prefix and suffix agree; else every occurrence of the quote, scored by how much
  of the prefix and suffix agree, ties to the one nearest the old offsets; whitespace is
  ignored throughout. Null when the quote is gone.
* **Highlighting**: the CSS Custom Highlight API (`::highlight(cf-cite-held)` for the
  selection kept while the comment field has the keyboard, `::highlight(cf-cite-mark)`
  for a cited quote, amber with an underline). It never touches React's DOM. WebKit and
  Chromium both have it; where it is missing a fixed overlay of the range's line boxes
  outside React's tree stands in (repainted every frame while shown).
* **Placement** (`placeCite`, the sketch's rules): 6px under the quote's last line box,
  centred on the pointer's x (the new citation) or the quote's end (an edit), clamped
  12px inside the thread body; above the first line when the room under it, above the
  composer, is too short, but only when there is room above (else it stays below). The
  comment popover keeps the side it opened on while its field grows (down to the body's
  bottom, or up to its top, then it scrolls), so it does not jump while typing. Hidden
  while its line is out of view (above the body or under the composer). Recomputed every
  frame while shown, from the offsets, so it follows the scroll and a row that remounts.
  (Since "The comment stays open" below, only the Cite button hides; the comment popover
  rests at an edge instead.)
* **Radix**: both surfaces were the shadcn Popover with a virtual anchor (focus, Escape,
  outside clicks, the zoom wrapper); since "The comment stays open" only the Cite button
  is, the comment popover is a plain portal. The cite layer computes the top-left itself
  (`avoidCollisions` off, `updatePositionStrategy="always"`); the sent chip's popover
  anchors at (chip left, bubble bottom) and lets Radix shift it inside the window.
* **The chip** (`cite` tag kind): token `[Assistant quote](cf-cite://<citationId>)` in
  the prompt; the body (quote, comment, source thread and item, offsets, prefix, suffix)
  in `Draft.citations`, kept in memory like attachments, never pruned while the draft
  lives (undo brings a deleted chip back with its body), gone with the draft. Label (since
  the chip-shows-comment change below, the comment's when there is one): the
  first 4 words of the quote, at most 24 characters: cut at the last word boundary within
  them when that keeps at least 12, else mid-word; an ellipsis when anything was cut
  (`The fingerprint then…`; review: the first cut was mid-word, `The fingerprint then
  mat…`). Tooltip: the quote, then the comment muted. Not project-scoped (member changes
  keep it). A token whose body no draft has (copied from a composer that has sent it) is
  dashed, labelled "Quote" and left out of the message; a draft with nothing else does
  not send ("Nothing to send: the quote is no longer in any draft.", `NOTHING_TO_SEND`),
  rather than an empty message or a thread with no prompt. A token copied to another
  composer while its draft lives finds its body there (`findCitation`). A kept
  text (a draft's, a thread's unsent text, a space's No project text: `shell/composerDrafts.ts`)
  is stored with the bodies of the quotes it names, by citation id, so a restart puts the
  chips back live. Before that only the text was stored: after an update's restart every
  quote was a dead "Quote" chip and was silently left out of the message.
* **Insertion**: at the prompt's caret (its end when it was never focused), a space
  before unless whitespace is there, one after; the prompt takes the keyboard after it.
* **Editing**: a click on a composer chip scrolls to its quote (unfolding its turn when
  the answer is folded away), paints it amber, rings the chip and opens the popover there
  with the comment and Save; Save changes only the comment. Closing returns the keyboard
  to the prompt with the caret after the chip. When the quote is not in this thread (a
  token pasted from another thread, a compacted answer) the popover opens above the chip.
* **Buttons**: Cancel (outline) and Save (primary, with the ⏎ glyph) for a new citation
  too, as Alex asked ("Cancel and Save"), rather than the sketch's "Cite ⏎". Enter saves,
  Shift+Enter is a new line, Escape cancels (a click outside cancelled too until "The
  comment stays open" below). The comment is optional.
* **Projection** (T3's format): `[Assistant quote](cf-cite://v1/<threadId>/<itemId>?text=…&start=…&end=…&prefix=…&suffix=…&comment=…)`,
  every value percent-encoded including `!'()*`, `comment` left out when empty. Real item
  ids contain `/` (`msg_…/1`): ids are encoded too (`%2F`). It is both the message text
  and the stored composer text.
* **The bubble** reads citation links from the composer text and, when there is none,
  from the message text (the one exception to "nothing is parsed from the projected
  text"). A message of text and citations only has composer text equal to the projection,
  so `sendThreadDraft` sends none; the link is self-contained, so the chip still draws.
  A link that does not decode stays text. Its popover: the quote muted behind a 2px rule
  (4 lines, then it scrolls), the comment, "Claude · 05:47 AM" (the answer's time), and
  Go to source (scroll there, flash the quote for 1.6 s). Disabled with "No longer in this
  thread" when the item is not in this thread's items. The cite layer takes the request
  (`takeFlash`), so it is not replayed when the thread is shown again. A link typed or
  pasted by hand draws a chip too: the bubble cannot tell it from a projected one, and it
  is a valid citation (the e2e relies on it).

## Gotchas

* The cite layer is a sibling of the Timeline, which is keyed by the thread id: keying
  the layer by the same id gave React two children with one key and the layer never
  mounted. It is keyed `cite:<id>`.
* A popover that opens hidden (its first placement frame has not run) cannot focus its
  field: the chip edit left the keyboard in the prompt with the chip node-selected, and
  the next key replaced the chip. The field focuses once the surface is shown. Found in
  the live check; the e2e asserts the focus now.
* Radix `PopoverTrigger` together with a virtual `PopoverAnchor` positioned the sent
  chip's popover at (0, 0): the chip is a plain button that toggles the popover, and an
  outside interaction on it is ignored so it does not close and reopen.
* `UserBubble.test.tsx` mocks `@/api/threads` partially: importing the quote glyph from
  `TagView` pulled the compose store into the bubble. The glyph has its own file.
* Chromium starts a text drag when a drag begins inside a selection, and autoscrolls the
  list when a drag runs near its edge: the e2e clears the selection first and centres the
  row before selecting.
* `Range.toString()` includes the whitespace nodes between blocks that the plain text
  skips, and the text of `user-select: none` rows (tool rows) that `Selection.toString()`
  leaves out; nothing reads it for offsets, and `clampToRoot` checks selectability per
  text node instead.
* WebKit can draw macOS Writing Tools' badge at the left of a fresh selection in the
  Wails window; it is the system's, not ours.
* Running a second Playwright run while the full suite ran cleaned its shared
  `test-results` directory (a trace ENOENT in two unrelated specs), as noted in
  `composer-tags-4-files.md`.

## Live check (scratch daemon, 2026-10-18)

`make build gui-build`; `CODE_FOUNDRY_HOME=/tmp/cf-cite-home bin/code-foundry daemon
--dev`; a plain folder `~/cf-cite-scratch` added as a project; one thread on Haiku 5.5
(`claude-haiku-5-5[1m]`), medium, asked for two paragraphs and a two-item list about a
count-based PR fingerprint. The GUI as an isolated copy on that home, driven with CGEvent
clicks and drags.

* Dragging over "The fingerprint then matches the old value" showed Cite 6px under the
  line, centred where the pointer let go. Cite turned into the popover in place, the
  selection painted while the field had the keyboard; a two-line comment, Enter: the chip
  `The fingerprint then mat…` at the caret (now `The fingerprint then…`). A second citation of the bold lead-in
  "Fingerprint the full state:" with no comment.
* A click on the first chip: the quote amber and underlined, the chip ringed, the comment
  prefilled and focused; Escape returned to the prompt.
* Sent. The stored message text (and what Claude got):
  `[Assistant quote](cf-cite://v1/s-9a4536786a78/msg_011Cg9a1N2WWmHChjpMvTZjG%2F1?text=The%20fingerprint%20then%20matches%20the%20old%20value&start=211&end=253&prefix=…&suffix=…&comment=Is%20the%2030%20s%20idle%20tick%20configurable%3F%0AIf%20not%2C%20make%20it%20a%20setting.) is that right? Start with [Assistant quote](cf-cite://v1/…?text=Fingerprint%20the%20full%20state%3A&…) and keep the setting small.`
  Haiku answered about each quote by name ("The second quote is right. Fingerprinting the
  head SHA …"; "The first quote describes a general failure mode …").
* The bubble drew both chips; the first's popover showed the quote, the comment and
  "Claude · 05:47 AM"; Go to source scrolled the answer into view and flashed the quote.
* The same in the light theme. Screenshots: `docs/notes/citations/dark.png`,
  `light.png` (2x2 each: selection and Cite, the comment popover, chips with one being
  edited, the sent bubble's popover); full-size originals on `cf/citations-shots`.

## Verified

* `make check` green: gofmt, vet, staticcheck, `go test -race ./...`, typecheck, lint,
  vitest. Vitest: `lib/citation.test.ts` (token, label table, link round trip with
  special characters, malformed links stay text, `quoteAt`, `locateQuote` table:
  offsets right, text inserted before, several occurrences, other surroundings,
  whitespace changes, gone, nearest on a tie; `citableItem` table; `placeCite` table),
  `lib/prompt.test.ts` (cite tokens, a sent link is not a draft token, projection with
  and without a body, not project-scoped), `lib/userMessage.test.ts` (sent composer
  text, project-then-parse round trip from either text, next to a tag and across lines),
  `components/thread/cite/citeDom.test.ts` (plain text, offsets, ranges, re-anchoring
  after a re-render), `CommentForm.test.tsx` (keys table: Enter, Shift/Alt/Cmd+Enter,
  IME; focus and caret; Cancel and Save).
* `e2e/citations.spec.ts` (WebKit and Chromium, twice each): select → Cite (position) →
  comment (held paint, Shift+Enter) → chip and token → tooltip → edit from the chip
  (focus, amber paint, ring, Save, back to the prompt) → send (the link's exact shape,
  prefix and suffix) → bubble chip → popover (position, quote, comment, time) → Go to
  source (flash); no button in a bubble, across into a bubble, a click elsewhere hides
  it; Escape, a click outside, an empty comment, Backspace and undo; a folded turn
  unfolds for its chip; a link to an item the thread lacks: "No longer in this thread".
* `make gui-e2e` (full suite, run while the GUI build and the live check loaded the
  machine): 921 passed, 46 skipped, 9 failed, none of them in the composer or the
  timeline (`projects.spec.ts:349`, `settings.spec.ts:293` and `:507`,
  `threads.spec.ts:242`, `usage-page.spec.ts:36`, `worktree-panel.spec.ts:112`; two of
  them the `test-results` clobber above). Re-run alone in both browsers: 12/12 passed.

## Review (2026-10-18)

An independent review of the branch. Fixed, each with a test:

* The chip label cut mid-word at 24 characters (Alex's change): now at the last word
  boundary within 24 when that keeps at least 12 (`citeLabel` table).
* A prefix or suffix whose 32-unit edge fell inside an emoji held a lone surrogate, and
  `encodeURIComponent` threw on send (`URIError`), so the message did not go. The context
  stops short of the pair; `encode` also maps any lone surrogate to U+FFFD (`quoteAt`
  test, link round trip).
* Go to source was kept in the store, so showing the thread again replayed it: a scroll
  to the old quote and a flash (reproduced in WebKit and Chromium). The layer takes the
  request; the run is cancelled by the next one or the unmount (e2e).
* A triple-click on an intermediate answer's paragraph in WebKit ends at the next
  answer's first paragraph, offset 0, past the tool rows: no Cite button. `clampToRoot`
  (unit table, e2e).
* A draft of only an orphan token projected to "" and sent it: the daemon answered
  `missing required argument "text"` (thread.new would have made a thread with no
  prompt). Now the composer's error says so and nothing is sent (e2e).
* A pending chip edit (its quote still being found) survived the layer's unmount and
  reopened on return; the unmount ends any edit of this draft. The mouseup's deferred
  check is cleared on unmount.
* The held paint was repainted only when the root or its text node count changed; it now
  compares the span's range, so replaced text nodes repaint.
* The composer chip's tooltip switched between controlled and uncontrolled (a React
  warning in every e2e run); it is controlled throughout.

Checked and left: the link round trip with `)`, `(`, `%`, `&`, `#`, `=`, `?`, newlines,
emoji and ids with `/` (all percent-encoded; the link has no whitespace or parentheses);
the draft token regex does not take a sent link (`/` in the id); several citations next
to other tags (`userMessage` tests); a streaming answer while the comment field is open
(the held range follows the delta and the turn's end); a selection from a list item into
a code block (one answer: cited, the Copy/Run buttons left out); a selection into a bubble
or across two answers (no button); the subagent view (no layer mounted: it replaces the
thread body) and PR panel markdown (no `data-cite-item`); Claude echoing a `cf-cite://`
link (the sanitizer drops the scheme, the text stays); thread switches (the layer is
keyed by thread, listeners and frames go with it, paints are cleared).

## The chip shows the comment (2026-12-04)

A user asked for the chip to show what they wrote, not what they quoted: several chips
quoting one answer read alike, and the comment is what tells them apart.

* Both chips (composer and sent bubble) take their label from `citeChipLabel` in
  `lib/citation.ts`: the comment cut by the same rule as the quote (4 words, 24
  characters, word boundary, ellipsis); with no comment (empty or whitespace only), the
  quote's first words as before. A multi-line comment collapses to one line (whitespace
  folds, as for the quote) rather than keeping only its first line, so a short second
  line still shows.
* The composer chip's tooltip: the quote (now hidden whenever there is a comment), then
  the comment muted only when the chip does not show it whole (`citeChipShowsComment`):
  a comment that fits on the chip is not repeated (tooltips show only hidden text). With
  no comment it is unchanged: the full quote.
* The sent chip's popover is unchanged (quote, comment, source). Its `aria-label` still
  names the quote and now adds the comment (`Quote: …. Comment: …`), like the composer
  chip's, so a screen reader hears what the chip shows.
* The dashed orphan chip still reads "Quote".
* Tests: the label and the "shows it whole" rule are a table in `citation.test.ts`; the
  sent chip's text and label in `CiteChip.test.tsx`; `e2e/citations.spec.ts` only had its
  chip text updated.

## Marks per thread (2026-12-04)

A user reported quote highlights staying painted when they should be gone. Several thread
bodies can be on screen at once (tiled panes), each with its own cite layer, and every
layer painted the same `CSS.highlights` entries (`cf-cite-held`, `cf-cite-mark`; one
overlay host per name in the fallback).

Causes and fixes:

* **Paint was app-wide.** One layer's paint replaced another's range, and one layer's
  clear (a close, an unmount) cleared the other's; the layer whose range was replaced did
  not repaint, because its frame loop repaints only when its own range changes. `paint` and
  `paintAll` now take an owner: citeDom keeps each name's ranges per owner and sets the
  registry entry to the union of all owners' ranges (a `Highlight` takes many), deleting it
  when none remain; the overlay fallback keeps one host per owner. Clearing touches only
  the caller's ranges. A cite layer paints its popover's span under `cite<useId>` and Go to
  source's flash under `cite<useId>:flash`, so the flash's end no longer needs to ask
  whether the popover is painting (the old `if (!openRef.current)` guard). Owners are per
  mounted layer, not per thread id: two layers may briefly show one thread (Ember's chat
  and a tab), and a layer moving between panes may mount before the old one unmounts.
* **Go to source twice.** Cancelling the previous run stopped its timer and listeners but
  left its mark; when the new quote was not found the old mark stayed for good. Cancelling
  a run now clears its mark.
* **Editing a chip whose quote is not in the thread.** With chip 1's popover open, a click
  on chip 2 whose quote is gone opened the popover above the chip with no anchor; the frame
  loop never painted, so chip 1's mark stayed until the popover closed. The frame loop's
  cleanup now clears what its open painted; the next open paints its own on its first tick
  (same commit, no flicker), or nothing.
* **A flash's timer while the Cite button was up.** The timer skipped its clear whenever
  anything was open, the Cite button included, and that flash mark stayed. Fixed by the
  flash owner above.
* **A close racing a frame tick in the overlay fallback.** A close from the mouseup's
  deferred check commits on a later task; a frame between them repainted the overlay from
  the stale open (the fallback repaints every tick) and nothing cleared it. The frame loop's
  cleanup clearing its paint covers this too.
* **The find bar in two panes.** `cf-find` / `cf-find-current` had the same collision
  (each thread's find bar has its own layer): `paintMatches` and `clearMatches` take the
  find layer's owner. The search dialog's preview (`cf-search*`) and the palette's text
  preview (`cf-text-search*`) are one of a kind and paint under a fixed owner. File tabs'
  find (`cf-file-find`) already kept its ranges per tab (`files/fileFindPaint.ts`).

Checked and ruled out: a hidden tab's layer (an inactive tab mounts nothing, PaneView
`SurfaceBody`, so its unmount was cause one, now owner-scoped); a reveal resolving after
the unmount (the run's `live` flag; the edit effect's `live`); a held flash's listeners
after a cancel (removed by `unlisten`); the popover's span over replaced text nodes (the
frame loop repaints when the range changes, as before).

Tests: `citeDom.test.ts` (two owners' union under one name, the overlay's host per owner),
`CiteLayer.test.tsx` (two layers, one unmounting; both flashing; Go to source twice with
the second not found; the flash timer with the Cite button up; editing a chip whose quote
is gone). All five component tests failed on the old code. `e2e/cite-panes.spec.ts` keeps
only the real registry with two panes: pane 1's edit mark and pane 2's flash at once, and
pane 1's mark staying when pane 2's flash ends (on the old code pane 1's mark was lost).

## The comment stays open (2026-12-04)

A user lost typed comments: they clicked into another pane to copy text to paste into the
comment, and any click outside the popover cancelled it. Agreed from sketches with the user;
built as agreed.

Decisions:

* **Only Save, Cancel or Escape in it close the comment popover.** A pointer down or focus
  anywhere else (the same pane, another pane, another app, the composer) leaves it open with
  its text, for a new quote and for a chip's edit alike. The Cite button (before the comment)
  is as transient as before.
* **The open comment is the thread's, not the layer's**: `stores/cite` keeps `comments`
  (mode, citation body or edit id, anchor offsets, tint) and `texts` (what is typed) per draft
  key, one per thread, and `editing` (the chip edit asked for or open) per draft key too, so
  two panes each have their own. An inactive tab mounts nothing, so a layer mounting again (the
  tab shown again, the thread moved to another pane) finds it and shows it at the quote with
  the text, the quote painted, the field focused. Memory only: no restart persistence, and
  sending does not save or close it.
* **One at a time in a thread**: while it is open a selection in the thread shows no Cite
  button (the mouseup's check returns early), and selecting and copying works normally,
  including in the quoted answer. A click on a composer chip of the thread saves the open one
  first (`stores/citeComment editChip`): a new quote with a comment becomes its chip, one with
  nothing typed (trimmed) is dropped, an edit stores the comment as typed (trimmed, emptied
  too); then the clicked chip's editor opens. The chip already being edited stays open.
* **Resting at an edge** (`lib/citation pinCite`): the natural top (placeCite at the quote,
  keeping the side it opened on) clamped into [top limit, bottom limit − height] every frame,
  so it slides to the edge and stays, like a sticky element, and keeps its left. Top limit
  (`reveal restTop`): 8px (`CITE_REST`, the thread's `--float-gap`) under the body's top, or
  under the running-threads line when that is pinned (`[data-pinned]`, its opened lines too)
  or the find bar, where they lie over it horizontally. Bottom limit (`reveal restBottom`): 8px
  above the pill over the composer when there is one, else above the composer. `dockTop` counts
  the composer row, which is always there at its height and empty without the pill, so it
  stays as it was for the Cite button and the scroll and the rest uses its own measure.
* **A row the list dropped**: far off screen the quoted row is not mounted, so there are no
  line boxes. The edge comes from the row's place in the list (`quoteEdge`: the timeline
  handle's `rowKeys` and `rowStart` against `scrollTop`); with no such row (its turn folded)
  the last side known.
* **Pinned, and only then**, a line over the field: the quote glyph, the quote on one line
  (truncated, the full quote in a tooltip only when cut: `Tip whenTruncated`) and an arrow
  toward it. It is one button ("Scroll to the quote: …"): `revealQuote`, then, when the quote
  is in view but under the popover (resting at an edge over it), a scroll that clears it; the
  keyboard goes back to the field (a press does not take it). The line is a sibling before the
  form, so the field is the same element in both states: text and focus survive.
* **The clamp counts the whole popover.** Below the quote, scrolling up rests it above the pill
  once its own bottom reaches the limit, while the quote is still in view above it; the quote
  then slides under it. That is the sticky element agreed ("slides to the edge and stays"),
  and why the line's click scrolls the quote clear rather than only into view. Its field grows
  up to the whole span between the limits, not to the room on its side, so it never squashes
  as it nears an edge; a long comment near an edge can push it into resting there.
* **No jump at the hand-off**: when the line comes or goes, the frame loop draws it at once
  (`flushSync`) and places the new height in the same frame. Not from the effect's first,
  synchronous placement (React cannot flush from an effect): that one sets it for the next
  frame. The first placement stays synchronous so keys typed right after Cite are not lost
  (deferring it a frame lost the first key in the e2e suite).
* **Not a Radix popover any more**: Radix's dismissable layer closes on outside pointer downs
  and focus, and its Escape listener (document, capture) calls `preventDefault` on any Escape
  while it is the top layer, which would stop the composer's own Escape (ProseMirror ignores a
  prevented event; `shell/fullscreen escapeLeaves` checks it too). The comment popover is a
  plain portal on the body, placed by the frame loop (left and top, no virtual anchor), with
  its own Escape listener (capture) that acts only when the key is in it. It traps no focus and
  blocks no pointer.
* **Stacking**: z-40, under menus, dialogs and the palette (z-50, portalled later), so the
  pill's waiting list and snooze menu open over it (checked by hand in the drive). It hides
  while its thread body is not laid out or a page lightbox covers the body.
* A chip edit whose quote is not in the thread keeps its place above the chip, unpinned; it
  stays open until Save, Cancel or Escape too.
* **A send with a chip's edit open** sends the chip's saved comment (sending does not save)
  and takes the chip with the draft. The popover stays open with its text, now a comment on a
  new quote of the same passage ("Comment on a quote", the held tint); Save puts that chip in
  the next message (`stores/citeComment releaseEdit`, from `sendThreadDraft`). An edit hanging
  over the chip (its quote not in the thread) has nowhere left to show and closes, its text
  with it. A chip's edit Saved after its chip went some other way (the thread removed) makes a
  new chip the same way instead of dropping what was typed.

Not wanted (decided): an "unfinished comment" button by the composer, a docked comment strip,
saving on send, restart persistence, moving an empty comment to a new selection.

Gotchas:

* The Cite button and the comment popover had one surface; they are two now (the button's
  Radix popover, the comment's portal), each with its own ref for the mouseup's "inside" check.
* Nothing outside the layer closed a pending chip edit's popover before; the layer's unmount
  still ends an edit that is only asked for (its quote being found), and keeps one that is open.
* A floating thread info card (the narrow pane's overlay, in the pane at z-30) is under the
  popover where they overlap, as it was.

Tests: `pinCite` table in `lib/citation.test.ts`; store transitions and the three chip-click
cases in `stores/citeComment.test.ts`; `cite/CiteLayer.test.tsx` (outside pointer and focus,
Escape in it and elsewhere, remount with text and paint, no Cite button while open, the chip
click, the pinned line per edge and for an unmounted row, its click). `e2e/cite-stays-open.spec.ts`
keeps the browser's part: a click and typing in another pane, a tab switched away and back, and
pinning under the pinned running-threads line and above the pill with the line bringing the
quote back. `e2e/citations.spec.ts` no longer clicks outside to cancel.
