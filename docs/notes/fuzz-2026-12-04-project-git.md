# Fuzz 2026-12-04: project store fixes (group S)

Six findings from a fuzz pass, fixed in one pull request.

## S1: a branch only origin has, not fetched yet

* Scope checked end to end: `project worktree new --branch x` made `x` anew from main
  (reproduced); `thread new --new-worktree --branch feat/x` already fetched it
  (`userBranchExists`), and still does. Only the RPC path changed.
* `CreateWorktreeOptions.ProbeOrigin`, set only by `ProjectService.CreateWorktree`. With
  `Fetch`, no base and no ref for the branch, the store fetches `origin/<branch>` once,
  then git's DWIM checks it out tracking origin. The probe ignores
  `projects.base_from_origin`, as the DWIM fetch already did; `--fetch=false` is the
  opt-out.
* A name origin lacks: one extra round trip, logged at Debug, told as `Missing`. An
  unreachable origin: one Warn, and the base fetch is skipped, so offline costs one
  timeout, not two.
* Left alone: `thread new --branch develop` (no slash) with `develop` only on origin is
  still read from refs on disk (`existingBranchChoice`); fixing it would add a fetch to
  every typed hint.

## S2: a project folder that goes and comes back

* A project in error now keeps one route, its directory (`wkErrorRoot`), which stays in
  the stream's paths although it may not exist. Any change at or below it (but an
  attribute-only one) reconciles; it is recursive because a re-clone's first reconcile
  can run while `.git` is half written.
* Checked on the real FSEvents stream (`TestStreamSeesAMissingProjectReturn`): the
  folder moved away and back, deleted and cloned again, and its **parent** moved away
  and back all reconcile at once. No widening of the stream to the parent was needed.
* "reconcile failed" warns once per error text, then logs at Debug: a broken repository
  in a busy tree now retries on writes.
* This narrows the recorded shortcut "a project in error has no routes"
  (`fsevents-watcher.md`). The poll stays the backstop.

## S3: the Remove project confirm

Text only: it now says the project's actions, display name, include patterns and
workspace memberships are deleted and do not come back on a re-add. The command's
`Description` is unchanged (the guide's byte cap). The mock mirrors the sentence.

## S4: the branch during a rebase

* New `GitStatus.operation_branch` (proto field 17), read from `rebase-merge/head-name`
  or `rebase-apply/head-name` with no git command. "detached HEAD" and `am` give "".
  `project list --json` gains `operationBranch` inside a worktree's status.
* Not put in `Worktree.branch`: `staleHydrated` compares the slot's branch with the
  listing's, and the reconcile, cache and frontend placement code read "detached means
  branch is empty".
* GUI: `worktreeBranch` (sidebar row, header chip, checkouts), the info card's
  `BranchRow` and `collisionHints`' `branchAt` prefer it over the short head while
  detached. `ownMovedText` may still call the checkout moved during a rebase: not this
  item.

## S5: accented letters in branch slugs

`workspace.Fold`: NFD, drop combining marks, then ß, æ, œ, ø, đ, ð, þ, ł, ı (and capitals)
spelled in ASCII. `Slug` and the thread namer's `slugify` fold first; slugs stay ASCII.
A hint with no ASCII spelling at all (`фича`) is refused with a message that says so
and names the way out (a whole branch with a slash is used as written); `фича-2` still
becomes `2`.

## S6: a renamed file counted twice

`mergeFiles` folds an uncommitted rename into the branch's committed entry for its old
path: added on the branch stays `A` under the new name, renamed on the branch keeps the
branch's source, renamed back is `M`. A file re-created at the old path keeps its own
entry; a copy (`C`) keeps its source.
