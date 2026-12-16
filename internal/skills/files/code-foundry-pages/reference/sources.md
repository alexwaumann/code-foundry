# Live data: what cf.on sends

{{cf.provenance}}

For the code-foundry-pages skill. Contents (grep `^## <name>`): the two shapes (below); Lists
with buttons that update live; Page storage, in detail (limits, `onChange`, how long it lives, a
page that was hidden); External APIs: cf.fetch and tokens; then each source: `thread-list`
(statuses as the sidebar groups them), `thread`, `gh` (PRs, checks, `headSha`), `action`,
`plugin`, `terminal`, `project`, `workspace`, `settings`, `update`, `ember`, `ui`.

**New pages use `cf.watch`** (the skill's "Live data") for threads, pull requests, files, git,
actions, terminals, projects, settings, plugins, updates and Ember: it gives only the fields you select and calls
back only when one changed. Its values have the names of the code-foundry-plugin skill's
`reference/threads.md`, `reads.md`, `app.md` and `own-data.md`, not the ones here. `cf.on` is for
`ui`, the one source without such a resource, and stays for pages that use it.

The value `cf.on(source, fn)` passes to `fn` is the app's own view model, the one its windows
draw from:

- enum values are lower case (idle, merged, running), never THREAD_STATUS_IDLE;
- times are epoch milliseconds in fields ending in AtMs (null when unknown): render them
  with `new Date(ms)`; a field without AtMs is not a time unless this file says so;
- every field listed is present, with "", 0, false, [] or null when empty.

`cf.run(verb, args)` resolves `{text, json}` where `json` is what `code-foundry <verb>
--json` prints: the CLI's shape, with enum names in capitals (THREAD_STATUS_IDLE), ISO
time strings without AtMs, and false, 0 and "" fields left out. The same thread or run
has other field names there. Read a `cf.run` result with the names you saw from `--json`
in Bash, and a `cf.on` value with the names below; never one with the other's.

The fn gets the whole value at once (when there is one) and again after every change.
The third argument, `onError(e)`, gets a refusal (unavailable: the app does not hold the
source now; a misspelt source throws at the call): show `e.message` in the page, or the
user sees a board that never fills. `cf.off(source)`, or the function `cf.on` returns,
ends the subscription.

## Lists with buttons that update live

A change re-draws the list while the user's pointer is on it: a row that moves under the
pointer makes a click act on the wrong one. So:

- keep rows where they are between updates: sort by a stable key (`id`, a creation time),
  or keep the order the rows had and add new ones at the end;
- re-sort (by status, by time) only on a Refresh click, or while nothing in the list is
  hovered or focused (`list.matches(":hover")`, `list.contains(document.activeElement)`);
- each button's handler acts on the id its row was drawn with (`const id = t.id` in the
  closure), never on an index into the latest array;
- an archived or snoozed thread leaves the list at once (filter on `archivedAtMs`,
  `snoozedUntilMs`, `savedAtMs`); after your own Archive click remove the row from the result, not
  from the next update.

## Page storage, in detail

`get(key)` and `keys()` answer at once from the copy the page got with `cf.ready`; `set`,
`remove` and `clear` change that copy at once and return a Promise that rejects when the
storage is full or the write was refused: the value is then put back.

Limits: 256 KiB per page file for everything in it, keys and values as JSON text in UTF-8 bytes.
One value may be any size within that: a list in one key (`s.set("cards", cards)`) is fine, and
a note needs no cap of its own. Only a key's name is limited, to 1 KiB (prefix and `:` included). Every open copy of the page shares one storage: its viewer,
its tabs, the app's other windows, and its own other files opened in its frame.

`onChange(fn)` keeps a copy in step: `fn(keys)` runs once now with every key the prefix holds,
then with the keys (prefix left out) another copy set or removed, or a refused write put back;
`get` already answers the new values. Never for the page's own `set`: draw after it yourself.
It returns an unsubscribe (in React: `useEffect(() => s.onChange(...), [])`). State the page
keeps only in variables is not shared: keep in storage what every copy should show.

