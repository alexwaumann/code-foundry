# A page that still uses cf.on

{{cf.provenance}}

`cf.on`, `cf.off` and `cf.sources` were removed, and `cfView.on` and `useEvent` in a plugin's own
page. A call gives no data. The app says so above the page and in `code-foundry page.check`, and
the rest of the page works. Use `cf.watch` (`cfView.watch`, `useResource`):

```js
// Before: cf.on("thread-list", (threads) => draw(threads), (e) => warn(e.message));
cf.watch("thread.list", {sidebar: true, limit: 200}, (r) => { warn(r.ok ? "" : r.error); draw(r.data?.threads ?? []); },
  {select: ["threads.id", "threads.name", "threads.status", "threads.lastActivityAt"]});
```

What is different everywhere:

- The value is in `r.data`, and a list in a field of it. An error comes to the same function, with
  `ok: false`, not to a third one. It has the last `data` too while that may still be right.
- A time is an ISO string without `Ms` in its name: `createdAtMs` is `createdAt`, and
  `Date.parse(t.createdAt)` gives the old number.
- An enum has its full name: `idle` is `THREAD_STATUS_IDLE`, `attention`
  `THREAD_STATUS_NEEDS_ATTENTION`, `merged` `PULL_REQUEST_STATE_MERGED`. The states of a terminal
  and of an action's run are short words still.
- What was null or "" can be left out. Test for `!x`, not `x === null`.

| Source | Now | Other names |
| --- | --- | --- |
| `thread-list` | `thread.list`: `threads` | The last active first, 50 unless you give a `limit`. The archived ones only with `archived: true`. `slug` of a linked PR is `repo`, `backgroundShellsRunning` is `background.shellCount`. Usage by model and day is `thread.usage`. |
| `thread` | `thread.get` with the thread's `id`, and `thread.pending` with it: `requests` | `toolName` is `tool`. `question` is `kind`: permission, question or plan. |
| `gh` | `pr.dashboard`, with `projects: true` for `projectOpen` and `projectMerged`. One PR: `pr.summary`, `pr.checks`, `pr.detail` | `review` is `reviewDecision`, `mergeState` is `mergeStateStatus`, `comments` is `commentCount`. `pr.detail` has the PR in `summary`, and its checks and commits in `commit`. |
| `action` | `action.list`: `actions`, and `action.runs`: `runs` | `running` is `state`: running, done or failed. |
| `plugin` | `plugin.list`: `plugins` | |
| `terminal` | `terminal.list`: `terminals` | `labels` is a list of `name` and `value`. `threadId`, `projectId` and `actionId` are fields now. |
| `project` | `project.list`: `projects`, and `git.worktrees` with a `projectId`: `worktrees`, `remotes` | `isMain` is `main`. In `status`, `ahead` and `behind` are in `upstream`, and `baseRef`, `baseAhead`, `baseBehind` are `name`, `ahead`, `behind` of `base`. No `branch`: detached. All counts 0: not dirty. |
| `workspace` | `workspace.list`: `workspaces` | `members` is a list of project ids. |
| `settings` | `settings.get`, with the `keys` you need: `values`. `settings.file`: `revision`, `loadError`, `issues`, `restartPending` | `values` is a list of `key` and `value`. |
| `update` | `update.get` | |
| `ember` | `ember.board`: `tasks`, `timers`, and `ember.status` | They answer also while Ember is not on screen. |
| `ui` | Nothing. It was removed without a replacement. | |

`cfView.on` and `useEvent` had a plugin's event sources: `threads` is `thread.list`, `gitops` is
`git.operations`, a project's `git_status` is `git.worktrees` and `git.changes`, and the others are
as above. `event` and `snapshot` are gone: a watch gives the whole value each time. A plugin's
program still subscribes to events (the code-foundry-plugin skill's `events.md`).

All fields: `code-foundry data list <resource> --paths`.
