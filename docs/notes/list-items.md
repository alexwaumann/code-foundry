# A result that is one list has it in items

Breaking change before 1.0 (docs/ARCHITECTURE.md §15, contractlint `list-named`).

- **The question was whether to rename the named lists too**, once the bare arrays were gone
  (docs/notes/cli-results-and-respond.md). Half of the reads said `items`, the other half `projects`,
  `requests`, `pullRequests`, `candidates`. It pays: one function goes through every list, nobody has
  to look up a field's name, and a list that is whole today can be cut tomorrow (`more`, `total`)
  without a new name.
- **What keeps its names**: a result with several lists (`theme.list`, `ember.followup.list`,
  `ember.board`, `git.worktrees`), and a record with a list among its facts (`thread.mcp`'s
  `servers`, `memory.get`'s `entries` beside its limits, `thread.checkouts`, `thread.placement`).
  The rule tells them apart by their shape (`namedLists` in `cmd/contractlint/rules.go`), so a new
  one needs no entry.
- **What is about the list stands beside it**: `unseen` of `notification.list`, `pluginsDir` of
  `plugin.list`, `fetchedAt` of `pr.branch`.
- A selection path changes with it: `["projects.id"]` is `["items.id"]`. A path that is not there is
  refused with `invalid`, so an old page says what is wrong. A page that reads the old field without
  a selection gets `undefined`; `earlier-pages.md` in the pages skill has the table.
- `usePluginActions` still returns `groups`: it is a hook's result with functions beside it, not a
  read's.
- `pageapi.Fields` follows embedded structs now, as encoding/json does; it panicked on a command's
  result that embeds a pointer.
- `gui/frontend/e2e/live*.ts` run only against a real Claude, so nothing in the suite says when they
  fall behind. They still read `threads` of `thread.list` and the thread itself from `thread new`.

## The wait that the rename emptied

`TestPullRequestActions/pr.review` (gh) failed in one of the first two `make check` runs after the
rename. The race was in the test, and the rename made it.

- **Cause.** The story's step before it, `notification.act`, starts a review thread from a card. The
  app withdraws the card about 300 ms later (`githubNotifyDebounce`), and the step waited for that
  with `notification.list … has "notifications":[]`. As `"items":[]` the text also matched the closed
  ones, `"closed":{"items":[]}`, which are empty before. So the step waited for nothing, and the
  withdrawal came during whichever action was next. `thread.compact` had the same text.
- **Fix.** Both wait for `noCards`, whose text goes on with the field after the list
  (`"items":[],"unseen":`), so only the shown ones match.
- **Guard.** `waitsForNothing` (`internal/daemon/daemontest/check.go`) refuses an `Until` that was so
  before the action in a resource that its reply has not changed. It finds the old text in
  `thread.compact` every time. It cannot in `notification.act`, which changes the list by its reply;
  that is why the two share one constant.
- **Lesson.** Where every list is called `items`, a search for text in JSON needs what stands around
  it. The other tests that look for an empty `items` compare the whole result or have one list.
- **Proof**, `-race`, the story side by side in several processes. As it is, six at once at normal
  priority: 12 of 120 failed before, all in `pr.review`, and 0 of 120 after. With the withdrawal held
  back to 2 s: 20 of 20 before, 0 of 20 after. Background priority does not show it (0 of 48 before):
  the story slows down and the 300 ms do not.