**A hidden page is unloaded**: behind another tab or in another space, it stops, and loads
afresh when shown again. So draw everything from storage on load (`draw()` above does), and
keep in it what the user expects back: a draft, the chosen tab or filter. Data fetched from
outside: store the last good answer with its time (`s.set("last", {at: Date.now(), data})`),
draw it at once ("as of 10:42"), then refetch and replace it; on a failure keep it and say so.

**How long it lives**: with the file, by its path. Editing the file in place keeps it. A moved
or renamed file starts empty (the old storage waits 30 days for a file at that path). Archiving
the thread keeps its pages and their storage; removing the thread deletes its pages folder and
those pages' storage (a page elsewhere keeps its own). The user gets back to a page from its Page link
in this conversation or its tab; a thread can open it again with `view.open.page <path>`.

```html
<button id="b"></button>
<script type="module">
  await cf.ready;
  const s = cf.storage("counter");
  const b = document.getElementById("b");
  const draw = () => (b.textContent = `Clicked ${s.get("n") ?? 0} times`);
  s.onChange(draw); // now, and after a click in another copy
  b.addEventListener("click", () => { s.set("n", (s.get("n") ?? 0) + 1); draw(); });
</script>
```

## External APIs: cf.fetch and tokens

The frame cannot sign in: SSO and OAuth redirects fail, and it has none of the user's
browser cookies. For an external API (Linear, Jira, Sentry, a company's own) ask the user to
paste an API token into a password field, keep it in `cf.storage`, and send it in a header
with `cf.fetch`; never write it into the file.

`cf.fetch(url, init?)` has the Fetch API's shape, but Code Foundry makes the request, not
the page, so the browser's CORS check never applies. A page's own `fetch` to an API that
does not allow the page's origin fails whatever the token, and most internal APIs do not.

- `init.method` (GET), `init.headers` an object of strings, `init.body` a string, or an
  object sent as JSON with `Content-Type: application/json` unless you set one;
  `init.timeout` in ms (30 s by default, 120 s at most).
- It resolves for every status with `{status, statusText, ok, url, headers, text(), json()}`:
  `headers` a plain object with lower-case names; `text()` and `json()` read the body, which
  came back whole, and answer at once (`json()` throws on a body that is not JSON). Check
  `res.ok`; on a 401 or 403 ask for the token again; show the status otherwise.
- It rejects with `invalid` (a bad URL, a scheme other than http or https, a Cookie, Origin
  or Host header, a body over 1 MiB, a refused host), `failed` (no answer: DNS, TLS, the
  network, more than 5 redirects or one to another scheme, an answer over 8 MiB),
  `timeout`, or `unavailable` (the page is not trusted). Show `e.message`.
- The app sends no cookies and no Origin, and adds `User-Agent: code-foundry/<version>`
  unless you set one. An Authorization header is not sent on to a redirect to another domain.
- Refused hosts: this Mac's own (localhost, 127.0.0.1, ::1, 0.0.0.0) and link-local
  addresses (169.254.x.x). Private networks (10.x, 172.16-31.x, 192.168.x) are allowed, so
  a company API on the VPN works; a dev server on this Mac only by its LAN address, if it listens on all.
- No click needed: it changes nothing in Code Foundry. A request that changes the service
  (a POST that files an issue) still belongs in a click handler. Fetches count with `cf.run`
  calls: 32 at the app at once, more wait.
- Plain `fetch` still works for an API known to allow any origin (GitHub's does); use
  `cf.fetch` for everything else.

## thread-list

For a new page: `cf.watch("thread.list", {sidebar: true, limit: 200}, fn, {select})`.

An array of the user's threads in sidebar order (threads a plugin owns left out). Each:

- `id`, `name`, `projectId`, `worktreePath`, `workspaceId`, `model`, `effort`: strings.
- `status`: busy, idle, attention, error or unknown. `statusReason` says why in one line
  (finished, at prompt, "permission: Bash git push", interrupted, crashed);
  `statusChangedAtMs`. What they mean to the user, as the sidebar groups them (a board should
  agree with it):
  - **Working**: busy (on a turn), or idle with reason "waiting" or "waiting on ..." (child
    threads, threads, subagents or shells: it will be woken).
  - **Needs you**: attention with any reason but finished: a permission, a question, a plan
    to approve, a notification, a woken snooze, an API error.
  - **Done**: attention with reason finished: a turn ended and the user has not looked yet
    (the sidebar's check mark). Once they look it becomes idle, at prompt.
  - **Error**: error (interrupted, crashed, or another reason): it stopped mid-turn.
  - **Idle**: any other idle, and unknown: nothing to do.
  Three columns: Running is Working; Waiting on you is Needs you and Error; Done is Done and Idle.
- `pinned`; `archivedAtMs`, `snoozedUntilMs` and `savedAtMs`: null unless the thread is
  archived, snoozed or saved for later, a snooze with no wake time (filter those out of a
  board).
- `createdAtMs`, `lastActivityAtMs`.
- `parentId`, `createdBy`, `createdByName`: the thread that started it ("" for the user's
  own; a child is out of the sidebar while its creator exists, so a board that matches it leaves
  out a thread whose `createdBy` is in the list); `labels`: strings.
- `costUsd`: USD so far; `unpriced` true means a lower bound (say so, never $0).
  `usage`: buckets of `model`, `day` (UTC YYYY-MM-DD), `requests`, `input`, `output`,
  `cacheRead`, `costUsd`.
- `contextTokens`, `agentsRunning`, `backgroundShellsRunning`: numbers.
- `report`: null, or the thread's last report: `status` (done, blocked, failed,
  progress), `summary`, `atMs`.
- `linkedPullRequests`: `slug`, `number`, `url`.

## thread

For a new page: `cf.watch("thread.get", {id}, fn, {select})`, and `"thread.pending"` for the requests.
"thread.transcript" has the conversation.

`{thread, pending}`: `thread` is the page's own thread as in thread-list (null before the
app knows it); `pending` the requests it waits on: `requestId`, `question` (true for a
question, false for a permission), `toolName`, `summary` (one line). No conversation items.

## gh

For a new page: `cf.watch("pr.dashboard", {projects: true}, fn, {select})`, and for one
pull request, in these lists or not, `"pr.summary"` (the fields below), `"pr.checks"` or `"pr.detail"`.

Nothing until the app's first read of GitHub (fn is not called). Then the user's pull
requests across GitHub, in any repository:

- `authenticated`: false when gh is signed out (say "gh auth login"); `viewer`: null or
  `login`, `name`, `url`.
- `authored`: the user's open PRs; `reviewRequested`: open PRs waiting for the user's
  review; `reviewed`: open PRs the user reviewed; `recentlyMerged`: merged in the last 7
  days. No closed PRs, and no PR outside these lists.
- `projectOpen`, `projectMerged`: across the projects' repositories only, others' open PRs
  that are none of the user's business and every PR merged there in the last 7 days; each
  `{pullRequests, totalCount, searchUrl}` (the first 50; `totalCount` is exact;
  `searchUrl` opens the full search on github.com). `projectsFetchedAtMs`,
  `projectsLastError`.
- `dashboardsDisabled`: the lists are off in Settings; `fetchedAtMs`; `lastError`;
  `trackedSlugs`: the repositories (owner/name) of the user's projects (the lists are not
  limited to them).
