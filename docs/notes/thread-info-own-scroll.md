# Thread info card: its own scroll, out of the conversation's scroller

Status: one PR, GUI only. Supersedes the design part of
`docs/notes/thread-info-wheel-native.md` (the card inside the timeline's scroller, a wheel
over it chaining to the conversation). The card's place on screen, the `--ti-*` contract and
the scrollbar in the gutter are unchanged.

## Why

A user found it awkward that a wheel over the thread info card scrolled the conversation:
over a card shorter than the pane it scrolled the conversation outright, and over a taller
card the conversation started moving once the card reached its end. The agreed change: a
wheel over the card never scrolls the conversation. A taller card scrolls itself; at its
end nothing else moves; a shorter card does not scroll and a wheel over it does nothing. A
wheel beside or below the card still scrolls the conversation.

Nothing is forwarded, so the pre-#453 bug (JS wheel forwarding, `scrollBy` per event, blank
edges in WKWebView) cannot come back: there is no forwarding to bring it.

## The design

* **The card is the scroller's sibling again.** ThreadPane and SubagentPane render
  `ThreadInfoCard` in the thread body (the `bodyRef` column, inside `PaneOverlay`), after
  the dock, instead of handing it to Timeline's `pinnedLayer`. No ancestor of the card
  scrolls but its own aside.
* **The aside is exactly the card's box.** `absolute`, `top: calc(12px + --ti-find)`,
  `right: --ti-gutter` (12px), `max-height: calc(100% - 24px - --ti-find)`, 320px wide,
  `overflow-y: auto` with its scrollbar hidden, `z-10`. It takes pointer events itself; the
  old `py-3` pass-through strips are now offsets, so the 12px above and below the card are
  plain conversation and a wheel there scrolls the list. See the WebKit gotcha for why the
  aside cannot be `pointer-events: none` any more.
* **No scrollbar measurement.** From inside the scroller the card had to be placed from the
  scroller's padding box, which moves in by the scrollbar's width once the list scrolls
  (`--timeline-sb`), and sized from the list's height (`--timeline-h`). From the body,
  `right: 12px` is the pane's edge less the gutter whether or not the list scrolls, and
  `100%` is the body's height, which is the list's (the dock is absolute over it). Both
  variables, the ResizeObserver that set them and `pinnedRef` are gone; a resize renders
  nothing, as before.
* **The find bar moved with it.** It shared the pinned layer (`FindBar` in ThreadPane and
  EmberPane) and its `right` used `--timeline-sb` too, so it is now a sibling of the
  scroller at `top-3 right-(--ti-gutter) z-10`, same place. A wheel over the find bar no
  longer scrolls the conversation either; it is a 38px control. With the bar gone from the
  layer, nothing used `pinnedLayer`: the prop is removed from `Timeline`, `TimelineList`,
  `EmberTimeline` and `SubagentList`, with the sticky box and `overflow-x-hidden` (only
  needed so a subpixel of the aside could not make the list scroll sideways).
* **Input.** The scroller's `onWheel` no longer sees wheels over the card (not in its DOM,
  not its React child), so the list does not count them as the reader's input and does not
  unpin on a wheel up over the card. `inList` stays: rows' own portalled menus and hover
  cards still bubble through the scroller in React.
* **`paneBox`** (`cite/reveal.ts`) finds the card as the body's child
  (`:scope > [data-testid="thread-info"] > [data-testid="thread-info-card"]`). The overlay
  (`ThreadInfoOverlay`) is outside the body and still does not narrow it.
* **Ember** shared the mechanism only through the find bar; its chat is unchanged otherwise.
  **InlineHtml**'s page modal still covers `right: --ti-inset`, so the card stays usable
  beside an expanded page.

## Focus order

The card now comes after the composer in Tab order (header, conversation, composer, find
bar, card), as it did before #453. Inside the scroller it came before the rows, which #453
accepted as a side effect. The composer is the pane's main control and the card a column of
facts beside the conversation, so it follows them; the find bar takes focus itself when it
opens, so its place in the order matters little.

