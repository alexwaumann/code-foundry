# Git safety, round 2

Three leftovers of the live fuzz round.

## Deleting a branch on origin closed the pull requests based on it

`docs/notes/pr-safety.md`, "Deleting a branch without a merge". `project branch delete --remote` moves
them to the default branch first, or deletes nothing. Of the ways the app deletes a branch on origin
(that one and `pr.merge`) both do so now; `project worktree remove --delete-branch` deletes only here.

## "no checks" of a pull request opened seconds ago

GitHub lists the checks a moment after the push. `pr checks` says "no checks yet: the pull request
changed 12s ago, and GitHub can take a minute to list them" while an open pull request without any
changed less than two minutes ago.

- `--json`, `pr.checks` and `pr.detail` say it as `checks.mayAppearUntil`, the time from which "none" can be
  taken as final; the text is made of it. It is a time and not a yes/no, so that a watch need not be told
  again when it has passed, and the two minutes are known to the daemon alone (`ChecksMayAppearUntil`).
- It counts from the pull request's `updatedAt`. A comment moves that too, so a repository without CI says
  "yet" for two minutes after one. The daemon knows nothing closer: a commit's date is not when it was pushed.
- `thread subscribe --until checks-done` never fired for a pull request without checks.

## A thread could not go on after "Remove worktree"

A thread started in a worktree made for something else has no branch of its own, so only what removes
the worktree can say which branch to make it again on. The cleanups did (`Manager.RememberHead`);
`project.worktree.remove` does now (`RemoveWorktreeOptions.Removed`).

- It is told after git removed the worktree, not before as in a cleanup: git often refuses here
  (uncommitted changes), and a refused removal must record nothing.
- With `--delete-branch` the branch is recorded and then goes. The thread comes back on a new branch of that
  name from the default branch, and its timeline says so, as after a cleanup.
- A folder deleted by hand: git lists the worktree with its branch until it is pruned (three months)
  or something is made there. `withListedHead` asks for it, only when no branch is known.
- A worktree outside the app's worktrees folder is still never made again.
