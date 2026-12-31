# Pages written for an earlier Code Foundry

{{cf.provenance}}

A page that loads `/cf/bridge.js`, or a self-contained one whose first line is
`<!-- cf:artifact -->`, was written for an earlier version of what a page calls: the results of
its calls had other shapes. It still opens and shows itself, with its theme and its storage. Once
it asks the app for something, the app says above it that it needs an update. Its reads, watches
and fetches go through; its actions and every verb that is not read-only are refused with
`unavailable` until the user dismisses that (they think it works). Its `cf.run` and `cf.fetch`
still reject when they fail (`cf.fetch` also on an HTTP error status), but what they resolve with
has the new shape. `code-foundry page.check <path>` names what is old in it.

The other files without a version (`/cf/jsx.js`, `/cf/ui.css`, `/cf/theme.css`, `/cf/tailwind.js`)
are the ones under `/cf/v1/`, so a page that loads them needs no update.

No new self-contained pages are taken: `artifact.attach` and `page.open` refuse a new file that
starts with `<!-- cf:artifact v1 -->`. Write an ordinary page (`react.md`). One that exists still
opens and works, and you can edit it in place.

To update one: load `/cf/v1/bridge.js` (a self-contained page: first line
`<!-- cf:artifact v1 -->`), then go through every call:

