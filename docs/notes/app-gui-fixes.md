# App fixes from a day of use (2026-12-20)

Six things two test days found in the app's own views. None changes the public contract.

## What changed

- **Text in Ember's dialogs.** A memory being written and a note under Review live in
  `stores/emberNotes.ts`, not in the dialog, so Escape, a click beside it and a visit to another
  thread keep them. Saving, sending, Cancel and Back to memories drop them. In memory only, unlike
  `stores/emberFeedback.ts`, and a reset of Ember forgets them.
  - Memory opens again on the latest unfinished one. Each has its own draft: a saved memory by its
    id, a chat message by its source, New memory by neither. An editor left as it opened is no draft.
  - A review note is kept by task, not by result: if the result is revised while the dialog is
    closed, the note is in the editor beside the new result. Nothing sends it but the user.
- **Stop waiting** is not offered for a resident thread, in the pill or in its panel
  (`useCanStopWaiting`): the daemon refuses it, as Ember's wakes run its board. Each row keeps its ×.
  The palette still lists the command there: a command's `When` does not know a thread's kind.
- **Ask Claude on a page** opens the page's thread (`putInThreadComposer` → `openThread`). A tab
  linked to a thread makes that thread the window's selection, so "already selected" never meant
  that its own tab is on screen. A page that no thread wrote or showed still gets a new thread's
  composer.
- **A project's page** gives its project to the command context, and a workspace's page its
  workspace (`deriveContext`), so the palette and keys have the commands the page's menus have. This
  ends the consequence noted in `worktree-panel-tab.md`. There is still no worktree in it: the
  commands that need one stay with the rows.
- **Follow-ups from Requests** opens once the dialog has given the keyboard back
  (`onCloseAutoFocus`). Shown at once, the agenda took the keyboard and Radix took it away when the
  dialog's exit ended, so Escape, which the panel reads itself, did nothing.
- **Back** skips the entry of an empty space while that space is on screen. It has a tab by then,
  and switching to it changes nothing. From another space the entry still goes there.

## Gotchas

- A page opened with `view open file` from a shell has no owner, even with `--thread`. To see Ask
  Claude reach a thread, have the thread write the page.
- Closing the agenda focuses its origin a frame later, which focuses Ember's pane. A script that
  selects something else in that frame loses.
