# Read and watch data

{{cf.provenance}}

How a page calls the app at all, and the other reads, is in `pages.md`. The `thread.*` reads are
in `threads.md`, the `git.*` reads in `git.md`, files and how to find them in `files.md`, Ember,
the user's searches, preferences and dictation in `own-data.md`, settings, plugins, themes,
notifications, skills and updates in `app.md`. All of them are there for
[a Go backend](#in-the-backend-go) and [in a terminal](#in-a-terminal) too, with the same
arguments, fields and codes.

These two calls have the same names, arguments and results in every page that has them:
`cfView.read` and `cfView.watch` in a plugin's page,
`cf.read` and `cf.watch` there too and in every page with `/cf/v1/bridge.js` (the
code-foundry-pages skill).

## Pull requests and repositories

| Read | Arguments | Data |
| --- | --- | --- |
| "pr.list" | `{ relation?, state?, query?, limit? }`, or `{ repo, branch }` | The pull requests that match in `items` (`more`, `total`), and whose lists they are: the signed-in `account`, `authenticated`, `trackedRepos`, `stats` (monthly activity), `disabled`, `fetchedAt` and `error`. `relation` is one list: "authored", "review-requested", "reviewed", "merged" (the last 7 days) or "project" (the user's projects' pull requests that no other list has, with a `searchUrl` in one `state`). Without it, the first four together. `{ repo, branch }` are those whose head is that branch, of any relation. |
| "pr.get" | `{ repo, number }`, or `{}` for the thread's PR | The PR now (`pullRequest`, as a row of "pr.list" has it: title, state, `head` and `base`, the counts of its `checks`, `review`), the checks, commits and mergeability of one `commit`, and `body`, `labels`, `reviewers`, `comments`, `reviewThreads`, what the user may do (`viewer`, `merging`) and `refreshing`. `review.requested` and `review.latest` are the first 10 `items`, with `more` and GitHub's `total` (left out for a closed PR). [What it asks for](#what-prget-asks-for). |
| "pr.reviewers" | `{ repo, number, query? }` | `items`: users and teams to ask for a review, those asked already first. `more`: more people match, so ask with more of the name. Limit the search text to 256 UTF-8 bytes. |
| "repo.get" | `{ repo }` | One repository of GitHub and where the app would clone it. Not a watch. |
| "repo.search" | `{ query }` | `items`: the 20 repositories of GitHub that match best, with `more` and the `total`. Not a watch. |

Take the one that has what you show. They differ in what they ask of GitHub, which allows the
user only so many requests an hour:

- **None of their own**: "pr.list" and the `activity` of "project.list" are what the app polls about once a
  minute, and so is "pr.get" with `pullRequest` alone selected: that joins the poll while you
  watch it, for up to 100 PRs at a time that are on no list, and asks once for a PR that the app
  has never seen. `fresh: true` asks again now, at most once in 10 seconds for the lists.
- **When something moved**: "pr.get" with no more than `pullRequest`, `commit.sha`,
  `commit.current`, `commit.checks`, `fetchedAt` and `error` selected asks for the checks when
  their counts or the head changed. While checks run and the app is in front, the app looks about
  every 15 seconds (at eight PRs at most). `fetchedAt` moves with each request, so select it only
  if you show it.
- **Each PR by itself**: "pr.get" with any other field asks for everything, once a minute while it
  is watched, however many watch it. It is for the one PR that is open, not for rows.
- **Every call**: "repo.get", "repo.search" and a search with "pr.reviewers".

A read that gives one list has it in `items`, whatever is in it. A list that can be cut short is
`{ items, more, total? }`: `items` are then the first rows, `more` says
there are others, and `total`, where GitHub counts them, how many: "30 of 112". The lists of
"pr.list" have `total`; the `recentlyMerged` of a project's `activity` has only `more`, since GitHub does
not count them for each repository.

Detail and branch reads take any target available to the signed-in account, even without a
linked thread. All give what the app has of GitHub: `fetchedAt` is when it was read, `error` says
why that is older than it should be, and `refreshing` that newer is on its way. Handle missing
data, `disabled` dashboards and lists with `more`.

Tell pull requests apart by `id`, GitHub's node id, which stays when a repository is renamed. The answers of single
reads can arrive in any order: of two with the same pull request the higher `revision` is the newer.
Watches need no such check ([why](#what-belongs-together-comes-together)).

### What "pr.get" asks for

- `pullRequest` is the row that "pr.list" gives at that moment, the same in every field.
- `commit` is what was read of one commit, all of it of the commit in its `sha`: `checks` (the
  counts and their `items`), `commits` (`{ items, more, total }`), `mergeable`, `mergeStatus`,
  `additions`, `deletions`, `changedFiles` and `baseSha`.

After a push `pullRequest.head.sha` is the new head at once. `commit` keeps the one before until
GitHub has been asked, and says so with `current: false`. Otherwise `current` is true, and what both
have is equal. The `stale` of a reviewer and the lines of `reviewThreads` are of `commit` too.

Take the title, state and branches from `pullRequest`, and whatever says how ready it is from
`commit`. **A merge, auto-merge or review sends `commit.sha`** as `head`, the commit whose checks
your page shows. `pullRequest.head.sha` can be one that the user has seen nothing of.

```js
const stop = cfView.watch("pr.list", { relation: "review-requested" }, result => {
  showError(result.ok ? "" : result.error)
  renderQueue(result.data?.items) // without data there is none to show
}, { select: ["items.url", "items.title"] })
// Call stop() when leaving the queue.
```

Each update is complete: show the `data` it has, and nothing from before if it has none. A
watch that fails has the last good value as `data` beside `error` while that may still be right,
as when the user goes offline ([which codes](#why-a-read-failed)). So do not keep a copy for it.
Stop watching targets you no longer display. For React, import `useResource` from `@cf/view`: its
`data` and `error` are the same two.

```tsx
function Title({ target }) {
  const { data, error } = useResource("pr.get", target, { select: ["pullRequest.title"] })
  return <h2>{data?.pullRequest.title ?? error ?? "Loading…"}</h2>
}
```

Pass `null` as the target to suspend the hook. Switching targets clears
the previous value. For a single lookup after mounting, use
`await view.read("pr.reviewers", { repo, number, query }, { signal: controller.signal })`.
The optional third argument is `{ signal, select }`. Abort the previous
search when the input changes. Check `result.ok`
before reading `result.data`.

Inspect what a view may call with `code-foundry plugin check <name> <surface> --model --json`.
To inspect a single result as that view gets it, run

```sh
code-foundry plugin check my-board board --read pr.get \
  --args '{"repo":"owner/name","number":42}' --select pullRequest.title --json
```

## Let each component watch for itself

Call `useResource` or `cfView.watch` where the value is shown. Do not pass it down, and do not
keep it in a store of your own:

```tsx
function Row({ pr }) {
  const { data } = useResource("pr.get", pr, { select: ["pullRequest.title", "pullRequest.checks.state"] })
  return <li>{data?.pullRequest.title} {data?.pullRequest.checks?.state}</li>
}
```

- Every use of the same read, arguments and fields shares one watch. The order of the
  arguments' names and of the fields does not matter.
- All of them get the same object as `data`, so never change it in place. It stays the same
  object until the value is another one, so it can be a dependency of `useMemo`.
- A change of the resource reaches all of its watches together, whatever fields each selects:
  React draws it in one commit, and two components never show different values of one field.
- A component that mounts later starts with the value that is there. One that unmounts, or a
  list in another order, disturbs no other.

A page can have 1000 different watches, so a list of some hundred rows may have one for each. In
a longer list watch only the rows in view. One watch more is refused with the code `too-many`.

## Projects and workspaces

| Read | Arguments | Data |
| --- | --- | --- |
| "project.list" | `{ project? }` | `items`: each project with its folder, default branch, GitHub repository and `remotes`, and `error` if the folder cannot be read; with `project` that one only. `activity` has its repository on GitHub: the `defaultBranch` with its last `commit` and its `checks`, the user's recently merged PRs and monthly counts. To watch. |
| "workspace.list" | `{ workspace? }` | `items`: each workspace with its `projectIds`, folders, `instructions` file and `skills`; with `workspace` that one only. To watch. |
| "project.inspect" | `{ path }` | What adding a folder would add: `git`, and the `childRepos` in a folder that is none. |
| "project.publish-owners" | `{ allowStale? }` | The GitHub accounts a project can be published to, with who may see a repository there, and `fetchedAt`, when the app asked GitHub. |

A project's checkouts, changed files and branches are in `git.md`. For a page about one project
watch "project.list" with its `project`: the others do not wake it. Select `items.activity` only
if you show it: the polls of GitHub wake who does. A watch of a
workspace does not follow the files in its folder: what somebody edits there by hand shows when
a thread in it next ends a turn. A read always looks.

## Actions and terminals

| Read | Arguments | Data |
| --- | --- | --- |
| "action.list" | `{ project?, action? }` | A project's actions, or every project's without `project`, each with its `lastRun`; with `action` the one. |
| "action.runs" | `{ project?, thread?, worktree?, run? }` | The runs since the app started, of every project without `project`: `state` (running, done or failed), `exitCode`, `startedAt`, `endedAt`, `ports`, `terminalId`; with `run` the one. |
| "action.output" | `{ run, limit?, before? }` | What a run in the background printed, and its `exitCode` once it ended. One that ran in a terminal is `invalid`: its terminal has it. |
| "terminal.list" | `{ terminal?, thread?, plugin? }` | What each terminal belongs to, its folder, size and `state`, and whether a command runs (`busy`); with `terminal` the one. Which command is left out: it can hold a secret. |
| "terminal.text" | `{ terminal, rows?, before?, unwrap? }` | What a terminal shows, as plain text. |
| "file.apps" | `{ refresh? }` | The installed editors with their icons, and Finder last. "file.open-in" opens a file or a folder in one by its `bundleId`. It cannot be watched. |

A list never has output, but for the Git operations of "worktree.list" when you select
`items.operations.output` (`git.md`). The two texts come with their newest part, at most about ten times a
second while something prints. `before` is there while there is something
earlier: give it back to read that.

```js
const stop = cfView.watch("terminal.text", { terminal, rows: 200, unwrap: true }, r => r.ok && show(r.data))
const older = await cfView.read("terminal.text", { terminal, rows: 200, before: data.before, unwrap: true })
```

Watching a terminal never resizes it or keeps it open. Its `start` is a row number and moves once
the terminal drops old rows; a run's `start` is a byte position and stays. `title` can change all
the time, so select around it: `["items.id", "items.name", "items.state"]`.

## Select the fields you show

Every read and every watch takes `select`, a list of paths to fields. The data then has those
fields and no others, in the same shape as before:

```tsx
import { useResource } from "@cf/view"

function ReviewQueue() {
  const { data, error } = useResource("pr.list", { relation: "review-requested" }, { select: [
    "items.url", "items.title", "items.checks.state",
  ] })
  if (!data) return <p>{error ?? "Loading…"}</p>
  return <ul>{data.items.map(pr => <li key={pr.url}>{pr.title} {pr.checks?.state}</li>)}</ul>
}
```

A path has the names of the TypeScript declarations, separated by dots. It goes through a list
to each of its rows. One that ends at an object or a list (`"viewer"`) takes all of it. An
optional field can still be missing.

**Select what you draw in every watch that stays open.** A watch calls back when something it
selected changed, and only then. The app asks GitHub about once a minute, and "pr.list" as a
whole changes each time, because its `fetchedAt` does. The list above renders again when a title,
a check or the list itself changed. Other pages may watch the same value and select other
fields: the app still reads it once for all.

```js
const stop = cfView.watch("pr.get", target, render, { select: ["pullRequest.title", "commit.checks.items"] })
const result = await cfView.read("thread.list", {}, { signal, select: ["items.id", "items.name"] })
```

In `useResource` write the list in the call, as above. The same paths are the same subscription
on every render, in any order. Other paths are another one, which starts empty.

TypeScript completes the paths, refuses one that the result does not have, and leaves only the
selected fields on `data`. Without it, a wrong path fails with the code `invalid` and its name.
`FieldPath<T>` and `Selected<T, P>` from `@cf/view` are the types, for a component that takes
such a row: `Selected<PullRequest, "url" | "title">`. Leave `select` out to get everything.
A prefetch takes none: it serves any selection.

## What belongs together comes together

Everything that one change means for the watches of a page reaches it in one message, and React
draws it in one commit. An archived thread leaves the one "thread.list" as it enters the other, a
new name is in every "thread.list" at once, and "pr.get" and "pr.list" show one
state of a pull request. So let each component watch what it draws. Do not
merge two watches, compare their revisions, or wait for a second one.

The limit is a quarter of a second: a watch that needs longer, as one that has to ask GitHub,
comes after the others. So where you join two lists, keep one row for each `id`: for that moment an
item can be in both, or in neither. A backend and `--watch` have a stream for each watch, and no
such promise.

## After an action

When an action of the page has succeeded, the page's watches already show what it changed by the
time the code after the `await` runs, and React has drawn it. This goes for the methods `invoke`,
`request` and `act` of a plugin's page, and for `cf.invoke` and `cf.run` in an HTML file. So watch what an action
changes, and do not read it again, keep a copy of the new value, or wait for the watch. What the page
got with `read` stays as it was.

```js
save.onclick = async () => {
  const result = await cfView.invoke("thread.rename", { name: field.value })
  if (!result.ok) return showError(result.error)
  field.hidden = true // the heading, drawn from a watch of "thread.list", has the new name
}
```

- The result waits for this, for one second at most, and only for the watches that the action changed.
  An action waits only for the reads it can change, which its type's doc names ("The result waits for
  the page's watches of thread.list"); one that changes no watch replies at once. A
  `request` to the backend and an `act` wait for any watch of the page that changed since they began.
  Most actions take a few milliseconds longer. What takes longer than that, and what GitHub has to be
  asked for again, comes to its watch later.
- It is the state when the action replied. What goes on after that comes later too: the answer to a
  message, the setup of a new thread, the checks of a merge, a push or a run that gave you its id, the
  end of a command that you stopped. Watch that.
- A failed action replies at once. If it did change something, the watches show it soon after.
- Only the watches of the page that asked. Other pages, a backend (`pluginsdk.Watch`) and `--watch`
  hear of it as soon as it is read, which can be after `Invoke` has returned.
- In React, a function made in one render keeps the `data` of that render, also after an `await`. Use
  the new value in the next render, or keep it in a ref.

## Why a read failed

A failed `read`, `watch` update, `useResource` value, `invoke` or `fetch` has a `code` beside `error`. Show
`error` to people and decide on `code`. Its text may change. The codes do not, but a later
app may have more: treat one you do not know as `failed`.

| `code` | Meaning | What to do |
| --- | --- | --- |
| `invalid` | The arguments cannot be right, or `select` has a path that the result does not. | Fix the call. It fails again as it is. |
| `not-found` | Nothing is there, or the account may not see it. | Show that. |
| `changed` | A pinned value, such as a head commit, is no longer current. | Read it again and start over. |
| `unavailable` | It cannot be read now: offline, signed out, rate limited, too slow, too many calls in a second, or something under way that ends, such as a thread that is starting. | Show `error`, and a watch's `data` with it. A watch tries again by itself, within about a minute. Make a single read again later. |
| `not-applicable` | The read does not apply to what it names as it is now, such as a thread without a checkout. | Show `error`. The same read fails again until that changes; a watch reads again when it does. |
| `too-large` | The result is over the host's limit, or GitHub does not write a patch this large ("diff.get"). | Ask for less: only what you `select` counts. For the patch, link to the pull request on GitHub. |
| `too-many` | The page has 1000 watches already, and this one did not start. (A backend may have 128, a thread in a terminal 64.) | Watch only what is in view. It starts when the component mounts again, or with another `watch`. |
| `timeout` | No answer in time. What an action started may still happen. | Show `error`. A watch tries again by itself. Never repeat an action by yourself. |
| `running` | The action takes longer than the call, and goes on to its end by itself: a push, a merge, a clone being published, a run that was waited for. `error` names the read that shows how it ends. | Show it as under way, and watch that read. Do not call it again. |
| `cancelled` | The page ended the call (its `signal`). | Nothing. |
| `declined` | The user was asked and said no. | Not an error: put the button back. Do not ask again by yourself. |
| `gesture` | An action without a click or key press in the page just before: 2 seconds in a plugin's page, or 2 after the last action, read or fetch it started ([the rule](pages.md#reading-and-changing-application-data)), and 5 in a page with `/cf/v1/bridge.js`. | Start it from the click, or after reads that the click started. |
| `untrusted` | The user does not trust the page, or not any more. | Nothing to do: the app shows how to trust it. |
| `failed` | Anything else. | Show `error`, and a watch's `data` with it. |

With `unavailable` and `failed` a watch has the last good value as `data`, if it ever had one: there
was no answer, so nothing says that it is wrong. With every other code it has none, and a later
`unavailable` does not bring it back: only a successful read does. So a pull request that the user
may not see any more is gone from the page, also while the app is offline. With `too-large` only
the watches whose own selection is too large lose it. A failed `read` never has `data`.

Every failure has a `code`.

## Behind another tab

A read waits there until the tab is in view, with no time limit, and then runs. That is no
error. An action fails. A watch stops after some seconds and gives its value again once the tab
is back. A value given again can have the same `revision`, so in React depend on the result
object (`data`), not on its `revision`.

## In the backend (Go)

For what the backend itself needs. What a page shows, it watches itself.

`pluginsdk.Read` and `pluginsdk.Watch` take a declaration of `pluginsdk/pageapi` (`PRGet` is
"pr.get"), which has the types of its arguments and its result. The last arguments are the
paths to select; the other fields of the result are then zero.

```go
import (
	"github.com/alexwaumann/code-foundry/pluginsdk"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

Init: func(_ context.Context, h *pluginsdk.Host) error {
	updates, err := pluginsdk.Watch(context.Background(), h, pageapi.PRList,
		pageapi.PRListArgs{Repo: "owner/name", Branch: "main"}, "items.number", "items.checks.state")
	if err != nil {
		return err // refused: it would be again
	}
	go func() {
		for u := range updates {
			if u.Err != nil { // the watch goes on
				h.Log().Warn("cannot read the pull requests", "code", pageapi.CodeOf(u.Err), "err", u.Err)
			}
			render(u.Value.Items, u.Err) // the last ones if u.Kept, none with any other error
		}
	}()
	return nil
}
```

- An update is the whole value. A slow receiver misses values in between, never the newest.
- With an `Err`, `Kept` says that `Value` is the last good one and still to be shown. Without it
  `Value` is empty: drop what you had.
- A watch ends, and its channel closes, with its context. Cancel it when the surface it is for
  closes. A plugin has at most 128 at a time, each until its channel closes; one more is refused
  with `too-many`.
- The process ends with the daemon or a rebuild. What must always run starts in `Init`, which runs
  again in the next process. `Init` may wait for the first update.
- `pageapi.CodeOf(err)` is the code of the table above.
- Name the thread (`pageapi.OnThread{ID: …}`): a backend has none of its own. What only an open
  page can use is refused, or left out: "terminal.list" by `key`, and the `url` of "file.stat".

Prefer `Watch` to a timer that reads: it is the one way to follow the app. It shares the app's work with every page
and plugin that wants the same, also where they select other fields. In tests, `testing.md`.

## In a terminal

Every read is a command of the same name, its arguments its flags:

```sh
code-foundry command list --kind read     # every read; W: it can be watched
code-foundry command list pr.get          # one, with its arguments and the fields to select
code-foundry pr get owner/name 42 --json --select pullRequest.title
code-foundry worktree list --project … --watch --select items.branch
```

`--json` prints what the read gives. `--watch` prints a line of JSON now and one for each change,
until interrupted, and goes on when the daemon restarts. A thread that the flags leave out is the
one you run in. A failure prints its code on stderr and exits 1, or 2 for `invalid` and 124 for
`timeout`. With `--json` it is also `{"error":…,"code":…}` on stdout, as for every command, and a
value of `--watch --json` is `{"data":…}`, with the last good value as `data` beside an `error`, as
a page's watch has it.