| Before | Now |
| --- | --- |
| `await cf.run(verb, args)` resolved `{text, json, exitCode}` and rejected with `e.code`, `e.message` | `{ok: true, data, message}`: `data` was `json`, `message` was `text`. `{ok: false, code, error}` in place of a rejection, also for a verb that ends with an error (`failed`, its `--json` as `data`) |
| `cf.run` of an operation: `cf.run("pr.merge", {"repo-slug", "head-sha", …})`, `cf.run("thread.list")` | `cf.invoke("pr.merge", {repo, number, method, head})`, `cf.read("thread.list")`: `cf.run` answers `invalid` and names the call; arguments are in camelCase |
| `cf.run("thread.open")`, `cf.run("terminal.open")`, `cf.run("terminal.new")` without `focus` | `cf.invoke` of the same with `focus: false`: without it the user is taken there |
| `cf.run("thread.new")`'s thread; a bare list from `thread.reports` | `{thread, reused}`; `{items}` |
| `cf.run("space.list")`, `cf.run("tab.list")` | `cf.read("layout.get")`: `spaces`, each with its panes and their tabs in `root` |
| Another command that has a new name | The refusal of the old one says the new call |
| `cf.fetch` resolved `{status, ok, …}` and rejected with no answer | `{ok: true, data: {status, statusText, url, headers, text(), json()}}` for every answer: `ok` is that there was one, and the HTTP status is in `data` (`status`) (a 404 is `ok: true`). No answer: `{ok: false, code, error}` |
| `result.asked`, `result.exitCode`, `result.reason`, `result.revoked` | Gone: `code` says why a call failed (`errors-and-limits.md`); `declined` is the user's no, `cancelled` the page's own, `timeout` no answer |
| `cf.on(source, fn)`, `cf.off`, `cf.sources`; `cfView.on`, `useEvent` | `cf.watch(name, args, fn)` (`cfView.watch`, `useResource`): the table below |
| `cfView.permissions.request(["background.active"])` | `cfView.workInBackground()`; nothing else is asked for |
| `cfView.prefetchPullRequest(pr)` | `cfView.prefetch("pr.get", pr)`, and call what it returns to end it |
| `pr.detail`'s `detail.pullRequest`, `detail.checks`, `detail.commits` | `pr.get`, with no `detail` around it: `pullRequest`, and the commit's parts in `commit` (`sha`, `checks` with its `items`, `commits.items`) |
| `thread.list`'s `threads`, `thread.prompts`'s `prompts`, `ember.request.messages`'s `messages`, `ember.recall`'s `entries` | `items`, with `more` (the prompts: `prompts` of `thread.search` with `role: "user"`); Ember's two also `next`, to give back as `after` for the older ones |
| The reads `pr.viewer`, `pr.dashboard` (its lists `authored`, `reviewRequested`, `reviewed`, `recentlyMerged`, `projectOpen`, `projectMerged`) and `pr.branch`; `pr.detail` and `pr.checks` | `pr.list`, one list a read: `relation` `authored`, `review-requested`, `reviewed`, `merged` or `project` (with a `state`), or `repo` and `branch`; the account is its `account`. `pr.get`: the checks are `commit.checks` |
| The actions `pr.show`, `pr.refresh`, `pr.ready`, `pr.reopen`, `pr.review.request`, `pr.thread.ask`, `.explain`, `.fix`, `.task`, `.link`; `headSha` of a merge, auto-merge or review | `pr.open`; a read of `pr.get` with `fresh: true`; `pr.draft` with `draft: false`; `pr.close` with `closed: false`; `pr.request-review`; `pr.task` with `kind` `ask` (and the question as `text`), `explain`, `findings` or a task's kind (`review-request` is now `review`, and `review` `changes`); `thread.pr.link` with `{ ask: true }`; `head` |
| A list named for what is in it: `project.list`'s `projects`, `thread.pending`'s `requests`, `pr.branch`'s `pullRequests`, `repo.search`'s `repositories`, … | `items`, in every read that gives one list. The requests are `pending` of `thread.list` |
| `notification.list`'s `closed`, an array of at most 500 | `{items, more, total, next?}`, there only with `closed`: give `next` back as `after` for the page that follows |
| `thread.transcript`'s `earlier`, `later` and `revision`, and `before: items[0].id` | `thread.read`'s `before` and `after`, there when there are more that way: give either back under the same name. `etag` |
| `thread.transcript`'s `agent`: a subagent's `toolUseId` | its `id` in `thread.agents`, as `usage.get` takes it |
| `thread.item`'s `itemId`, `projectIds` of `thread.search` and `thread.prompts`, `thread.attachment`'s `mimeType`, `part` and `more` | `item` of `thread.read`, `projects`, `mime`, `offset` and `next` (a byte offset, as `backdrop.read` has) |
| `pr.diff`'s `part` and `more` | `offset` and `next`, with the `etag` of the first part |
| The reads `git.changes`, `git.compare`, `git.file`, `pr.diff`, `pr.file` | `diff.get` (watch it with `select: ["etag"]` to hear of a change), `diff.file`. A side is a word, `working`, `staged`, `merge-base` or `empty`, or a ref, in place of `{kind, ref}`; `git.file`'s `source` is `side`. A pull request's are the same reads with `repo`, `number` and `head`; its patch is `diff.get`'s `patch` |
| The reads `thread.attachment`, `terminal.get`, `action.run.get`, `action.run.output`, `action.last`, `companion.status`, `editor.list`, `file.match.text`, `file.url` | `file.read` with the attachment's `path`, `terminal.list` with `terminal`, `action.runs` with `run`, `action.output`, `action.runs`, `terminal.list` with `key`, `file.apps`, `file.search`, the `url` of `file.stat` (a read, not a watch) |
| The actions `editor.open`, `file.reveal`, `diff.show`, `pr.diff.show`, `view.open.gallery`, `companion.open`, `companion.focus`, `terminal.reset` | `file.open-in` (with `app: "com.apple.finder"` to show it in Finder), `diff.open` (with `repo` and `number` for a pull request), `file.open` with `images`, `terminal.new` with `key`, or with `replace` |
| `action.run.output`'s `first`, and `before: data.start` there and in `terminal.text` | `before`, there when there is something earlier: give it back as `before` |
| `skill.search`'s and `file.infer`'s `offset` | `after`: `next` of the page before, a text |
| `file.match.text`'s `lines`, `lineCount`, `lineCountCapped` | `lines`: `{items, more, total}`, without `total` above 999 |
| `thread.read`'s `last`, `more` and `next` | `limit`; `before` and `after`, there when there are more that way, and `mark`, to give as `after` later for what is new |
| `thread.search`'s `threads` and `groups` lists, `totalHits`, `totalThreads`, `truncated` | `threads` and `groups` are `{items, more, total}`, a group's hits its `items`; `groups.hitCount` counts the hits in all groups; `partial` |
| `thread.list`'s `archived: true`, `onlyArchived: true`, `resident: true`, `label: "a,b"` | `archived: "include"`, `archived: "only"`, `resident: "include"`, `labels: ["a", "b"]`. `sidebar: false` has only the others |
| `thread.search`'s `children`, `subagents`: true | `"include"`, or `"only"` for nothing else |
| `thread.search`'s `owned` | `plugin`, as `thread.list` has it: a plugin's name, or `*` for the threads of every one |
| `pr.auto-merge`'s `off: true` | `on: false` |
| A setting's `value` in `settings.get`, `defaultValue`, `dependsOnValue` and an option's `value` in `settings.schema`: text such as `"true"`, `"14"` or `"a, b"` | JSON by the setting's `type`: `true`, `14`, `["a", "b"]` (type `list`). A hidden one has no `value`. `min` and `max` only for an `int`. `dictation.other_audio` is `do-nothing`, not `do_nothing` |
| A tool's `isError`, a turn's `isError`, `snoozeEvent.since`, Ember's `doneAt`, a search's `finishedAt`, a project's `githubSlug` | `state` `failed`, `failed`, `snoozedAt`, `endedAt`, `endedAt`, `repo` |

