# Lists that say they are cut, and one shape for a commit

* `repo.search`, `pr.reviewers` and `ember.board` are `{items, more, total?}`. `list-cut` in
  `cmd/contractlint` now also refuses an array whose doc ends it at some number ("at most 20") with
  nothing beside it that says so.
* **repo.search**: `total` is GitHub's `repositoryCount`, which the query asked for already.
* **pr.reviewers** was cut in several places without a word. Each search now asks for `hasNextPage`.
  With several words GitHub is asked for each word on its own, and whoever matches all of them is in
  every one of those lists. So `more` is set only if every word's list was cut. The pending requests
  are asked for 100 at a time, which is as many as GitHub takes on one pull request.
* **ember.board** gives the open tasks and those closed today, as the app's board does, not every task
  ever. `from`, `to` and `limit` ask for the closed ones of certain days. A task and its pieces stay
  together: an open task has its closed pieces, and a closed task that is listed has all of its own.
  So `limit` counts tasks, not pieces, and `unclosed` can be told from the list alone. `total` is
  every task, so `more` means "closed tasks are left out". A watch looks again every ten minutes,
  because the day ends without an event.
* `ember.SelectBoard` makes the choice for the read, the command and `BOARD.md`. The markdown's last
  line is now one count ("Not shown: 3 closed"), since the read has only that.
* A commit is `pageapi.Commit` in `git.log`, `git.commit`, `pr.detail` and `repo.activity`. Git now gives
  the commit time and the email in the list too. GitHub's commits have `committedAt` and no
  `authoredAt` or `email`: the polls do not ask for them, and nothing shows them. So
  `committedAt` is the time that every commit has.
* `DefaultBranchStatus.commit` has no author, for the same reason.
* A deleted account is left out of `PullRequest.author`, as it was of reviews and comments. `Person.login`
  is therefore always there.
* Protobuf and what is stored keep `headline`.
