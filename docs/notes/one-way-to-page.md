# One way to page

Every public answer that comes in parts is read on in one of two ways, so that one function can go
through any of them (§15, and the rule `paging` in `cmd/contractlint`):

* A list gives `next`, a text, and the call takes it as `after`. One read both ways gives `before`
  and `after`.
* One text or file gives `next`, a number, and the call takes it as `offset`. Output that is read
  from its end back gives `before`.

Decisions:

* **pr.diff fits `offset` and `next`.** Its parts were never cut between files or hunks: they were
  1 MiB of the patch, moved to the start of a character. So a part number was a byte offset in other
  words. `size` tells how much there is. An `offset` needs the `etag` of the first part, since the
  patch can be another one by then.
* **skill.search and file.infer** counted (`offset`), so an entry that came or went between two pages
  made the next page skip or repeat one. Their cursor has the position and a digest of the last
  entry. The call looks at that place first and answers `changed` if another entry is there. Nothing
  is kept between two calls. A change after that place goes unseen, as it does no harm.
* **ember.archive.read** gave a number. Its `next` is now `<position>.<archive>`, so that it cannot be
  given with another chat.
* **`before` is there only while there is something earlier.** `action.run.output` said `first`, to
  compare with `start`; `terminal.text` said nothing, and a page compared `start` with 0.
* **`mark` is not `next`.** `thread.read` gave `next` also when nothing followed, for reading what the
  thread says later. A loop until there is no `next` would never have ended. `file.read` had the word
  `mark` for that already. An item that is still being written is behind the mark, so it comes again
  whole.
* **thread.read** has `--limit` for `--last`, because with `--after` it was the first ones, and
  `--before`, which only pages had.
* **skill.browse** builds its text from the one read of `skill.search`, so its text and its `--json`
  cannot disagree. Before, it searched twice.
* **file.match.text**: a file's `lines` are `{items, more, total}`. The search stops counting at 999,
  and `total` is left out then, where `lineCount` was 999 with `lineCountCapped`.
* **git.operation.output** says `truncated`. The app keeps the last 64 KiB and wrote that only into the
  text itself.

A list without `next` has no pages, and that is said by its `more`: `thread.list`, `file.match`,
`git.changes`, `pr.reviewers` and others take a larger `limit` or a narrower question. Pages can be
added to one of them without breaking anything.

Gotchas:

* The lint looks at the declared arguments and results. It counts the lists in a result's own fields
  too (`closed` of `notification.list`), not deeper: a pull request's `labels.next` would be found
  by nothing.
* `after` of `thread.wait` names an item and is no paging. The rule only asks for a `next` where the
  answer is a list.
* The page's docs in `earlier-pages.md` have the old names, for pages written before.
