# Pull requests: nothing lands or closes that nobody asked for

Four findings of the live fuzz round, all older than v0.29.

## Creating a pull request

`pr.create` pushed first and asked later. On the default branch the commits landed there, and only
then did GitHub refuse the pull request.

- **The base and the default branch are never pushed to** (`push` in `internal/workflow/pr/pr.go`).
  Refused before any push: the default branch, and the branch named with `--base`. The default
  branch into another one (a release pull request) still works while origin has all its commits;
  then there is nothing to push, and nothing is.
- **Origin says which is the default branch** (`git ls-remote --symref origin HEAD`), not the
  project store or `origin/HEAD`: those may be from before it was changed on GitHub. That is one more
  request for each `pr.create`. It goes to origin's fetch URL.
- **The branch goes to its own name** (`Run.PushOwn`). `git switch -c feat origin/main` makes `feat`
  track `main`. Plain `git push` then fails, or with `push.default=upstream` pushes to `main`. The
  refspec is written out on both sides because `git push origin feat` follows the upstream there too.
  `feat` tracks `origin/feat` afterwards.
- `git.push` still follows the branch's upstream and the user's `push.default`: there the user asked
  for a push. Where git would refuse an upstream of another name, it is refused in our words before git
  runs, because git's first suggestion is `git push origin HEAD:main` (and the transcript has it).

## Merging with the branch deleted

GitHub closes every open pull request based on a branch when the branch is deleted through its API,
and does not let anybody reopen them while it is gone. GitHub's own button moves them to the merged
one's base first, and so does `pr.merge` now (`moveStacked` in `internal/store/gh/pr_stacked.go`).

- The list is asked of GitHub after the merge, never taken from the cache: it has forks' pull requests
  and those of people nobody here follows.
- The branch stays, and the result says why, when the list cannot be read, has more than 100, or one
  cannot be moved. Those moved by then stay moved, and the result names them.
- What was moved shows its new base before the merge resolves (`Store.confirm`).

## Reopening

`viewerCanReopen` is false for everybody while the base or the head branch is gone, and the mutation
only says "Could not open the pull request." Both cases now ask which branch is missing
(`missingBranch`) and say so as FAILED_PRECONDITION. Checked on GitHub: once the branch is restored,
`viewerCanReopen` is true again.

## Deleting a branch without a merge

`project branch delete --remote` deletes origin's branch with `git push origin --delete`, which closes
them just the same (checked on GitHub). It moves them first too.

- The project store knows nothing of GitHub, so it only says when (`DeleteBranchOptions.BeforeOrigin`):
  every check has passed, nothing is deleted yet, and an error keeps the branch here and on origin.
  `api.Project.DeleteBranch` has the rule, over `gh.Stacked`. It is not called for a branch that a
  worktree has, which git refuses to delete.
- They get the project's default branch: without `--force` the branch was just found merged into it.
- When GitHub does not tell or one cannot move, the error names what is left, and `--force`.
- `--force` moves nothing, as the branch may hold what is merged nowhere. The result names the pull
  requests that GitHub closes, if it can be told within 10 s.
- The repository is that of origin's push URL. One that is not on github.com is deleted from as before.
