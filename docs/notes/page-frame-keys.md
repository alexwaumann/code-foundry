# The app's chords in a page frame (2026-12-04)

A fuzz pass found that after a click inside an HTML page (a File tab or a thread's inline
page), cmd+k, cmd+w, cmd+[, the space and pane chords and Escape out of full screen did
nothing, and the click did not focus the pane. A page is a cross-origin iframe: no key or
pointer event in it reaches the app's document.

## What changed

- **Pane focus on entry, host side only.** `lib/frameAttention.ts` `watchFrameAttention`
  takes an `onEnter`, called from its window `blur` when the user entered the frame (the host
  document has focus, the iframe is `activeElement`, and the pointer is over it or Tab just
  went in). `HtmlFrame` focuses its pane then (`focusPaneNow`, the test `PaneView` uses). No
  page message is involved, so a page cannot ask for it.
- **The frame script posts chords** (`internal/preview/frame.js`): a trusted key-down with cmd
  or ctrl, in the bubble phase on `window` (a page that took the chord with `preventDefault`
  keeps it), as `{ type: "cf:chord", key, code, meta, ctrl, alt, shift }`, never the page's own
  editing keys (cmd with c, v, x, a, z, an arrow, Backspace, Delete, Home, End, Tab or Enter
  without shift) nor a ctrl key typed in a text field; and a plain Escape the page left alone,
  unless the page's bridge already sends one (`cf:key`). Nothing typed without cmd or ctrl
  leaves the page. A frame inside the page sends it up through the page, re-validated field by
  field.
- **The app replays what it allows** (`components/files/HtmlFrame.tsx`): a `cf:chord` from the
  frame's own window and origin, while the user is in the frame (the same watcher), outside a
  page check, at most one per `CHORD_GAP_MS` (150 ms), and only when `keys/frameKeys.ts`
  `frameChordAllowed` says so, is dispatched as a key-down on the iframe element. The app's
  normal key handling takes it from there: `handleKeyDown` with the modal gate, the digit and
  palette rules, then `Shell`'s Escape out of full screen. With a lightbox (`onKey`), Escape
  closes only the lightbox.
- **The allowlist is by command, not chord.** `frameChordAllowed` resolves the chord the way
  `handleKeyDown` will in the same tick (`commandBindings`) and allows: the view actions cmd+k,
  cmd+b, cmd+1..9 and cmd+ctrl+1..9 (not zoom, which saves a setting); Escape when it runs no
  command or `thread.agent.up`; and the commands `view.back`, `view.forward`, `view.settings`,
  `view.help`, `view.usage`, `view.thread-info`, `search.open`, `thread.goto`, `pr.goto`,
  `file.find`, `file.find.text`, `thread.next`, `thread.previous`, `thread.needs.next`,
  `tab.next`, `tab.previous`, `pane.fullscreen`, `pane.focus.<direction>`, and `tab.close` only
  from the focused pane whose tab is a file's or a thread's. A frame in no pane (the lightbox,
  a Needs you popup) gets Escape only. A user who rebinds an allowed command moves the
  allowance with it; a command the user binds to an allowed chord is refused.

- **The find bar's keys are the app's** (since 2026-12-20, `page-find.md`): cmd+f, cmd+g and cmd+shift+g
  are taken in the page before its own handlers, and a `cf:chord` of one acts on that page's bar
  (`usePageFind`) and not through the allowlist.

## What a hostile page can at most cause

The page shares its realm with `frame.js`, so it can post any `cf:chord` itself: every one is
taken as forged, and `isTrusted` in the frame is a courtesy.

- With the user's keyboard not in the frame (a background tab, an unfocused window, the pointer
  never entered it): nothing.
- While the user is in the page: one accepted chord per 150 ms, and most of them move the
  keyboard out of the frame, which ends its reach. It can open the empty palette, toggle the
  sidebar, change which thread, space, pane or tab is in front, go back or forward, open
  Settings, Help, Usage, the Find and Go to pages and the thread info card, toggle full screen,
  and close the tab it is shown in (`tab.reopen`, cmd+shift+t, brings it back).
- It can open its own find bar, which takes the keyboard from it, and step in it.
- It cannot type into the palette or any field (only a key-down on the iframe element is
  dispatched), run a command with arguments, archive, snooze, remove, close a pane or another
  tab, start a terminal or a thread, send a message, change a setting (zoom included), or reach
  a command the user bound to an allowed chord.
- Residual risk: a page can forge cmd+k while the user types in it, and the user's next Enter
  would run the palette's first row. `page-verb-gate.md` already accepts this for a page's
  `ui.palette.open`; it now reaches pages the user has not allowed. Accepted: cmd+k from a page
  is the reported bug.

## Decisions

- **Replay over a second dispatcher.** Running the command straight from the message would
  need its own copy of the modal, palette, digit and full-screen rules. The replay runs the
  same code a real key does, and is safe because the allowlist resolves the chord to the
  command `handleKeyDown` runs, and only allowlisted chords are replayed. Every branch ahead of
  the lookup was checked for an iframe target: the Undo toast's Escape only dismisses the
  toast, the modal gate runs fewer commands than the allowlist, and a File tab's find command
  (`file.search`, scoped, outside `commandBindings`) on an allowed chord only opens that tab's
  find bar.
- **Left out of the allowlist:** `tab.reopen`, `pane.move.*`, `pane.collapse`,
  `view.thread-diff`, zoom, and cmd+l (the floating composer: its Enter sends to Claude). Keep
  `tab.close-others` out too.
- **Escape is refused when the user bound it to a command a page may not run** (say
  `thread.interrupt`): full screen does not end from such a page then, as a page must not
  interrupt a thread.
- **No `preventDefault` in the frame.** In WebKit cmd+[ in a frame does not move the frame's
  history (checked in Playwright's WebKit; not in the app's own window, whose drive opens on the
  user's screen).
- **The 150 ms gap** also counts between two chords a person presses: a page's chord that is
  accepted usually ends the user's presence in it anyway. The e2e spec sends one frame chord per
  test for that reason.
- **The daemon writes `frame.js` into each page**, so a page gets the new script only after the
  daemon is rebuilt and restarted. A new script under an old window sends `cf:chord` without a
  nonce, which the old `HtmlFrame` passes to nothing; an old script under a new window sends
  none.
