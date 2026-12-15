# Follow a project's worktrees from a page

{{cf.provenance}}

"git.worktrees" gives the checkouts of one project: the main one and its linked
worktrees, each with its branch, changed files and sync state. Pass the `id` of any
project from "project.list". Read it once or watch it. Every plugin page and every
trusted HTML file has it.

```js
const stop = cfView.watch("git.worktrees", { projectId }, result => {
  if (!result.ok) return showError(result.error, result.code) // keep the last rows
  const { state, worktrees } = result.data
  if (state === "not-git") return showPlainFolder()
  for (const w of worktrees) {
    const s = w.status // missing while loading, or if it was never read
    const label = w.branch ?? s?.operation?.branch ?? w.head?.slice(0, 7)
    const files = s && s.staged + s.modified + s.untracked + s.conflicted
    renderRow(w.path, { label, files, push: s?.upstream?.ahead, pull: s?.upstream?.behind })
  }
})
```

Use `path` as the row's key. Two checkouts never share one. The optional parts are left
out when there is nothing to say:

| Part | Missing means |
| --- | --- |
| `branch` | HEAD is detached. `head` is the commit. |
| `head` | The branch has no commit yet. |
| `status` | `state` is `loading` or `unavailable`, so nothing is known about the files. |
| `status.upstream` | The branch was never pushed. With `gone: true` it has an upstream that no longer exists, and its counts mean nothing. |
| `status.base` | The remote's default branch is not known, as in a project without a remote. |
| `status.operation` | No rebase, merge, cherry-pick, revert, am or bisect is in progress. A `cached` status never has it. |

What each answer about the whole project means:

| Answer | Meaning |
| --- | --- |
| `state: "current"` | The list is up to date. |
| `state: "cached"` | The app has just started. The list is from when it last ran, and the current one follows. |
| `state: "not-git"` | A plain folder. `worktrees` is empty. |
| Error `unavailable` | The checkouts cannot be listed, for example because the folder was moved. Never shown as an empty list. A watch continues once they can. |
| Error `not-found` | No registered project has this ID. A watch continues if it is added again. |

Each checkout has a `state` too. `stale` means that the last read failed: `status` is the one
before it, from `readAt`, and `error` says why. A `current` status has no time, because
Code Foundry follows the files and keeps it up to date. A watch is therefore called only
when something differs. The counts of commits to pull are as of the last fetch,
which Code Foundry repeats every 2 to 15 minutes.

Reading and watching start no Git command, so a page can watch every project it shows,
within its 16 watches. The result has no threads and no pull requests. Match threads by
`projectId` and `branch` from "thread.list", and ask "pr.branch" with the project's
`githubSlug` for the pull requests of a branch.
