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