## Gotchas

* **WebKit hands a wheel a scroller cannot use to whatever is under the pointer.** The first
  cut kept the aside `pointer-events: none` with `py-3` (so the strips passed through) and
  only the card `pointer-events: auto`. A card taller than the pane scrolled itself, but
  once it reached its top the next wheels or two scrolled the conversation underneath,
  though the conversation is not the card's ancestor. Setting the aside to
  `pointer-events: auto` stopped it: WebKit's handoff target is hit-tested, and a
  `pointer-events: none` scroller is skipped, so the list beneath took the wheel. Hence the
  aside is the card's box and takes pointer events. A card shorter than the pane never
  showed it (no scroll room, nothing to hand off from).
* That also means `overscroll-behavior` would not have been the fix: the wheel never
  chained through the DOM.
* With the aside the card's box, a taller card scrolling mid-way is clipped 12px in from the
  body's top and bottom, at the card's own edges; before, its content showed up to the
  pane's edge through the aside's padding. At rest, and at either end, the pixels are the
  same.
* Two worktrees running `playwright test` at once share the mock's default port 7799 and the
  second talks to the first's mock: set `E2E_MOCK_PORT` / `E2E_VITE_PORT`.
* SubagentPane's unit tests mock `TimelineList` and used to drop the card with the
  `pinnedLayer` prop; the card now renders beside the list, so the test stubs
  `ThreadInfoCard` (its groups are `ThreadInfoCard.test.tsx`'s).
* Until the capped lists' fold lands (a parallel change), the card holds two inner scroll
  boxes. A wheel that ends inside one chains to the aside (its DOM ancestor, which takes
  pointer events), and from the aside to nothing.

## Tests

* `e2e/thread-info.spec.ts`: the card's aside is not in the scroller and is exactly the
  card's box (in the geometry test, whose positions are unchanged); a wheel over a short card
  moves neither the card nor the conversation, pinned at the bottom or scrolled up, both
  directions; a wheel in the strips above and below a short card scrolls the conversation;
  a card taller than the pane (forty-turn conversation, 340px window) scrolls itself down to
  its end and back to its top, and the conversation's scrollTop is unchanged past both ends;
  the no-gap test now wheels under the card. Removed: the test that a wheel over a short
  card scrolls the conversation and unpins it. A SHOTS test writes the card's place (and
  under the find bar) with the boxes as JSON, for before/after.
* `cite/reveal.test.ts`: `paneBox` with the card as the body's child and without.

## Verified

* `make check` green.
* WebKit e2e: `thread-info`, `thread-find`, `citations`, `ember`, `subagent-view`,
  `inline-page-shows`, `inline-page-frame`, `thread` (83 passed); the wheel and geometry
  cases of `thread-info` 4 times each (28 passed).
* SHOTS before (main) and after: every box (body, card, find bar, list, scrollbar, dock,
  Jump to bottom) identical but the aside, which now equals the card's box; the card's
  column pixel-identical (the only differing pixels are clock text and the scrollbar thumb).
* The real window (`make gui-drive`, scratch home, one Haiku 5.5 no-project thread asked
  for thirty paragraphs). Wails's `mouse_scroll` is a JS emulation (it walks DOM ancestors
  and calls `scrollBy`), so it only shows the card has no scrollable ancestor: over the card
  it found `html` and the conversation stayed put; over the conversation it scrolled it.
  Native input came from a small Swift helper posting CGEvent scrolls at the window:
  trackpad gestures (began, changed, ended, a momentum tail) and line notches. Short card:
  over the card, up, down and notches, the conversation's scrollTop stayed at 600; over the
  conversation, the strip below the card and the 12px strip above it, it scrolled. A page
  wheel listener confirmed the events landed on the card at the expected point. Tall card
  (window 330pt high, 150% native zoom, 65px of scroll room): gestures and notches took the
  card to its end and back to its top, and past either end the conversation stayed at 680.
  Zoom put back to 100%; the window and its daemon were stopped and the home removed.

## Daemon restart

Not needed: GUI only.