- Each PR: `repoSlug`, `number`, `title`, `url`, `author`, `state` (open, closed, merged),
  `draft`, `headRef`, `headSha` (pr.merge's head-sha), `baseRef`, `review` (approved,
  changes_requested, review_required or null), `checks`: `state` (none, pending, success,
  failure, error, expected), `total`, `passed`, `failed`, `pending`, `skipped`;
  `mergeable` (mergeable, conflicting, unknown or null), `mergeState` (clean, blocked,
  behind, dirty, unstable…; "" when unknown), `createdAtMs`, `updatedAtMs`,
  `mergedAtMs`, `additions`, `deletions`, `changedFiles`, `comments`, `reviewRequests`
  (logins and org/team),
  `partial` (true: only the number is known yet, the title comes later), `nodeId` (the same
  also after the repository is renamed), `revision` (higher in the newer of two answers).
- Green: `checks.state` success, `draft` false, `mergeable` not conflicting.
- A merge from the app moves the PR to `recentlyMerged` at once; still update the row from
  the merge's own result.

## action

`{actions, runs}`.

- `actions`: `id`, `projectId`, `name`, `command`, `icon`, `inTerminal`,
  `onWorktreeCreate`, `position`.
- `runs`: `id`, `actionId`, `actionName`, `command`, `projectId`, `threadId`,
  `worktreePath`, `mode` (terminal or background), `terminalId`, `running` (true while it
  runs; there is no state field), `exitCode` (once not running; 128+n for signal n),
  `startedAtMs`, `finishedAtMs` (null while running), `trigger` (user or
  worktree-create).

