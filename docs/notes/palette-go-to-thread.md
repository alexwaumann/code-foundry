# Go to Thread (thread.goto)

A quick switcher for threads, as a page of the command palette. Agreed with a user from an
interactive sketch (Go to Thread / Go to Pull Request / cmd+K then a number); this is the
first of two pages. Go to Pull Request comes next, on the same shell.

## What landed

| Path | What |
|---|---|
| `internal/command/commands_view_thread_goto.go` | `thread.goto`, "Go to Thread", View, no chord, always available; a ShowView intent (`ViewThreadGoto`) |
| `gui/frontend/src/lib/gotoThread.ts` | pure: `prQuery`, `nameMatch`, `gotoScore`, `gotoThreads` (filter and order) |
| `gui/frontend/src/lib/gotoList.ts` | pure: `stepKey` (arrow keys, wrapping) |
| `gui/frontend/src/stores/gotoThread.ts` | `presentGotoThread` (the presenter), `openGotoThread` (Enter), `gotoCandidatesNow` (the candidates from the stores) |
| `gui/frontend/src/stores/ui.ts` | `PalettePage` "threads", `openThreadsPalette`, and the palette-pick focus fix below |
| `gui/frontend/src/components/palette/GotoList.tsx` | the reusable shell: field, virtualized one-line rows (`GotoRow`: icon slot, label, muted right text, dimmed), `MatchedText`, footer, keys |
| `gui/frontend/src/components/palette/GotoThread.tsx` | the page: thread rows over the shell |
| `gui/frontend/src/components/sidebar/SidebarRow.tsx` | `RowStatusIcon`, split out of `RowStatus` so the page draws the sidebar's exact icon |

## Decisions

- One flat list, no headings. Every thread that is not archived (`ThreadsData.order`, so a
  plugin's or a resident's own threads are left out, as everywhere the user's threads are
  listed). Archived threads are the Find dialog's (Search Threads).
- Order: snoozed last; then the score; then the current space's threads
  (`spaceOfThread` vs `currentSpaceId`); then the most recent activity (else creation); then
  the id. An empty query is the same order with every score equal.
- Matching: the name as `threadScore` scores it (exact 5, prefix 4, word prefix 3, inside 2;
  no subsequence), the place (project, set label or "No project") as a weaker 1. A query of
  bare digits also matches the linked pull requests' numbers: exact 6 (above any name), prefix
  1 (as a place). Digits after `#` match only the pull requests: exact 2, prefix 1, no names.
  This replaces "digits never match names" (a fuzz pass, docs/notes/fuzz-navigation.md): names
  with issue numbers, ticket ids and years could not be found at all.
- The emphasized run is the prefix, else the first word that starts with the query, else the
  first occurrence: the run the score came from. Accent colour, as the sketch.
- Row: the sidebar row's status icon (`RowStatusIcon`, with its arrival tilt), the name, the
  place on the right, muted (`useThreadPlace`, the set label before the project, as the Find
  dialog's rows). No status words, no pull request tags, no space name. A snoozed row shows
  the sidebar's snoozed mark (AlarmClock) instead of its status and is dimmed.
- An idle thread has no status icon (the sidebar shows only its age there); its slot stays
  empty so the names line up. The sketch drew a small muted circle.
- The list is ranked from the stores as they are when the page opens, and again when a
  thread is added, removed, renamed, archived or snoozed (one string selector over those
  fields), never on activity alone: a working thread's activity moves every few seconds and
  would reorder the rows under the keys. Each row reads its name, icon and place live. A
  first cut re-ranked only on the `order` list; driving it on a dev daemon showed a thread
  archived while the page was open staying listed.
- Enter or a click: `closeQuietly` then `openThread`, as a Find dialog thread name and a
  sidebar click open one (a thread in another space switches to it; a snoozed thread
  opens as the preview tab, as from the sidebar).
- Top-level threads only (a user asked, after the first cut listed every thread): a thread
  another thread created is left out by the sidebar's own rule (`lib/inSidebar`), so a
  child whose creator was removed is listed, as it is in the sidebar. Children are reached
  through their creator's thread info card.
- The pointer highlights a row on `pointermove`, never `mouseenter`, so a pointer resting
  where the dialog opens does not take the highlight.

## The shell for Go to Pull Request

`GotoList<T>` takes the items, `keyOf`, `renderItem` (a `GotoRow`), `onOpen`, the query and
its setter, the placeholder, the accessible label, the empty text and the page name
(`data-mode`). It owns the highlight (`useListSelection`: a new query highlights the first
row), the keys, the virtualizer (fixed 32px rows), scrolling the highlight into view and the
footer (⏎ open, esc close). A new page adds a `PalettePage`, an `open…Palette`, a presenter
and a component like `GotoThread`.

## Focus after a page picked in the palette

Picking a command whose presenter reopens the palette on a page (Search Threads, Go to
Thread) lost the keyboard on Escape: the pick closes the list (forgetting the element it
would hand back) and the presenter's deferred opening noted the closing list's own field,
which is gone by then. Chords never saw it. `closePalette` now keeps what it would have
handed back (`lastReturn`) when it closes without handing it, and an opening while the
keyboard is still inside `[data-region="palette"]` takes it. An opening with the keyboard
anywhere else notes it afresh. A timer that cleared the handoff after the task was tried
first: it leaked between synchronous test steps.

## Gotchas

- `react(only-export-components)`: the shell file exports components and one constant
  only; `stepKey` lives in `lib/gotoList.ts`.
- The component test mocks `useVirtualizer` (jsdom lays nothing out) as the Find dialog's does.

## Checked end to end

`make drive DAEMON=dev` on a scratch home: three no-project threads made with the CLI, one
snoozed, one archived. `code-foundry thread goto` from the CLI opened the page in the window;
the archived thread left the list, the snoozed one moved last and dimmed, and Enter on it
opened it as the space's preview tab, as a sidebar click does.
