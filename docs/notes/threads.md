# Thread fixes: remade worktrees, crashes, restart wakes, names, removal

Five findings of a test pass over threads, and what is easy to get wrong about each.

## An existing worktree a cleanup removed is made again

- A thread started in an existing worktree has no branch of its own (`CreatedWorktree` false,
  `Branch` empty), so `recreatable` refused it. The branch is now `recreateFor`: the created
  one, else the HEAD the cleanup recorded in `LastHeads` (`recreate-last-head.md`).
- Only a cleanup records it. A worktree removed by `project worktree remove`, by hand, or before
  this change has no record, and the thread still says that its directory is missing.

## A question the daemon died under

- A clean stop drops the pending requests before it saves the status. A crash or SIGKILL does
  not, so the row came back as "Needs you" with nothing to answer. `unaskLoaded` takes the
  request off as `New` loads the row: an open turn goes on as a cut one (interrupted, with the
  restart note), and with no open turn the thread is "finished".
- A request a lead passed up is in memory only, so it too is gone after a restart.

## One restart, one wake

- A parent was told of the same cut child at every later restart, because the child was still
  "interrupted". `ResumeNote.Told` marks the child once the wake that names it is queued. A
  status change clears it, so a child cut again is told of again.
- It is one more field in the `resume_note` JSON: no migration, and an older build ignores it.

## Names from tool calls

- The naming prompt ended in the user's words, and Haiku with no tools often carried them out,
  writing the calls as text. Measured on one request ("explain this pull request"), 12 calls
  each: 9 of 12 replies were tool calls for a title and 7 of 12 for a title and branch; with
  `namingEnd` after the request, 0 of 12 for both.
- `toolMarkup` is the second guard: a reply that starts with a call is no name, so the thread
  keeps its provisional one. It matches lower-case tag names only, because "<Tool> renders
  twice" is a title.

## Removing a thread names its pages

- `thread.remove` deletes the thread's pages directory and what was saved in its pages. The
  question now names them, the hidden children's too, and says nothing when there are none.
- The question and the removal find them with the same walk (`page.ThreadPages`). A page kept
  anywhere else stays, with what is saved in it.