## plugin

An array of installed plugins: `name`, `displayName`, `version`, `description`, `state`
(disabled, starting, running, crashed, stopping, stopped, failed), `enabled`,
`lastError`, `needsConsent`, `updateAvailable`, `updateVersion`, `startedAtMs`,
`commands` (each `name`, `title`, `description`) and `surfaces` (each `id`, `title`,
`icon`, `scope`: global, thread, project, worktree or pr).

## terminal

An array of terminals: `id`, `title`, `argv`, `cwd`, `state` (running or exited),
`exitCode`, `startedAtMs`, `exitedAtMs`, `labels` (an object of strings). A page gets no
command lines: what runs in a terminal and its last command are left out here and in the
read verbs (terminal.list, plugin.terminals, layout.show and tab.list).

## project

An array of projects: `id`, `name`, `path`, `githubSlug` (owner/name or ""),
`defaultBranch`, `remotes`, `git` (false: a plain folder, no branch to show) and
`worktrees`, each `path`, `branch`, `head`, `detached`, `isMain` and `status`: `ahead`,
`behind`, `staged`, `modified`, `untracked`, `conflicted`, `dirty`, `baseRef`,
`baseAhead`, `baseBehind`.

## workspace

An array of workspaces (saved project sets): `id`, `name`, `members` (each `projectId`;
its `worktreePath` and the workspace's `branch` are always ""), `rootPath` ("" unless the
workspace came from a folder; `rootMissing` when that folder is gone), `defaultPrimary`
(a project id, or "workspace"), `managedDir` (its instructions and skills folder),
`createdAtMs`.

## settings

`values`: every setting's key (appearance.font_size) to its value as a string ("14",
"true"); `revision`; `loadError`; `issues` (each `key`, `message`); `restartPending`:
keys waiting for a restart. The settings.set verb changes one, after asking the user.

## update

`state` (idle, available, downloading, downloaded, installed, restartRequired, failed),
`currentVersion`, `latestVersion`, `targetVersion`, `channel` (stable or tip), `enabled`,
`checking`, `lastCheckError`, `notesUrl`, `progress`, `failureReason`, and
`lastCheckedAt`: the one time here that is an ISO string (or null), not milliseconds.

## ember

Ember's board, only while the app holds it: Ember's sidebar row, chat or Board panel is
open. Otherwise the subscription is refused: the third argument of `cf.on("ember", fn,
onError)` gets an error with code unavailable and a message saying so. Show that message
to the user (with a Retry button that subscribes again); never show an empty board as
"no tasks". The board:

- `status`: `enabled`, `threadId`, `epoch`, `consolidating`, `counts` (`todo`, `doing`,
  `blocked`, `done`, `cancelled`).
- `tasks` in board order: `id`, `title`, `detail`, `state` (todo, doing, blocked, done,
  cancelled), `parentId`, `threadId`, `outcome`, `branch`, `position`, `createdAtMs`,
  `updatedAtMs`, `doneAtMs`, and `thread`: null, or its worker's `name`, `status`,
  `statusReason`, `reportStatus`, `reportSummary`, `archived`, `removed`.
- `timers`, soonest first: `id`, `nextAtMs`, `every` ("1h", "" for once), `note`.

## ui

A feed: app notices as they happen, nothing at first. Each has a `kind` and its fields:
notify (`level` info, warning or error; `title`, `body`), focusThread (`threadId`),
showView (`name`, `threadId`, `params`), focusTerminal (`terminalId`), focusProject
(`projectId`, `worktreePath`), openPalette (`query`), playAlertSound (`volume`),
showAgentRun (`threadId`, `runId`).