What a `cf.on` source gave has other names too:

- The value is in `r.data`, and a list in a field of it. An error comes to the same function, with
  `ok: false`, not to a third one. It has the last `data` too while that may still be right.
- A time is an ISO string without `Ms` in its name: `createdAtMs` is `createdAt`, and
  `Date.parse(t.createdAt)` gives the old number.
- The words for a state are short still: `idle`, `attention`, `merged`. One of two words has a
  hyphen: `changes-requested`.
- What was null or "" can be left out. Test for `!x`, not `x === null`.

| Source | Now | Other names |
| --- | --- | --- |
| `thread-list` | `thread.list`: `items` | The last active first, 50 unless you give a `limit`. The archived ones too with `archived: "include"`. `slug` of a linked PR is `repo`, `backgroundShellsRunning` is `background.shellCount`. Usage by model and day is `usage.get`. |
| `thread` | `thread.list` with the thread's id in `thread`: its row in `items`, what it waits for in `pending` | `toolName` is `tool`. `question` is `kind`: permission, question or plan. |
| `gh` | `pr.list`, one list a read (`relation`). One PR: `pr.get` | Each list's rows are in its `items`. `slug` is `repo`, `review` is `review.decision`, `reviewRequests` is `review.requested.items` and `latestReviews` is `review.latest.items`, `mergeState` is `mergeStatus`, `comments` is `commentCount`, `headSha` is `head.sha`. `pr.get` has the PR in `pullRequest`, and its checks and commits in `commit`. |
| `action` | `action.list`: `items`, and `action.runs`: `items` | `running` is `state`: running, done or failed. |
| `plugin` | `plugin.list`: `items` | |
| `terminal` | `terminal.list`: `items` | `labels` is a list of `name` and `value`. `threadId`, `projectId` and `actionId` are fields now. |
| `project` | `project.list`: `items`, with `remotes`, and `worktree.list` with a `project`: `items` | `githubSlug` is `repo`. `isMain` is `main`. In `status`, `ahead` and `behind` are in `upstream`, and `baseRef`, `baseAhead`, `baseBehind` are `name`, `ahead`, `behind` of `base`. No `branch`: detached. All counts 0: not dirty. |
| `workspace` | `workspace.list`: `items` | `members` is `projectIds`. |
| `settings` | `settings.get`, with the `keys` you need: `items`. Without `keys` it also has `path`, `loadError`, `issues`, `restartPending` | `items` is a list of `key` and `value`, the value a text, a number, a boolean or a list. |
| `update` | `app.status`: `update` | |
| `ember` | `ember.task.list`: `items`, `timers`, and `ember.status` | They answer also while Ember is not on screen. `items` lacks the tasks closed before today: ask for them with `from`. |
| `ui` | Nothing. It was removed without a replacement. | |

`cfView.on` and `useEvent` had a plugin's event sources: `threads` is `thread.list`, `gitops` is
the `operations` of `worktree.list`, a project's `git_status` is `worktree.list` and `diff.get`, and the others are
as above. `event` and `snapshot` are gone: a watch gives the whole value each time. A plugin's
program watches the same resources with `pluginsdk.Watch`.

All fields: `code-foundry command list <read>`.

## A page that has the new results, and still calls something gone

A page that loads `/cf/v1/bridge.js`, a `<!-- cf:artifact v1 -->` one or a plugin's, can be from before
these changes. It gets no message above it: `code-foundry page.check <path>` names the calls that are gone.

