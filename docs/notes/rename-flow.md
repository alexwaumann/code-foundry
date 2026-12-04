# Sidebar rename flow

Fixes from a fuzz pass to the sidebar's inline rename (the field in a thread's row,
`RenameField` in `components/sidebar/SidebarRow.tsx`). The rename is one ui store field,
`renamingThreadId`, and an uncontrolled input that exists only while the row is drawn.

## Starting a rename reveals the row

- `renameInSidebar` (cmd+R, F2, every menu's Rename) goes through a route the selection bridge
  installs (`setRenameRoute`, the `setSelectRoute` pattern): `stores/ui.ts` cannot import the
  sidebar's row builder (`stores/shellList.ts` imports the ui store). With no route installed
  (tests, the classic window) it does what it did before.
- The route, `revealAndRename` (`stores/sidebarRename.ts`), finds the thread's row with the list's
  own builder (`buildShellSections` + `shellRows`) with every section open, so "has a row" cannot
  drift from what the list draws. A row: its section opens (Needs you, Active, Working, Snoozed,
  Archived), the rail gives way to the list, and the rename starts. No row (a child thread, a
  resident one, one of another space that Needs you does not list): the palette's own name prompt
  for `thread.rename` with that thread's context, opened in a microtask (a palette that picked
  Rename closes after the presenter returns), and no inline rename.
- `ShellSidebarList` scrolls to the renaming row when the rename starts and when the row moves to
  another panel, not on every list change (other threads' updates must not move the list while
  the user types). `PanelRows` adds the row to the virtualizer's range (`rangeExtractor`), so
  scrolling away never unmounts the field.
- Gotcha: TanStack Virtual corrects for a row resized above the scroll offset it last saw. The
  row drawn for the field is measured again by its ResizeObserver before the jump's scroll event
  reaches the virtualizer, and that correction puts the list back where it was. The list scrolls
  to the row again two frames later, once it has been measured. The e2e
  (`e2e/rename-flow.spec.ts`) fails without it.

## The rename outlives its field

- The typed text, the caret, the name the rename opened with and the element to give the keyboard
  back to live in `stores/renameDraft.ts`, a plain module (nothing renders from it; a keystroke
  must not notify the many `renamingThreadId` selectors). A row that moves between panels (Active
  to Working on a status change) is a new field; it resumes from the record and puts the caret
  back instead of selecting all (a select-all would let the next key replace the text). Resumed
  untouched, it shows the name as it is now. `setRenaming` drops the record when the rename ends
  or another thread's starts.
- A field that unmounts checks, once the commit is done (a microtask), whether another field for
  the same thread mounted or the row is still listed (drawn once measured). If neither, the rename
  ends as a blur ends it: the typed text is committed when the thread still exists. Commit, not
  cancel: a blur commits today, and losing typed text is the bug this fixes. Cases: cmd+B to the
  rail, a section collapsed, the row moving into a collapsed footer, the thread removed.

## The keyboard stays in the field

- F2 on a row that is not open opens the thread and renames it in one go, and a double click's
  first click opens it: the new tab's prompt then served the open's focus request and blurred the
  field (which commits and closes it). `ThreadComposer`'s focus request now leaves the keyboard
  alone while a rename is on. Its "something took the keyboard meanwhile" check could not see it:
  the field had the keyboard before the request was recorded. A guard in the selection bridge's
  `requestPaneFocus` alone did not fix it (the composer serves the request on mount by itself),
  so only the composer guard is in.

## Names count characters

- The daemon's limit was 200 bytes (`cleanName`), about 66 characters of CJK text; the field had
  no limit and closed before the refusal arrived, losing the text. Now 200 characters (runes) on
  the daemon, "name must be one line of at most 200 characters", and `maxLength={200}` on the
  field (UTF-16 units are never fewer than characters, so whatever the field holds the daemon
  takes). No reopen on failure: the cap makes the refusal unreachable from the field.
