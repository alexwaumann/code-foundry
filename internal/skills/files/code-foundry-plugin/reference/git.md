# Read a project's Git state from a page

{{cf.provenance}}

| Read | Gives |
| --- | --- |
| `worktree.list` | Checkouts with their branch, counts, sync state and the app's fetches, pulls and pushes in them: of one project, one checkout, a thread's, or every project's. Also to watch. |
| `diff.get` | The files that differ between two sides of a checkout, and an `etag` that moves when a comparison in it may have another result. Also to watch. Of a pull request, its files in the same way, and its patch. |
| `diff.file` | One side of one file. Also to watch. |
| `git.log` | The commits between two sides, or one commit with its whole message. |
| `git.branch.list` | A project's default branch and its branches. Also to watch. |

None of them writes to the repository or fetches. What does is under [Change it](#change-it).

## Worktrees

"worktree.list" with a `project` gives the checkouts of that project: the main one and its
linked worktrees, each with its branch, changed files and sync state. Pass the `id` of any
project from "project.list" as `project`. Without it, it gives those of every project. Read it
once or watch it. Every plugin page and every trusted HTML file has it.

```js
const stop = cfView.watch("worktree.list", { project }, result => {
  showError(result.ok ? "" : result.error)
  if (!result.data) return clearRows() // the project is gone, or nothing was read yet
  const { items } = result.data // the last ones if it cannot be read now
  if (items[0]?.state === "not-git") return showPlainFolder()
  for (const w of items) {
    const s = w.status // missing while loading, or if it was never read
    const label = w.branch ?? s?.operation?.branch ?? w.head?.slice(0, 7)
    const files = s && s.staged + s.modified + s.untracked + s.conflicted
    renderRow(w.path, { label, files, push: s?.upstream?.ahead, pull: s?.upstream?.behind })
  }
})
```

**For one checkout give `worktree` too**, its path: a badge, a page about one branch. The list
then has that row only, and the other checkouts of the project do not wake it. One that is
removed is the error `not-found`, and the watch goes on if it comes back. **For a thread's give
`thread`**: the checkouts it works in, each with what the thread has of it in `thread`, and its
`workspace`.

Each row's `operations` has the fetches, pulls and pushes that the app runs there, then the last
that ended, each with `summary`, which says why one failed. Select `items.operations.output` for
what its commands printed; only a watch that selects it is woken as they print. A push, pull or
fetch is in every part of the row, and in "diff.get" and "git.branch.list", by the time its
operation has ended. Only if reading it takes longer than 5 seconds
does it come later.

Use `path` as the row's key. Two checkouts never share one. The optional parts are left
out when there is nothing to say:

| Part | Missing means |
| --- | --- |
| `branch` | HEAD is detached. `head` is the commit. |
| `head` | The branch has no commit yet. |
| `status` | `state` is `loading`, `unavailable`, `not-git` or `missing`, so nothing is known about the files. |
| `status.upstream` | The branch was never pushed. With `gone: true` it has an upstream that no longer exists, and its counts mean nothing. |
| `status.base` | The remote's default branch is not known, as in a project without a remote. |
| `status.operation` | No rebase, merge, cherry-pick, revert, am or bisect is in progress. A `cached` status never has it. |

`setup` lists the project actions that ran because the worktree was made. It is empty when none
did, or when the app has forgotten them, as it does at a restart.

`cleanup.removable` is true if removing the worktree would lose no work, and `cleanup.reason`
says why or why not, such as "3 commits not in origin/main". Of a removable worktree,
`cleanup.heldBy` names what of the app keeps it now: a `thread`, else a `terminal`, by the id
"thread.list" and "terminal.list" give. "worktree.cleanup" removes the removable worktrees that
nothing holds.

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
when something differs. The counts of commits to pull and `status.base` are as of
the last fetch. Code Foundry repeats it every 2 to 15 minutes, and does it soon after a pull
request was merged in the app too, unless fetching is turned off.

Reading and watching start no Git command, so a page can watch every project it shows.
The result has no threads and no pull requests. For the pull requests
of a branch ask "pr.list" with the project's `repo` and the `branch`. The threads of a checkout are
those of "thread.list" that have its path among their `checkouts`:

```js
const here = threads.filter(t => t.checkouts?.some(c => c.path === w.path))
```

A thread can work in several projects and has a checkout in each. Its `worktreePath` is only
the folder it runs in: one of these, or its workspace's folder, which is no checkout at all.

## Change it

The app's own actions do it, by the names and arguments of its command line, in camelCase:

| Action | Does | Resolves with |
| --- | --- | --- |
| `worktree.new` | A worktree for `branch`, made from `base` if the branch is new. | The worktree, with its `path`. |
| `worktree.delete` | Deletes a worktree's folder, and its branch with `deleteBranch`. | Nothing. |
| `worktree.cleanup` | Removes the worktrees whose work is merged and that nobody uses. | What it removed, and why. |
| `git.fetch`, `git.pull`, `git.push` | As in the app. | The operation, as "worktree.list" has it, with its `output`. |
| `pr.create` | Pushes the checkout's branch and opens a pull request for it, linked to the thread of your tab if it has one. | The operation, with the pull request's `url`, and `threadLink`. |
| `git.branch.delete`, `git.init` | Deletes a branch with no worktree, with an `undo` that makes it again where it went from (`undo.run`); makes a folder a repository. | The branch, with the `commit` and `originCommit` it was at; the project. |
| `project.add`, `project.new`, `project.edit`, `project.rename`, `project.publish` | Adds a folder or clones a repository; starts an empty project; changes, renames, or puts it on GitHub. | The project. |
| `project.locate` | Tells a project where its folder went after it was moved outside the app: its threads and open tabs follow, its worktrees are repaired. No undo; locate it again to correct a wrong folder. | The project, and in `left` the worktrees it did not repair, each with why. |
| `project.remove`, `project.delete` | Stops tracking a project, with an `undo` that brings it back with its actions and its places in workspaces; deletes one that New Project made, whose folder comes back by its `undo` too and goes to the Trash once the undo has run out. | Nothing. |
| `workspace.new`, `workspace.edit`, `workspace.rename`, `workspace.remove` | Makes, changes, renames or forgets a workspace; a forgotten one comes back with its folder by its `undo`, and the folder goes to the Trash once the undo has run out. | The workspace. |
| `undo.run` | Takes back a change that an action made after the user's click, by the `undoId` of an item of "undo.list": each thing it touched that still stands as the change left it. It is used once, and lasts 10 minutes. The app offers it in a toast too. | What it put back, in `done`, and left as it is, in `refused`, each with a `code`. |
| `action.add`, `action.edit`, `action.remove` | A project's saved commands. | The action. |
| `action.run`, `action.stop` | Runs one for a thread or a worktree; stops a run. | The run, with its output once it ended in the background. |
| `project.open`, `workspace.open` | Takes the user to a project's or a workspace's page on Projects, or with no project to the list. | Whether its tab was open. |
| `workspace.instructions.edit` | Opens a new thread's composer in the workspace's folder, with a draft that says where its instructions and skills are, for the user to finish and send. A draft the user already has stays as it is. | Whether the composer was already open. |

```js
const wt = await cfView.invoke("worktree.new", { project, branch: "fix-login" })
if (wt.ok) openRow(wt.data.path)
else showError(wt.error)
```

A fetch, pull or push resolves when it has ended. Watch "worktree.list" of the checkout with
`items.operations.output` selected to show what it prints meanwhile. A failed one is an error
whose message has the end of what it printed. Nothing cancels one, in the app either.

Whatever the action changes is in your watches by the time it resolves. What would delete the
user's work, or speaks for them, asks first in the app's dialog: `project.remove`,
`project.delete`, `workspace.remove`, and `workspace.edit` that takes a project out, though
after the user's click `project.remove`, `workspace.remove` and `workspace.edit` ask nothing:
the app offers Undo in a toast instead. `project.remove` still asks while one of the project's
actions runs or a terminal of it is open, which the undo cannot bring back. So do `action.add`
and `action.edit` from an HTML page, which save a command that runs later.

`{ ask: true }` beside the arguments opens the app's own dialog for the action, with what you
give filled in, and the user fills in the rest: `project.add` (the Add Project dialog, on the tab
`from` names), `workspace.new` (the New Workspace dialog), `project.publish` (the publish dialog),
`action.add` and `action.edit` (the action editor), `thread.snooze` (a date and a time),
`thread.move` (where the thread works), `space.remove` and `pr.request-review` (the Request a Review
dialog, where the user picks several; the login may be left out). Only from a click or key in your page, and
not with `yes`. The call waits for the user, up to 10 minutes, and resolves with what the action
resolves with: for `project.add` the project, or a `workspace` they made from a folder of
repositories. Closed, it is `declined`; if the app could not show it, `unavailable`, with why; if what it
asks about went while it showed (removed elsewhere, or done by an earlier try), it closes and the call is
`cancelled`, with why: say nothing. With nothing to ask, such as `worktree.cleanup` when no worktree
would go, nothing opens and the call resolves as a run that did nothing: ok, with an empty `removed`.
If the user started the work and it outlasts the call,
such as a clone, it is `running`, and your watch gets the result once it is done; if they have not
answered by then, `timeout`, and the dialog stays for them. One dialog at a time (`too-many`), and
none over one the user has open already (`too-many` too).
Without `ask`, nothing opens, and what the action needs is yours to give.

```js
addButton.onclick = async () => {
  const r = await cfView.invoke("project.add", {}, { ask: true })
  if (r.ok) openProject(r.data.id ?? r.data.workspace.id)
  else if (r.code !== "declined" && r.code !== "cancelled") showError(r.error)
}
```

## Uncommitted files

"diff.get" with `base: "HEAD"` has the files of a checkout that differ from HEAD, as the app's
panel marks them, with the lines added and deleted.

```js
cfView.watch("diff.get", { project, worktree, base: "HEAD" }, result => {
  if (result.ok) renderFiles(result.data.items) // [{ path, status: "modified", added, deleted }, …]
}, { select: ["items", "more"] })
```

Select `items` if you do not compare: `etag` moves at each save. `more` says that there were
more files than the first page has. Without `base` it is everything that the branch changed.

## Draw a diff

In React, `useComparison` lists the files that differ in a checkout, as they are now, and
`Diff` draws them as the app does, in the current theme. Both are from `@cf/view`.

```jsx
const { data, error, loading, reload } = useComparison({ project, worktree })
if (!data) return error ? <Failed why={error} retry={reload} /> : "Comparing…"
return <>
  {error && <Failed why={error} retry={reload} />}
  {data.refusedFiles > 0 && <p>{data.refusedFiles} private files are not shown.</p>}
  {data.items.length > 0 ? <Diff name="Changes" files={data.items} /> : !error && "No changes"}
</>
```

- The hook takes `base`, `head` and `paths` too, with the sides as objects, as "git.log" takes
  them ([sides](#the-reads) below). Null compares nothing.
- It watches the checkout and compares again after a change, less often in a slow
  repository. The last files stay until the next are there. Do not add a watch or a timer.
- **An `error` is never "no changes".** It can come with `data`, which is then the last that
  was read. `code` is one of those below.
- A file has what "diff.get" says of it. `Diff` has its two sides read when it comes into
  view, and shows on its row why one could not be, with Retry.
- `more` is true while a list of over 2000 files is still coming. `totals` has all of them.

For a pull request, give the head and base commits that `commit` of "pr.get" has:

```jsx
const { data, error } = usePullRequestDiff(headSha ? { repo, number, headSha, baseSha } : null)
```

`data` has `files` for `Diff`, `headSha`, `baseSha`, `truncated` and the `totals` of "diff.get". Another head or base reads
it again. Without `baseSha` you do not see that the base moved. The previous patch is hidden on a base
change. While a new head loads on the same base, compare `data.headSha` with that
head before you act on a line. An `error` can have a
[`code`](reads.md#why-a-read-failed): "too-large" when GitHub writes no patch of it, which a retry
does not help.

Without the hook, "diff.get" with `repo` and `number` lists a pull request's files as it lists a
checkout's, with `totals`, and each page also has a part of the patch: `next` goes on through
both. A file's `headEtag` is the head commit, the `side` to give "diff.file". Leave out `head` to
have the head that the pull request has now, and watch it to follow the pull request as it moves:
`head.commit` says which commit a value is of.

`Diff` fills its parent and scrolls inside it, so give the parent a height. It needs `ui.css`.

| Prop | What it does |
| --- | --- |
| `name` | Says what is compared. The reader's place and folds are kept under it. Required. |
| `files` or `patch` | The files in their order, or the text of a patch. |
| `split`, `wrap` | Two columns. Long lines broken. |
| `whole` | The lines that did not change too, all of them. For a patch they are read with `expand`. |
| `header={false}` | No row above the file, for one file whose name you show yourself. |
| `actions(file)` | Something at the end of a file's row, such as a button. |
| `folded`, `onFold` | Folds by path that you decide. The reader folds the others, and long ones start folded. |
| `marked`, `reveal` | Lines to tint, `{ path, side, start, end }`, or only `{ path }`. `Diff` goes there each time `reveal` changes, also to lines that are folded or left out. |
| `onSelect(lines)` | The reader can select lines by number or text. Gets `path`, `side`, `start`, `end`, `endSide` if it is the other one, and `text` with its `+` and `-`, or null. |
| `onTop(at)` | The `path`, `side` and `line` at the top once the reader rests there. |
| `inserts` | Things of yours under lines: `{ path, side, line, key?, content }`. |

`side` is "base" for how a file was and "head" for how it is. Lines count from 1.

Contents of your own need no hook. A file takes both sides, `{ path, base, head }`, with null
for one that does not exist, or its part of a patch, `{ path, patch }`. Without either it
is loading, and `load` is called when it comes into view: give the file with its contents then, or
with an `error`. With `expand`, which resolves to the head side's whole text, the reader can open
the lines that a patch leaves out.

When a file changes, give `Diff` the new `files` and do not remount it: the line at the top, the
folds and the selection stay, and only the new lines get their colors a moment later. What sits
under a line can leave the page when it is scrolled away, so keep what is typed there in your own
state. The place is in the draft key `cf.diff`, which `useDraft` leaves alone, as
`cfView.rememberDraft` does unless you name it or clear all with null. `plugins/examples/changes` in the Code Foundry
repository is a whole page of this.

The app's find (⌘F) finds in the paths and in the lines of every file that has its contents, also
in those that are folded or left out. It does not find in a file that is not loaded yet, in the lines that a
patch leaves out, or in your `inserts`.

## The reads

This is what `useComparison` does, for a page without React. Watch the `etag` of "diff.get", and
at each value ask "diff.get" for the list and "diff.file" for the two sides of the files on
screen. `worktree` is the checkout's `path` from "worktree.list". A watch that selects `etag`
alone compares nothing: it only says when to.

```js
const checkout = { project, worktree }
const base = "merge-base", head = "working"
let run = 0

const stop = cfView.watch("diff.get", checkout, result => {
  if (result.ok) void refresh()
  else showError(result.error, result.code)
}, { select: ["etag"] })

async function refresh() {
  const mine = ++run
  let list, after
  const files = []
  do {
    list = await cfView.read("diff.get", { ...checkout, base, head, ...(after && { after }) })
    if (mine !== run) return // a newer one is on its way
    if (!list.ok) return list.code === "changed" ? refresh() : showError(list.error, list.code)
    files.push(...list.data.items)
    after = list.data.next
  } while (after)
  renderList(files, list.data.totals)
}

async function open(file) {
  const [before, now] = await Promise.all([
    cfView.read("diff.file", { ...checkout, side: base, path: file.oldPath ?? file.path, etag: file.baseEtag }),
    cfView.read("diff.file", { ...checkout, side: head, path: file.path, etag: file.headEtag }),
  ])
  const failed = [before, now].find(side => !side.ok)
  if (failed) return failed.code === "changed" ? refresh() : showError(failed.error, failed.code)
  renderDiff(file, before.data, now.data)
}
```

A side is a word or a name of a commit:

| Side | Its files |
| --- | --- |
| `merge-base` | Where the checkout's branch left its base branch. The default for `base`. |
| `working` | The files on disk, with the untracked ones. The default for `head`. |
| `staged` | What is staged. |
| `v1.2`, `origin/main`, a SHA, `HEAD`, `HEAD~2` | The commit that a branch, a tag, a remote's branch or a SHA names. A branch named like one of the words is `name~0`. |
| `empty` | None. Compare the first commit of a repository with it. |

"git.log" takes the same sides as objects: `{ kind: "merge-base" }`, `{ kind: "working-tree" }`,
`{ kind: "index" }`, `{ kind: "ref", ref }` and `{ kind: "empty" }`.

So unstaged changes are `staged` to `working`, staged ones `HEAD` to `staged`, and
one commit is `<sha>^` to `<sha>`. The result's `base.commit` and `head.commit` say which
commits these were.

**Two versions never mix.** Each file has a `baseEtag` and a `headEtag`. Pass them as `etag`
to "diff.file": if that side of the file is another one by now, the read fails with the code
`changed` instead of giving other contents. The etag of a side stays the same until that
side of that file changes, so an edit elsewhere leaves what you show valid. Use it as a
cache key. A file that was being written during the comparison has an etag that "diff.file"
refuses. Compare again, as for any `changed`.

A file whose mode changed has `baseMode` and `headMode`: `100644` to `100755` became executable.
Its text can be the same on both sides, with 0 lines `added` and `deleted`. `Diff` says it on
the file's row.

A list ends a page at 2000 files and has `more: true` and `next` if there are more. `totals` counts all pages. Files
that cannot be listed because their name is not UTF-8 are counted in `skippedNames`.

**Private files stay private.** What "file.read" refuses (see [files](files.md)) these reads
refuse too, on every side, with the same error. It matters when the home folder is itself a
project. "diff.get" leaves such files out of `items` and `totals` and counts them in
`refusedFiles`, so say "3 private files are not shown" and not that nothing changed.

"diff.file" returns `text`, or `contents` in base64 for a binary file and for text that is
not UTF-8, with its `mime`: the same fields as "file.read". It gives at most 1 MiB, with
`truncated: true` if the file is longer. A side without the
file has `exists: false` and is no error.

| Code | Meaning |
| --- | --- |
| `not-found` | No such project or checkout, or the ref or SHA names no commit here. |
| `invalid` | A ref that looks like an option, a range or `HEAD:file`, a path outside the checkout or inside `.git`, or one that pages may not read. |
| `changed` | The etag or the page is of an earlier comparison. |
| `unavailable` | Git took more than 15 seconds, or the checkout cannot be read now. |
| `failed` | Git failed, or a partial clone lacks the contents. A read never downloads them. |

A comparison in a large repository is slow. Identical requests at the same time share one
run of Git, which is stopped when nobody waits for it any more, so drop an answer you no
longer need instead of asking in a loop. The `etag` can move without a change in your
comparison, for example when another branch moves.

## Open the app's diff

"diff.open" opens a checkout's diff in a tab of the app, in the viewer that the user has chosen.
Call it from a click or key press.

```js
row.onclick = () => cfView.invoke("diff.open", { project, worktree, path: ["src/queue.ts"] })
staged.onclick = () => cfView.invoke("diff.open", { project, worktree, base: "HEAD", head: "staged" })
```

The checkout has one such tab, which is the user's. If it is open it comes forward, and a side or
a file that you leave out stays as it is there. While the app's own viewer shows one commit, a side
or a file that you name brings back the comparison from before that commit. The whole comparison
stays listed. `path` is one file that "diff.file" takes, and one that does not differ is no error.
`commit` in place of the sides shows one commit against its parent. `line`, with `endLine` and
`side` (`head` or `base`), marks a line of `path` and scrolls to it. A line that the diff does not
show, unchanged and folded away or outside a pull request's patch, is not marked, and the file opens
at its start.
For a pull request give `repo` and `number` in place of the checkout, and no sides.

```js
note.onclick = () => cfView.invoke("diff.open", { project, worktree, commit: "HEAD~2", path: ["src/queue.ts"], line: 41 })
```

## List the commits

"git.log" takes the `base` and `head` of "diff.get", as objects, and gives the commits that
`head` has and `base` does not, newest first. Without both that is everything the branch
committed.

```js
const log = await cfView.read("git.log", { project, worktree, base, head })
if (!log.ok) return showError(log.error, log.code)
for (const c of log.data.items) renderCommit(c.shortSha, c.subject, c.author?.name, c.authoredAt)
if (log.data.more) showMoreButton(log.data.next) // 500 at a time: pass next as after
```

| Side | In "git.log" |
| --- | --- |
| `working-tree`, `index` | HEAD. What is not committed is no commit, so it is not listed, and `index` to `working-tree` has none. `base.commit` and `head.commit` are HEAD's, if there is a commit yet. |
| `empty` as `base` | Nothing is left out: the whole history of `head`. |
| `merge-base`, `ref` | That commit. |

To show what one commit changed, compare `{ kind: "ref", ref: c.parents[0] }` with
`{ kind: "ref", ref: c.sha }`. The first commit of a repository has no parents: use
`{ kind: "empty" }`. With `shallow: true` the parents were not downloaded, so there is
nothing to compare with.

A commit has the same `sha`, `subject`, `author` (`name`, `email`, `login`), `authoredAt` and
`committedAt` here, in "pr.get" and in "project.list"'s `activity`, so one component shows any of them.
What the source does not have is left out: git knows no `login`, and GitHub's commits come
without `email` and `authoredAt`.

"git.log" with `commit` gives that one commit with the `body` of its message. It takes a full SHA and
no other name, and what it gives never changes. Ask for it when a commit is opened, not for
each row.

A page of commits is refused with `changed` once one of the sides is at another commit.
List again when the `etag` of "diff.get" moves and `base.commit` or `head.commit` is another one.

## Pick a branch

"git.branch.list" has the names for a picker of a side: the project's local branches and those of
its remotes, as the app's own picker lists them, 2000 at a time. `query` keeps those whose names
have it in them, and `branch` asks whether one is there.

```js
const refs = await cfView.read("git.branch.list", { project })
if (!refs.ok) return showError(refs.error, refs.code)
const choices = refs.data.items.map(r => r.name) // "main", "feat/x", "origin/main"
const side = { kind: "ref", ref: refs.data.defaultRef }
```

Tags and commits are not in it. Let the person type one: any name is a valid `ref`, and one
that names nothing is the error `not-found`. `committedAt` is when a branch last got a commit:
sort by it to show the most recent first. Read the list each time the picker opens, or watch it
while it is open, with `select: ["items.name"]` if you need no dates. A watch lists the branches
again only after one moved.