| Before | Now |
| --- | --- |
| `await s.set(key, value)` of `cf.storage` rejected (also `remove`, `clear`) | `{ok: true}`, or `{ok: false, code, error}`: a `catch` no longer hears of it |
| `if (await cfView.act(key))` | `const {ok, error} = await cfView.act(key)`: the result itself is always true |
| `cfView.dictate()` | Gone: a page does not ask for dictated text |
| `cfView.remember(value)`, `rememberDraft(value)` replaced all that was kept | They change the members they name, null removes one, and `remember(null)` all. No need to spread the state before into it |
| `cfView.rememberShared(change)` returned false | The result: `too-large` |
| `cfView.credentials.connect(key, origin)` | `cfView.credentials.configure(key, {origin})` |
| `credentials.fetch`'s `body` in `data` | `data.json()` or `data.text()`, with `status`, `statusText`, `url` and `headers`, as `cf.fetch` answers |
| `cfView.dialogs.register(name, spec)`, `cfView.dialogs.open(spec, initial)` | A question: `cfView.invoke("dialog.show", {title, text, buttons})`. A form: a `Dialog` of `@cf/ui` |
| `cfView.open("thread")`, `cfView.open("terminal")`, and `open-thread`, `open-terminal` in `actions` | `cfView.invoke("thread.open", {thread})`, `cfView.invoke("terminal.new", {thread})` |
| `useResource(name, args, [paths])` | `useResource(name, args, {select: [paths]})` |
| `useThreads()`, `useThread(id)` | `useResource("thread.list", args, {select})`, `useResource("thread.list", {thread: [id]}, {select})` |
| `readPullRequestDiff`, `readPullRequestFile`, `parsePatch` | `usePullRequestDiff` and `Diff`; `cfView.read("diff.get", …)`, `cfView.read("diff.file", …)` |
| `phraseAtCaret(text, before, after)` | A line of your own: a space where the text around the caret has none |
| `ember.task`, `thread.snooze-events` | `ember.task.list` with its `task`; what a thread can be snoozed until is the app's own |
| The reads `thread.get`, `thread.pending`, `thread.removed` and `thread.reports`; `thread.transcript` and `thread.item`; `thread.usage`; `thread.prompts`, and their `id` | `thread.list`: `thread` for the threads you name, `pending`, `removed` and `report`. `thread.read`, with `item` for one whole. `usage.get`. `thread.search` with `role: "user"`. The thread is `thread` |
| The reads `thread.commands` and `thread.snooze.events` | Nothing: only the app has a use for them |
| The reads `ember.archive.list` and `ember.archive.read` | Nothing: a reset deletes Ember's chat and keeps no copy |
| `cf.run` of `theme.show`, `memory.show`, `layout.show`, `ember.task.show`, `ember.request.show` | `cf.read` of `theme.list` (its `theme`), `memory.list` and `ember.task.list` (its `task`); `cf.read` of `layout.get`. Ember's requests are for the user and Ember alone |
| `cf.run` of `usage.show`, `thread.placement.check`, `plugin.env`, `worktree.editors`, `skill.browse`, `settings.path` | `cf.read` of `usage.get`, `thread.placement`, `plugin.list`, `file.apps`, `skill.search`, `settings.get` |
| `cf.run` of `thread.items`, `plugin.threads`, `plugin.terminals` | `cf.read` of `thread.read`, of `thread.list` and `terminal.list` with a `plugin` |
| `cf.run("thread.wait", {thread})` | `cf.watch("thread.list", {thread: [id]})` until the thread is no longer busy: `verbs.md`, "A thread's turn" |
| `cf.run` of `daemon.start`, `plugin.new`, `plugin.check`, `page.get` | Nothing: a page that runs has its app; an agent makes and checks a plugin with the CLI; the app gives a page what it needs as it opens it |
| `cf.readOnly`, and the read verbs that `cf.run` ran without a click | Gone: `cf.run` runs a plugin's own commands, from a click, and the app's reads are `cf.read` and `cf.watch` |
| `pr.github.open`, `pr.link.open`, `pr.search.open` | `cf.invoke("url.open", {url})`: a pull request's `url`, the link, the `searchUrl` of a project list of `pr.list` |
| `pr.link.copy`, `pr.branch.copy` | `cf.copyText(text)`: the pull request's `url`, its `head.branch` |
| `search.activity` | `search.list`: the `state` and `unseen` of its `items` |
| `ember.reset.review`, `thread.pull-request-owner` | Nothing: only the app has a use for them |
| `bundle` of `editor.icon` | `icon` of each app in `file.apps` |
| `status` of a search, a subagent (`thread.agents`), a tool call, an MCP server, a step of a thread's `setup` and a notification; `unseenStatus` | `state`, `unseenState`. A thread, its report, a changed file and a check keep `status` |
| `at` of a report, of Ember's messages and records and of a plugin's log line; `sentAt` of a prompt, `itemCreatedAt` of a search's hit | `createdAt`. An archive of Ember's has `archivedAt`, its use `lastUsedAt` |
| `reportStatus`, `reportSummary`, `reportAt` of a thread on Ember's board | `report`, as `thread.list` has it |
| `members` of a workspace, `worktreeMode` of a checkout, `refAt` of a setup's step, `sizeBytes` of the dictation model, the level `warn` of a plugin's log line | `projectIds`, `createdWorktree`, `refCommittedAt`, `size`, `warning` |
| `cut` of a conversation's item or a prompt, `inputCut` of a request, `cutStart` and `cutEnd` of a line of `file.match.text` | `truncated`, `inputTruncated`, `truncatedStart`, `truncatedEnd` |
| `ArchiveIcon`, `LucideArchive`, `LucideIcon` of `@cf/icons` | `Archive`, and the type `IconComponent` |
