# Actions and reads

For decision 1 of [PLUGIN-VIEWS.md](PLUGIN-VIEWS.md). This is everything Code Foundry can be asked to do or tell in
1.0.0: **206 public names** (50 reads, 156 actions), and 69 internal ones. The last draft had 394 public names.
Eight reviews are combined in it, two for each part of the list, and every name of that draft is accounted for. The app
does not have these names yet: this is what the workers build.

**How to read it.** ᴿ is a read: it changes nothing. ⚿ waits for the user's yes when a thread or a page asks for it. A **bold** argument is required. The last column has today's names
when they differ, or **new** when nothing does it today.

## Rules

1. **One name for one action, everywhere**: keys, palette, menus, the CLI, pages, plugins and agents.
2. **A direction, a default or an off switch is an argument.** Keys and palette rows can carry arguments, so
   `pane.focus left` and `pane.focus right` keep their own keys. A plugin's manifest declares rows for its commands
   too, but no default keys: the user binds them.
3. **A list takes the thing.** `worktree.list` with a worktree gives that one, and an unknown one is an error. A `get`
   beside a `list` exists only where it has more to tell, such as `pr.get`.
4. **`rename` changes a name, `edit` changes the rest**, one or more fields at once.
5. **The thing comes first, then the verb.** `open` is a tab in the app (`url.open` and `app.open` aside). `open-in` is
   another app. `goto` lets the user pick. `remove` takes something out of the app, `delete` deletes the user's files.
6. **No name is the beginning of another one.** The CLI takes the longest name that matches, so `action run stop` could
   never run an action called "stop".
7. **Every read can be followed** with `--watch` where that makes sense, and `--select` prints only some of its
   fields. `fresh` asks the source again now.
8. **Everybody can call every public action.** Some wait for the user's yes when a thread or a page asks (⚿). What
   decides trust or guards secrets is the user's alone, and nobody can ask for it.
9. **Left out if in doubt.** A name can be added after 1.0.0, and not taken away.
10. **A long action says how long it takes.** A page's call has 15 s, and an action whose work is given longer
    declares that (`Takes` on its command's `Page`), so that the window and the page wait that long too
    (`internal/pageop`'s takes table holds every action to it). Work that goes on after its caller left answers
    `running` and names the read that shows how it ends; what would stay half done, such as a publish, finishes
    without its caller.

## Shared arguments

| Written | Means |
| --- | --- |
| *place* | `pane` with `index`; or `beside` a tab, a pane or a thread with `edge`; or `outer`, an edge of the window; `size` for a new pane; and `focus` |
| *worker* | `model`, `effort`, `permission`, `name`, `labels`, `budget`, `brief`, `notify`, `focus` |
| *checkout* | `worktree`, or `new-worktree` with `branch`, `base`, `base-from-origin` |
| *pr* | `repo` (`owner/name`) and `number` |
| *list* | `after` and `limit`. The answer has `items`, `more` and `next` |
| *history* | `before`, `after` and `limit`. The answer has `items`, `before` and `after` |

- A thing is named by its own word: `thread`, `terminal`, `plugin`, `worktree`. Left out, it is the active one, or the
  thread that asks. "Several" is the same argument given again.
- `path` is relative to `base` (left out, the thread's checkout). `worktree` is a checkout's path.
- A side of a diff is `working`, `staged`, `merge-base`, `empty`, or anything Git understands.
- `ask`, on an action that the app has a dialog for (`dialog` in `command.list`), opens that dialog with what the call gives
  filled in, and answers with what the action answers, or `declined` when the user closed it ([PLUGIN-VIEWS.md](PLUGIN-VIEWS.md),
  section 7). What it asks for need not be given, also where it is required without `ask`. Built for `project.add`,
  `workspace.new`, `project.publish`, `action.add`, `action.edit`, `thread.snooze`, `thread.move`, `space.remove`,
  `worktree.delete`, `worktree.cleanup`, `thread.pr.link`, `pr.merge`, `pr.review`, `pr.comment` and `project.locate`.
- `pick`, on an action that the app has a picker for (`pick` in `command.list`: `thread.goto`, `file.goto` and `pr.goto`),
  answers with what the user picked there, or `declined`, and opens nothing: `{thread: {id, name}}`,
  `{pullRequest: {repo, number, title}}`, `{file: {path, worktree}}`. A file is picked in the checkouts of the page's thread.
- Every command also has `json`, and `yes` to answer the question it asks first. A read on the command line also has
  `select`, and `watch` where it can be followed: they go by what its `json` reads.

## Contents

- **Work** (52): [thread](#thread) 37, [composer](#composer) 2, [ember](#ember) 3, [search](#search) 5, [memory](#memory) 3, [usage](#usage) 2
- **Code** (54): [project](#project) 9, [workspace](#workspace) 5, [worktree](#worktree) 4, [git](#git) 7, [file](#file) 11, [diff](#diff) 3, [action](#action) 8, [terminal](#terminal) 7
- **GitHub** (18): [pr](#pr) 18
- **Artifacts and plugins** (31): [artifact](#artifact) 6, [page](#page) 3, [plugin](#plugin) 12, [skill](#skill) 7, [mcp](#mcp) 3
- **Window** (21): [space](#space) 5, [pane](#pane) 6, [tab](#tab) 5, [layout](#layout) 1, [dialog](#dialog) 1, [request](#request) 1, [help](#help) 1, [url](#url) 1
- **App** (28): [settings](#settings) 4, [theme](#theme) 6, [dictation](#dictation) 6, [notification](#notification) 5, [app](#app) 4, [daemon](#daemon) 2, [command](#command) 1
- [Internal](#internal), [Gone](#gone)

## Work

What the app is for.

### thread

| | Arguments | What it does | Replaces today's |
| --- | --- | --- | --- |
| `thread.list` ᴿ | thread (several), all, archived, removed, snoozed, pinned, status, state, report, project, workspace, labels, sidebar, needs, created-by, descendants-of, plugin, resident, limit | Threads with their report, what they wait for from the user (`pending`), and what they need the user for (`needs`). A removed one is a row with `removedAt`. The most recently active first, with no `after`: that order changes while one reads on. | `thread.get`, `thread.pending`, `thread.removed`, `thread.reports` |
| `thread.read` ᴿ | thread, item, agent, kinds, full, *history* | A conversation: text in the CLI, items elsewhere. With `item`, that one with nothing cut. | `thread.transcript`, `thread.item` |
| `thread.search` ᴿ | query, role, projects, children, subagents, plugin, limit, per-thread, and with `role=user` thread, no-project and full; all in the CLI | Names and what was said. With `role=user` and no query, the prompts the user sent. | `thread.prompts` |
| `thread.agents` ᴿ | thread | The subagents a thread has started, those of its subagents among them, the oldest first. |  |
| `thread.subscriptions` ᴿ | thread, all | What wakes a thread, or all of them: other threads, action runs, pull requests, events of plugins and timers. |  |
| `thread.wait` ᴿ | thread, until, for, after | Wait for Thread. |  |
| `thread.open` | thread, item, agent, preview, *place* | Open a thread's tab, at a message or at one of its subagents if asked. | `thread.focus`, `thread.agent.open` |
| `thread.goto` | query, text, search | Let the user pick a thread by name, or with `text` by what was said. | `search.open` |
| `thread.next` | among (list / waiting / done), back | Go to the next thread: in the sidebar, waiting for the user, or done and not seen. The daemon chooses, by the sidebar the window in front shows, and says where it went. Without a window it is refused. | `thread.previous`, `thread.needs.next`, `thread.finished.next` |
| `thread.new` ⚿ | prompt, attachments, key, project, projects, workspace, like, no-project, created-by, notify-repeat, notify-group, *worker*, *checkout* | Start a thread. With `like`, where another one works. | `thread.new-like` |
| `thread.fork` | thread, name, at, focus | Start a new thread that continues this thread's conversation, all of it or, with at, up to and including one finished turn. |  |
| `thread.send` | **text**, thread, attachments, request, wait, for, notify, reply | Send a message to a thread, also while it works: Claude picks it up mid-turn. |  |
| `thread.respond` | thread, decision, request, answer, message, interrupt | Answer a thread's pending permission request (decision) or question (answer). |  |
| `thread.interrupt` | thread | Stop a thread's turn, or its setup. | `thread.setup.cancel` |
| `thread.restart` | thread | Restart Claude in a thread, or a setup that failed. | `thread.setup.retry` |
| `thread.compact` | thread | Send /compact to a thread; a stopped one starts with it. |  |
| `thread.message.cancel` | **message**, thread | Take back a message that Claude has not picked up yet. |  |
| `thread.shell.stop` | **task**, thread | Stop one of a thread's background shells. |  |
| `thread.rename` | name or auto, thread | Name a thread. With `auto`, by what it is about. | `thread.regenerate-name` |
| `thread.edit` ⚿ | thread, model, effort, permission, budget, add-label, remove-label, workspace | Change one or more of a thread's settings. | `thread.set-model`, `thread.set-effort`, `thread.set-mode`, `thread.budget`, `thread.label`, `thread.workspace` |
| `thread.pin` | thread, pinned | Pin a thread to the top of the thread list, or unpin it. |  |
| `thread.move` | thread, project, workspace, *checkout* | Change where a thread works. | `thread.move.open`, `thread.run-in` |
| `thread.project.add` | **project**, thread | Add a project to a thread (in worktree mode a worktree on its branch). |  |
| `thread.project.remove` | **project**, thread | Remove a project (not the cwd's) from a thread; its checkout stays. |  |
| `thread.space.move` | **space**, thread (several) | Move a thread to another space with its linked tabs in its space. |  |
| `thread.pr.link` | thread, *pr*, linked | Link a pull request to a thread: the one named, or with `ask` one that the user picks in the palette's Go to Thread. A page names only a thread that the user picked in it, or asks. `linked=false` takes it off, and it stays off; a page cannot. | `pr.thread.link` |
| `thread.artifact.link` | thread, **artifact**, linked | Link an artifact to a thread by hand, the same way. It links itself when the thread attaches, edits or opens it, or the user tags it. | **new** |
| `thread.visual.add` | **html**, title, thread | Add a visual to a reply. | `view.visual` |
| `thread.archive` | thread (several), archived, descendants-of, include-root | Archive a thread: Claude is closed, its terminals removed, and it is unpinned and listed apart. |  |
| `thread.snooze` | thread (several), snoozed, at, save, *pr*, plugin, until, arg | Put a thread away until a time or an event. With no time, the default in Settings. `snoozed=false` brings it back. | `thread.snooze.default`, `thread.unsnooze` |
| `thread.unread` | thread (several) | Mark an idle thread unread: it shows Done again, as after a turn you have not seen, until you open or focus it, or a message or a new turn clears it. |  |
| `thread.remove` ⚿ | thread (several) | Forget a thread, stopping Claude first if it runs. |  |
| `thread.ask` | **question**, **assuming**, thread | Ask the thread that created this one something and keep working: it gets a wake at once and answers with thread send. |  |
| `thread.pass-up` | thread, request | Pass a worker's question or permission up to the user. |  |
| `thread.report` | **status**, thread, summary, data | Record how a thread's task went: done, blocked, failed or progress, a summary and optional JSON data. |  |
| `thread.subscribe` | thread, one of target / run / *pr* / plugin / at / every, arg, until, repeat, note | Wake a thread when something happens: another thread settles, a run or checks finish, a time comes. |  |
| `thread.unsubscribe` | thread, subscription, or target / run / *pr* / plugin / timers / all, shells | Stop a wake, or all of them. With `shells`, the background shells too. | `thread.stop-waiting` |

### composer

| | Arguments | What it does | Replaces today's |
| --- | --- | --- | --- |
| `composer.open` | project, workspace, like, no-project, worktree, text, attachments, space, *place* | Open a new thread's composer, filled in if asked, for the user to send. Without project, workspace, like or no-project the composer starts from what it did. With worktree, on that checkout, as its New thread here. The Themes page's Ask the model opens one in no project, filled in to ask for a theme. | `composer.new`, `theme.ask` |
| `composer.stage` | text, quote (text, file, lines), attachments, thread | Put something in a thread's composer for the user to send, also when the thread is not on screen: the daemon holds it until a window shows the thread. |  |

### ember

| | Arguments | What it does | Replaces today's |
| --- | --- | --- | --- |
| `ember.status` ᴿ | – | Whether Ember is on, how full its chat is, how many tasks it has in each state and what keeping its memory has cost. |  |
| `ember.open` | task, *place* | Show Ember, or one of its tasks. |  |
| `ember.task.list` ᴿ | task (several), state, all, from, to, *list* | Ember's tasks and who works on them. | `ember.board`, `ember.task.get` |

### search

| | Arguments | What it does | Replaces today's |
| --- | --- | --- | --- |
| `search.list` ᴿ | search, *list* | The user's agent searches, or one. | `search.get`, `search.recent` |
| `search.start` | **question**, wait | Have an agent search the threads. | `search.agent` |
| `search.stop` | **search** | Stop a running agent search; it keeps the hits it reported. |  |
| `search.promote` | **search** | Go on with a search as a thread. |  |
| `search.remove` | search or all | Remove a search from the history; an agent search is stopped first and its run's transcript deleted. | `search.forget`, `search.clear` |

### memory

| | Arguments | What it does | Replaces today's |
| --- | --- | --- | --- |
| `memory.list` ᴿ | – | The user's standing preferences, which every thread is given when it starts. | `memory.get` |
| `memory.add` | **text** | Remember a standing preference ("always open PRs as drafts") for every thread in every project, in the user's words. |  |
| `memory.remove` | entry or all | Forget one preference, or with `all` every one, which asks first. `id` names an entry by its id. | `memory.clear` |

### usage

| | Arguments | What it does | Replaces today's |
| --- | --- | --- | --- |
| `usage.get` ᴿ | thread, agent, all, from, to | Tokens and cost, by day and model, of one thread or all. | `thread.usage` |
| `usage.open` | focus | Open the Usage page, a sheet over the window: it takes no place. | `view.usage` |

## Code

Projects, their checkouts, and what is in them.

### project

| | Arguments | What it does | Replaces today's |
| --- | --- | --- | --- |
| `project.list` ᴿ | project | Projects, with their default branch, remotes, and what GitHub has of their repository (`activity`). A repository that is no project's is not in it. | `project.get`, `repo.activity` |
| `project.open` | project, worktree (with its project), pane, focus | Open the Projects page, at a project or one of its worktrees. | `ui.focus.project`, `view.projects` |
| `project.new` | **name** | Start an empty project. | `project.create` |
| `project.add` | path or repo, from | Add a folder, or clone a repository first. With `ask`, the user adds one in the Add Project dialog, on the tab that `from` names; with `repo` too, its GitHub tab shows that repository and the clone is the user's click. | `project.clone` |
| `project.edit` | project, include-ignored | Change a project's own settings: the ignored files that its searches include. `review-in` comes with the setting that it would change, which no project has yet. | `project.files.include` |
| `project.locate` | project, **path** | Tell a project where its folder went after it was moved or renamed outside the app: it keeps its id, its threads and open tabs follow, and its worktrees are repaired (`left` names those that were not). No undo: locating it again corrects a wrong folder. With `ask`, the user gives the folder in the app's folder step. |  |
| `project.publish` | project, owner, name, visibility | Put a project on GitHub. With `ask`, the user picks the owner and the visibility in the app's publish dialog. | `project.github.publish` |
| `project.rename` | **name**, project | Rename a project. |  |
| `project.remove` ⚿ | project | Stop tracking a project. Clean worktrees that the app made and nobody uses go too, once its undo can no longer bring the project back. The undo brings back the project under its id, its actions and its places in workspaces. | `project.unregister` |
| `project.delete` ⚿ | project | Stop tracking a project made by New Project and move its folder in ~/.code-foundry/projects to the Trash. The undo brings back the project, its folder, its actions and its places in workspaces: the app keeps the folder until the undo runs out. Where it cannot keep it, the folder goes to the Trash at once with no undo; where the Trash refuses it too, nothing is deleted. |  |

`project.add` with `ask` opens the Add Project dialog, as the app's own Add project does, and the call waits for the user
there: the window in front shows it, and the call answers with what the user added, the project as `project.list` has it
or a `workspace` as `workspace.list` has it (a folder of repositories), or `declined` when they closed it. A clone may
take longer than the call lives: the call then ends as `running`, the dialog goes on, and `project.list` shows the
project once it is added. A window that closes or reloads ends the call as `unavailable`. With `repo`, the dialog opens
on its GitHub tab with that repository looked up, for a page that needs it as a project (it clones nothing itself);
`path` with `ask` is refused. Without `ask` and without a folder or a repository, the call is refused.

### workspace

| | Arguments | What it does | Replaces today's |
| --- | --- | --- | --- |
| `workspace.list` ᴿ | workspace | The user's workspaces: projects that threads work in together. | `workspace.get` |
| `workspace.open` | **workspace**, pane, focus | Open a workspace's page on Projects. | `project.open` with a workspace |
| `workspace.new` | name, projects, root, primary | Make a workspace. With only `root`, every repository in that folder becomes a project, and the workspace is named after it. With `ask`, the New Workspace dialog. | `project.add-workspace` |
| `workspace.edit` ⚿ | **workspace**, name, add-project, remove-project, primary, root | Change a workspace in one step: every part is checked, then all are saved or none. | `workspace.add-project`, `workspace.remove-project`, `workspace.set-primary`, `workspace.set-root` |
| `workspace.rename` | **name**, workspace | Rename a workspace (names are unique, whatever their case). |  |
| `workspace.remove` ⚿ | **workspace** | Forget a workspace. Its undo brings it back with its folder, which goes to the Trash once the undo has run out. |  |

### worktree

| | Arguments | What it does | Replaces today's |
| --- | --- | --- | --- |
| `worktree.list` ᴿ | project, worktree, thread | Checkouts with their Git status, base, and the fetch, pull or push that runs or ran last, with what it printed; whether cleanup may remove each, and what of the app holds it. | `git.worktrees`, `git.worktree`, `thread.checkouts`, `git.operations`, `git.operation.get`, `git.operation.output` |
| `worktree.new` | project, **branch**, base, base-from-origin | Create a worktree for a branch, creating the branch from base when it does not exist. | `project.worktree.new` |
| `worktree.delete` | worktree, delete-branch, force | Delete a worktree's folder, and its branch if asked. | `project.worktree.remove` |
| `worktree.cleanup` | project, worktree | Remove the worktrees whose work is merged and that nobody uses, or only the ones given of them. Branches stay. | `project.worktree.cleanup` |

### git

| | Arguments | What it does | Replaces today's |
| --- | --- | --- | --- |
| `git.branch.list` ᴿ | **project**, query, branch, *list* | The branches, local and remote. With `branch`, whether that one is there. | `git.refs` |
| `git.log` ᴿ | **worktree**, base, head, commit, *list* | Commits. With `commit`, that one with its whole message. | `git.commit` |
| `git.branch.delete` | **branch**, project, force, remote | Delete a branch that was left without a worktree. It answers with the commits it was at, and an undo that makes it again there. | `project.branch.delete` |
| `git.init` | project | Make a folder a Git repository, with a first empty commit. | `project.git.init` |
| `git.fetch` | project or worktree | Fetch from the remote, and read the status again. A project is fetched in its main checkout, and only read again if it has no remote. | `project.refresh` |
| `git.pull` | worktree, rebase | Pull the upstream branch, fast-forward only unless --rebase. |  |
| `git.push` | worktree, force-with-lease | Push the current branch; a branch without upstream is pushed to origin and tracks it. |  |

### file

| | Arguments | What it does | Replaces today's |
| --- | --- | --- | --- |
| `file.read` ᴿ | **path**, base, offset, length, tail, etag, after | The contents of a file, or a part of it. | `thread.attachment` |
| `file.stat` ᴿ | **path**, base | What is at a path, whether it has unsaved text, and, for a page that holds its view open, an address to load it by. | `file.url` |
| `file.match` ᴿ | **checkouts**, query, files-only, limit | The files and folders of some checkouts whose names match a query, best first, as the app's file finder ranks them. |  |
| `file.search` ᴿ | **checkouts**, **query**, match-case, whole-word, regex, limit | The lines of some checkouts' files that contain a text, file by file. | `file.match.text` |
| `file.ignored` ᴿ | **project**, text, limit | What Git ignores in a project's main checkout, by name and count only, and what a pattern would include: the suggestions for what searches include. |  |
| `file.apps` ᴿ | refresh | The editors on this Mac and Finder, with their icons. | `editor.list`, `editor.icon` |
| `file.open` | **path** or images, base, line, end-line, edit, look, note, title, thread, *place* | Open a file in a tab, in the viewer the user chose. Several images open as one set. `look` shows an HTML file `rendered`, the app's page, or as `source`, in that viewer, and changes an open tab of it where it is. | `view.open.file`, `view.open.gallery` |
| `file.open-in` | path, base, workspace or settings, line, app | Open a file or folder in an editor or in Finder: a checkout's, with `workspace` a workspace's folder, with `settings` the settings file. A line is for an editor: Finder refuses it. | `workspace.open.editor`, `worktree.open.editor`, `editor.open`, `workspace.reveal`, `worktree.reveal`, `file.reveal`, `settings.reveal` |
| `file.goto` | query, text | Let the user pick a file by name, or with `text` by what is in it. | `file.find`, `file.find.text` |
| `file.unsaved` ᴿ | **path**, base | What the user typed in a File tab and did not save, with its etag. A plugin's view reads it of its own tab's file. | **new** |
| `file.edit` | **path**, base, **text**, etag | Hand the daemon unsaved text. It keeps it in memory only. | **new** |
| `file.discard` | **path**, base, etag | Drop the unsaved text of a file. | **new** |
| `file.write` | **path**, base, text or contents, etag, create, save-as | Write a file. Without text, save what is held. Refused if the file changed since. With `save-as`, the user picks the place in the Mac's save dialog, and closing it is `declined`. Asks nothing, wherever it is. | `file.export` |

Built so far: `file.write` with `text` or `contents`. A file that is there is replaced only with its etag, and
without one the error has the etag it has now. A page or a view writes up to 1 MiB too, as the CLI and threads do:
`file.write` and `file.edit` carry that much in one call however JSON escapes it (`pageapi.CarriedArgs`), and the
command holds the text to its 1 MiB. Any other call carries at most 392 KiB of JSON.

The daemon holds the unsaved text: one per file, by where its links lead, in memory only, at most 1 MiB of it and
64 MiB in all. It is the user's, so `file.edit`, `file.unsaved`, `file.discard` and `file.write` without text are
the window's, and a trusted plugin's view's of a File tab, for the file of that tab alone: the daemon knows which from
the tab, never from what the view says, and compares where the links of both lead. A thread, the CLI, an HTML page,
Ember, a view of another file and a view with no File tab are refused them with the reason, and so are `plugin check`
and `plugin act`, which run a view's operations for whoever runs them. Everybody learns from
`file.stat` that there is unsaved text, and nothing else of it, and `file.read` gives what is on disk. Each `file.edit`
answers with an etag for the next: a hand-in over an older one is refused, so that two tabs of the same file lose
nothing, and the one refused reads the other's with `file.unsaved`. A view's hand-in is held as the window's is, so a
view that is unloaded or crashes, or whose plugin is turned off or no longer trusted, loses nothing: the tab's dot,
the questions before a close, a restart or a stop count it, and the view that opens the file next shows it. A write by a thread
goes ahead, and the tab then says the file changed. A save marks the file's requests to edit (`file.open --edit`) as
saved, and on the user's Save and tell the daemon tells the thread that asked; the window and the view do that. A
view's text survives a restart of the daemon in its page only: the new daemon holds nothing until the view hands it in
again, which needs the user's input, so the skill's example hands in before each save.

`save-as` lets the user pick the place in the Mac's save dialog: for a page or a view that has something to save and
lets the user choose where. The window in front shows it, as a sheet, opened in the folder of `path` with its name
filled in: a page's call follows a click in it, so that is the page's window, and from the CLI it is where the user is.
The dialog asks before it replaces a file, so `save-as` takes no etag and no create, and writes over what is there.
The call waits for the user, up to 10 minutes. Closing the dialog ends the call as `declined`, and nothing is written. Refused with no
window open, in a browser (`make drive`, the mock), which has no such dialog, and to a thread, which names its own
paths. The daemon names the window in a ShowView that carries the folder and the name, and nothing of what is written,
and the window answers with `file.picked`, which counts only from that window, for that dialog, while the call waits.

### diff

| | Arguments | What it does | Replaces today's |
| --- | --- | --- | --- |
| `diff.get` ᴿ | worktree or *pr*, base, head, paths, after | The files that differ between two sides, with their counts, totals and an etag. A side is `working`, `staged`, `merge-base`, `empty` or a ref (a ref with one of those names takes `~0`). A pull request's files are listed in the same way, beside its patch in parts; without `head` it is the head the pull request has now. Followed, it reads again when the checkout changes or the pull request moves. | `git.compare`, `git.changes`, `pr.diff` |
| `diff.file` ᴿ | worktree or *pr*, **side**, **path**, etag | One side of one file. Followed, a side of a checkout reads again when it changes. | `git.file`, `pr.file` |
| `diff.open` | worktree or *pr*, base, head, commit, path, line, end-line, side, scope, hide, title, note, thread, *place* | Open the changes of a checkout or a pull request in a tab: of two sides, or of one commit against its parent, at a file, and at a line of either side of it, marked. A line that the diff does not show, in an unchanged part that it folds away or outside a pull request's patch, is shown with the lines around it. | `view.open.diff`, `diff.show`, `pr.diff.show` |

### action

| | Arguments | What it does | Replaces today's |
| --- | --- | --- | --- |
| `action.list` ᴿ | project, action, thread, trigger | The actions of one project or of all, each with the last time it ran: by anybody, or in one thread, or of one kind. | `action.get` |
| `action.runs` ᴿ | project, thread, worktree, run | The runs of one project's actions or of all, newest first, those that ended too. | `action.run.list`, `action.run.get` |
| `action.output` ᴿ | **run**, before, limit | What a run printed. Followed, it ends with the run and has its exit code. | `action.run.output`, `action.wait` |
| `action.add` ⚿ | name, command, project, icon, mode, on-worktree-create | Add an action to a project: a command line run as `$SHELL -lc <command>` in a worktree, with CODE_FOUNDRY_PROJECT_ROOT and CODE_FOUNDRY_WORKTREE set. With `ask`, the action editor. |  |
| `action.edit` ⚿ | **action**, project, name, command, icon, mode, on-worktree-create, position | Change an action's name, command, icon, where it runs, whether it runs for new worktrees, or its position. With `ask`, the action editor on it. |  |
| `action.remove` | **action**, project | Remove an action from its project. |  |
| `action.run` | **action**, thread, worktree, mode (terminal / background), wait, *place* | Run an action. |  |
| `action.stop` | **run** | Stop a running action run: a background run gets SIGTERM, then SIGKILL after a few seconds; a terminal run's terminal is killed. | `action.run.stop` |

### terminal

| | Arguments | What it does | Replaces today's |
| --- | --- | --- | --- |
| `terminal.list` ᴿ | terminal, key, thread, plugin | The app's terminals, oldest first: shells, actions, plugins' and skills' own, also those that have exited and are still shown. | `terminal.get`, `companion.status` |
| `terminal.text` ᴿ ⚿ | **terminal**, rows, before, unwrap, to-file | What a terminal shows, as plain text: its screen, or more rows, at most 4,000 characters. With `to-file`, the newest rows up to 1 MiB go to a new file instead, written as `file.write` would write it for the caller. |  |
| `terminal.new` ⚿ | key, thread or no-thread, workspace or cwd, argv, run, replace, *place* | Start a shell in a tab. With `workspace`, in that workspace's folder; with `replace`, in place of another one. | `companion.open`, `companion.focus`, `terminal.new-free`, `terminal.reset` |
| `terminal.open` | **terminal**, *place* | Open a terminal's tab, or focus it when it is open: by the placement rules (--pane: in that pane). |  |
| `terminal.quick` ⚿ | thread, open, run, height, focus | Open or close a thread's quick terminal, the shell drawn under its conversation in its pane. |  |
| `terminal.send` ⚿ | **terminal**, run, text, keys | Run a command line in a shell: it waits for the prompt, and is refused while something runs. Or type text, or press keys such as `enter` or `ctrl-c`, in any terminal that runs. | `terminal.rerun` |
| `terminal.remove` | **terminal** | Remove a terminal, ending its process first if it runs: that asks the user, unless a shell or an action's run. | `terminal.close`, `terminal.kill` |

## GitHub

Pull requests.

### pr

| | Arguments | What it does | Replaces today's |
| --- | --- | --- | --- |
| `pr.list` ᴿ | query, repo, branch, state, relation (authored / review-requested / reviewed / merged / project), fresh, limit | The pull requests the app knows, what each needs, and what of it the user should do. | `pr.dashboard`, `pr.branch`, `pr.viewer` |
| `pr.get` ᴿ | *pr* or thread, fresh | All about one: checks, conversation, whether it can merge or why not, and where a task about it goes for who asks (`work`). | `pr.detail`, `pr.checks`, `pr.refresh`, and `pr.get` (now `pullRequest` alone) |
| `pr.reviewers` ᴿ | *pr*, query | Who can be asked to review a pull request, narrowed by a search. |  |
| `pr.image` ᴿ | *pr*, **url** | A GitHub-hosted raster image from the current pull request. |  |
| `pr.open` | *pr* or worktree, browser, thread, pane, focus | Open a pull request in a tab, or on GitHub with `browser`. | `view.open.pr`, `pr.show`, and `pr.open` (now `browser`) |
| `pr.dashboard.open` | pane, focus | Open the pull requests dashboard. | `view.pullrequests` |
| `pr.goto` | query | Jump to a pull request by number or title: every pull request the app knows, in every repository, open ones first. |  |
| `pr.task` | *pr*, **kind** (ask / explain / review / findings / checks / changes / conversations / conflicts / behind), text, thread, new, worktree, clone, model, effort, focus | Give an agent something to do about a pull request: where `pr.get`'s `work` says, unless `thread` or `new` chooses. A page hands it over on the user's click, with no dialog: into `thread` (a whole id), a new thread with `new`, or neither, with the question the user typed in it as `text` for kind `ask`, and gives nothing of how a thread runs; a thread it starts is not focused, so the page says where the task went. It clones nothing: a review of a repository that no project is a clone of starts with no project, and a task that needs a checkout is refused until the user adds the repository (`project.add` with `ask`). A review a thread has of this head already is not sent again: that thread is the answer (`opened`). | `pr.task` (its kind `review-request` is now `review`, and `review` is `changes`), `pr.thread.task`, `pr.ask`, `pr.thread.ask`, `pr.explain`, `pr.thread.explain`, `pr.fix.findings`, `pr.thread.fix` |
| `pr.create` | worktree, title, body, draft, base | Push the branch and open a pull request for it. |  |
| `pr.merge` | *pr*, **method**, **head**, delete-branch | Merge a pull request if its head is still that commit. It refuses what `pr.get` says blocks the merge; what GitHub has not said yet, GitHub decides. With `ask`, the merge dialog. |  |
| `pr.auto-merge` | *pr*, method, head, on | Merge once the checks and reviews allow it, or call that off. |  |
| `pr.close` | *pr*, closed | Close it, or open it again. | `pr.reopen` |
| `pr.draft` | *pr*, draft | Make it a draft, or ready for review. | `pr.ready` |
| `pr.review` | *pr*, **verdict**, **head**, body | Submit a review on a pull request: approve, request changes, or comment (a body is required for the last two). With `ask`, the review dialog. |  |
| `pr.request-review` | *pr*, **login**, kind, requested | Ask somebody for a review, or take that back. | `pr.review.request` |
| `pr.comment` | *pr*, **body** | Post a comment on a pull request's conversation (not a review). With `ask`, the comment dialog, which `body` fills and may leave out. |  |
| `pr.checkbox` | *pr*, **index**, **checked**, text | Tick or untick one task-list item of a pull request's description, as on GitHub. |  |
| `pr.revert` | *pr* | Open a pull request that reverses a merged one (GitHub's Revert button). |  |

Built so far, as of the rename. `pr.list` and `pr.get` say what a pull request needs: `status`, what it waits for, and
`needs`, what of it the user should do. `pr.get` says whether the user can merge it (`merging.blocker` and `reason`, or
`unknown` while GitHub has not said), and `pr.merge` holds every caller to that rule. `pr.get`'s `work` says where a
task about it goes for who asks, and `pr.task` without `thread` or `new` hands it there. `pr.list` takes
`limit` and says `more`, without `after` and `next`: its lists are the app's copy, whole. *place* is `pane` and `focus`, as
for the other tabs, and of *worker* `pr.task` takes `model`, `effort` and `focus`. A part of `pr.get` asks GitHub for no
more than the read it replaced: `pullRequest` alone nothing for a listed pull request, with `commit.sha`, `commit.checks`,
`fetchedAt` and `error` the checks, and anything else the whole detail. `fresh` on `pr.list` polls at most once in 10
seconds.

## Artifacts and plugins

What agents make, and what people add to the app.

### artifact

| | Arguments | What it does | Replaces today's |
| --- | --- | --- | --- |
| `artifact.attach` | **path** (several for images), artifact, title, description, icon, again, thread | Add a card for a page, a document or images to a thread, and link it. With `artifact`, these files take the place of the ones it had. | `view.inline` |
| `artifact.list` ᴿ | artifact, thread, project, saved, *list* | What agents have made. With `artifact`, that one with its versions. | **new** |
| `artifact.open` | **artifact**, version, *place* | Open an artifact, or an earlier version of it. | **new** |
| `artifact.save` | **artifact** or path, saved | Put an artifact in the library, or take it out. It then keeps its last 10 versions. | **new** |
| `artifact.edit` | **artifact**, title, description, icon, version | Change what an artifact says of itself, or which version is current. | **new** |
| `artifact.delete` ⚿ | **artifact** | Delete an artifact, its versions and its files in the app's folder. A file elsewhere, such as in a checkout, stays. | **new** |

### page

| | Arguments | What it does | Replaces today's |
| --- | --- | --- | --- |
| `page.open` | **path**, title, thread, browser, *place* | Open an HTML page in a tab. | `view.open.page` |
| `page.check` ᴿ | **path**, thread, width, settle, shot | Draw a page off screen and say what went wrong, with a picture if asked. |  |
| `page.export` | **path**, **to** | Write a page as one file that looks the same anywhere. | **new** |

### plugin

| | Arguments | What it does | Replaces today's |
| --- | --- | --- | --- |
| `plugin.list` ᴿ | plugin | Plugins with their views, versions, wakes and environment. | `plugin.get`, `plugin.wakes`, `plugin.environment` |
| `plugin.search` ᴿ | query, fresh | Find plugins in the shop. With `fresh`, it reads the registries again first. | `plugin.browse` |
| `plugin.logs` ᴿ | **plugin**, *history* | The newest lines of a plugin's log. |  |
| `plugin.check` ᴿ | **plugin**, **view**, what it shows, model, read, select, args, version, watch, width, height, settle, shot, design | Draw a plugin's view off screen and say what went wrong. With `model` or `read`, what its page sees. | `plugin.surface` |
| `plugin.act` | **plugin**, **view**, what it shows, action, request or invoke, args, version, settle, quiet | Do what a click in a plugin's page would, for tests. |  |
| `plugin.open` | **plugin**, **view**, what it shows, thread, *place* | Open a plugin's page in a tab. A plugin's own dialog is part of its page (PLUGIN-VIEWS.md, section 7), so there is no `dialog`. | `surface.open` |
| `plugin.new` | **name**, dir, from, owner | Start a plugin, from a template (minimal, checklist, pulse) or as a copy of a bundled plugin. | `plugin.copy` |
| `plugin.install` ⚿ | **ref**, enable, watch, build, force, fresh | Install a plugin, or link a folder. With `watch`, build it again on each change. A folder that is only linked is not watched, and `watch` or `build` go with `enable`. | `plugin.dev` |
| `plugin.enable` ⚿ | **plugin**, enabled | Turn a plugin on or off. | `plugin.disable` |
| `plugin.restart` | **plugin** | Re-read a plugin's manifest and start it afresh, also after it failed. |  |
| `plugin.update` ⚿ | plugin | Install the newer versions the registries list, of one plugin or of every installed plugin; --check only lists them. |  |
| `plugin.uninstall` ⚿ | **plugin**, purge | Disable a plugin, stop it, remove its threads (as thread remove does) and its package (for a dev plugin only the link, never your folder). |  |
| `plugin.menu.run` | **command**, thread, repo, number | Run a command that `command.list` with `menu` offers for a thread or a pull request, as the menu does: with the item in its argument and as its context. Refused when the menu does not offer it there now. |  |

### skill

| | Arguments | What it does | Replaces today's |
| --- | --- | --- | --- |
| `skill.list` ᴿ | skill, worktree, user, app | The skills that are installed, or those in the `.claude` folders of checkouts and of the user, and with app those that the app and the enabled plugins give every thread. | `skill.installed`, `checkout.skills` |
| `skill.search` ᴿ | query, tier, kind, fresh, *list* | A search of what the marketplaces offer, best match first, with the marketplaces themselves. | `skill.registries`, `skill.refresh` |
| `skill.install` ⚿ | **skill** | Install a skill. |  |
| `skill.enable` ⚿ | **skill**, plugin, enabled | Turn a skill on or off, also one of a plugin. | `skill.disable`, `plugin.skills.enable`, `plugin.skills.disable` |
| `skill.setup` ⚿ | **skill** | Run a skill's setup in a terminal. |  |
| `skill.update` ⚿ | skill | Update skills. |  |
| `skill.uninstall` | **skill** | Uninstall a skill from a marketplace. |  |

### mcp

| | Arguments | What it does | Replaces today's |
| --- | --- | --- | --- |
| `mcp.list` ᴿ | thread | The MCP servers of a thread and their tools. From the CLI, `fresh` asks Claude again and checks every server. | `thread.mcp` |
| `mcp.open` | thread, *place* | Open the MCP servers of a thread. | `view.open.mcp` |
| `mcp.reconnect` | **server**, thread | Connect again to one server. Checking all of them is a fresh `mcp.list`. | `thread.mcp-reconnect` |

## Window

Where things are and what is focused.

### space

| | Arguments | What it does | Replaces today's |
| --- | --- | --- | --- |
| `space.new` | name, focus | Make a new, empty space after the others. |  |
| `space.focus` | space or index | Show another space: by its id or name, or by its place in the top bar (--index, from 1). | `space.switch` |
| `space.rename` | **name**, space | Rename a space (default: the current one). |  |
| `space.move` | **space**, **index** | Move a space to another place in the top bar (--index, from 1). |  |
| `space.remove` | space, to, archive | Remove a space. Its threads move to another one, or are archived. |  |

### pane

| | Arguments | What it does | Replaces today's |
| --- | --- | --- | --- |
| `pane.focus` | pane or direction | Give a pane the focus (its active tab takes the keyboard). | `pane.focus.left`, `pane.focus.right`, `pane.focus.up`, `pane.focus.down` |
| `pane.move` | pane, direction or space or into or *place* | Move a pane. With `direction`, trade places with that neighbour. `into` is the pane that gets its tabs. | `pane.move.left`, `pane.move.right`, `pane.move.up`, `pane.move.down` |
| `pane.resize` | **pane** or split, **size** | Give a pane its share of the split it is in, the panes beside it sharing the rest as they did; or a split the shares of its children. |  |
| `pane.collapse` | pane, on | Collapse a pane to a rail, giving its room to the panes beside it, or open it again (default: the focused pane, toggled). |  |
| `pane.fullscreen` | pane, on | Show one pane over the whole pane area of the window, the top bar and the sidebar staying, or every pane again. |  |
| `pane.close` | pane | Close a pane and its tabs (default: the focused pane). |  |

### tab

| | Arguments | What it does | Replaces today's |
| --- | --- | --- | --- |
| `tab.focus` | tab or step (next / previous), pane | Make a tab active in its pane and give it the focus (switching to its space). | `tab.next`, `tab.previous` |
| `tab.move` | tab, space, *place* | Move a tab. `pane.split --pane` split off that pane's active tab: here it is the tab's id. The key and the palette row of `pane.split` are `tab.move --edge right`, on the focused tab. | `pane.split` |
| `tab.rename` | name or auto, tab | Rename a tab (default: the focused tab). | `tab.auto-name` |
| `tab.close` | tab (several) or thread, others | Close tabs, a thread's with its linked ones, or all the others. | `tab.close-others`, `thread.close` |
| `tab.reopen` | space | Open the tab that was closed last again. The tabs of one `tab.close --others` come back in one step, several closed by one `tab.close` one at a time. |  |

### layout

| | Arguments | What it does | Replaces today's |
| --- | --- | --- | --- |
| `layout.get` ᴿ | space, thread | Spaces, their panes with the tabs in them, and what is focused. There is no flat list of tabs, as `tab.list` had. | `space.list`, `tab.list` |

### dialog

| | Arguments | What it does | Replaces today's |
| --- | --- | --- | --- |
| `dialog.show` | **title**, subtitle, text, notice, **buttons** (one to three), cancelLabel, position, dismissOnEscape, dismissOnOutsideClick | Ask the user a question in the app's own dialog: resolved with the button that they pressed, or cancelled with how they closed it. It waits for a window, and behind other dialogs, as long as the user takes; a page's question over its own dialog opens at once. For a plugin's backend and pages, and a trusted page after the user's click. A form is a dialog that the plugin draws itself. | **new** |
| `picker.show` | **title**, placeholder, **items** (one to 500) | Have the user pick one of the plugin's rows in the app's palette, as Go to Thread lists threads: resolved with the row's id, or cancelled with how the user closed the palette. A pick answers the user: a page shows it after a click, a backend while one of its commands runs for the user. With no window open, or the palette or a dialog open already, it is refused at once. For a plugin's backend and its own pages. | **new** |

### request

| | Arguments | What it does | Replaces today's |
| --- | --- | --- | --- |
| `request.list` ᴿ | thread | What waits for the user's yes, from threads, pages and plugins. | **new** |

### help

| | Arguments | What it does | Replaces today's |
| --- | --- | --- | --- |
| `help.open` | page | Open the shortcuts and help, which lie over the window and so take no place. | `view.help` |

### url

| | Arguments | What it does | Replaces today's |
| --- | --- | --- | --- |
| `url.open` | **url** | Open a web address in the browser. | `view.open.url` |

## App

The app itself.

### settings

| | Arguments | What it does | Replaces today's |
| --- | --- | --- | --- |
| `settings.get` ᴿ | keys | Settings with their value, type, default and allowed values, and problems in the file. | `settings.file`, `settings.schema` |
| `settings.set` ⚿ | **key** and **value** (several) | Set one or more settings, as one change and at most one question. | `theme.set-scheme`, `ember.enable`, `ember.disable` |
| `settings.reset` | **key** | Return one setting to its default. | `theme.reset` |
| `settings.open` | page, setting, focus | Open Settings, a sheet over the window: it takes no place. | `view.settings` |

### theme

| | Arguments | What it does | Replaces today's |
| --- | --- | --- | --- |
| `theme.list` ᴿ | theme | Themes, with their colors and contrast problems. | `theme.get`, `theme.check` |
| `theme.open` | theme, slot, copy | The Themes page, or the editor on one theme. A curated theme, or any with `copy`, is copied first, and the editor opens on the copy. | `theme.pick`, `theme.edit`, `theme.duplicate` |
| `theme.set` | **theme** | Use a theme for the dark or the light slot. | `theme.set-dark`, `theme.set-light` |
| `theme.save` | **file** or data, apply, replace | Save a theme file as one of your themes. |  |
| `theme.restore` | **theme**, **version** | Put back an earlier version of one of your themes: each save keeps the version it replaces (the last 10). |  |
| `theme.delete` | theme or file | Delete one of your themes. |  |

### dictation

| | Arguments | What it does | Replaces today's |
| --- | --- | --- | --- |
| `dictation.status` ᴿ | – | Whether dictation can be used, and whether the user dictates now. |  |
| `dictation.model.download` | – | Download the Whisper model dictation uses (about 0.9 GB, once) in the background; an interrupted download resumes. | `dictation.download` |
| `dictation.model.remove` | – | Delete the model, or stop its download. | `dictation.remove`, `dictation.download.cancel` |
| `dictation.vocabulary.list` ᴿ | – | The words dictation knows, and what each is misheard as. | **new** |
| `dictation.vocabulary.add` | **term**, misheard, replaces | Add a name or term that dictation should spell your way, with the forms it is misheard as. | `dictation.vocabulary.edit` |
| `dictation.vocabulary.remove` | **term** | Take a term and the forms it is misheard as off the dictation vocabulary. |  |

### notification

| | Arguments | What it does | Replaces today's |
| --- | --- | --- | --- |
| `notification.list` ᴿ | notification, closed, after, all | The bell's notifications: those it shows, and those that are snoozed or wait for their time. | `notification.get` |
| `notification.post` | **title**, body, level, key, thread, time-sensitive, show-at, toast, action | Tell the user something: in the bell, or with `toast` only for a moment. A toast's `thread` gives it the app's Open button, which opens that thread when the user clicks it. A toast's `action` is the caller's own button instead (such as Undo): the call waits until the user presses it or the toast goes, at most a minute, and answers `action: pressed` or `closed`, to that caller alone; the button goes when the caller does. | `ui.notify`, `thread.look` |
| `notification.dismiss` | notification (several) or all | Dismiss a notification. | `notification.clear` |
| `notification.snooze` | **notification**, **until** | Hide a notification until a time, when it comes back to the bell as if it had just arrived. |  |
| `notification.withdraw` | **key** | Take back a notification notification post put up with a key, once what it says no longer holds. |  |

### app

| | Arguments | What it does | Replaces today's |
| --- | --- | --- | --- |
| `app.status` ᴿ | fresh | Whether the app runs, its version and update, whether the user is looking, and whether the Mac is online. With fresh, it asks GitHub for the newest version first. | `ui.presence`, `daemon.status`, `daemon.version`, `app.version`, `update.get` |
| `app.open` | – | Open the window, or bring it to the front. | **new** |
| `app.restart` ⚿ | window | Restart the app. With `window`, only the window: threads go on. | `app.relaunch`, `daemon.restart` |
| `app.update` | – | Look for a newer version and download it. `app.restart` installs it. | `app.update.check`, `update.download` |

### daemon

| | Arguments | What it does | Replaces today's |
| --- | --- | --- | --- |
| `daemon.start` | – | Start the daemon. Only the CLI and the window have it, since no daemon is there to ask. |  |
| `daemon.stop` ⚿ | – | Stop the daemon. It says what is cut off and asks the user first, also when a thread calls it. It stays off until somebody starts it. |  |

### command

| | Arguments | What it does | Replaces today's |
| --- | --- | --- | --- |
| `command.list` ᴿ | command, kind, all, menu, thread, repo, number | Every action and read by name, a line each; with `command`, one in full: its arguments, the fields of its result and who may call it. With `menu`, the plugins' commands that a thread's or a pull request's menu offers for it. A page and a plugin are given only what they may call. | `plugin.menu`, `data.list`, `daemon.capabilities` |

## What asks first

Settled. 25 actions wait for the user when a thread, or an HTML page, calls them. The user's own clicks and terminal
do not ask, beyond the usual question before something is deleted. An installed plugin does not ask either: installing it
was the question, and its backend can run programs anyway. What a thread can do anyway with `gh`, `git` or its own tools
asks nothing here: Claude's permission mode has judged it. What runs a command or reads a
terminal asks only in a sandboxed thread, except the consent to a plugin that the user has not agreed to (`plugin.install`
with `enable`, `plugin.enable`), which every thread asks. A thread's `--yes` answers the ordinary "are you sure" of the
rest, and only the window and the user's own terminal answer for the user. A call whose question cannot be worked out is
refused, a yes carries out only what the card named, and the card names all that it carries out. How it works is in [PLUGIN-VIEWS.md](PLUGIN-VIEWS.md#4-asking-the-user-settled).

A plugin's page is not asked what its plugin was asked when it was installed, and so it may not do what its backend may
not: it installs, turns on or off, updates, restarts and removes no plugin (`plugin.install`, `plugin.enable`,
`plugin.update`, `plugin.restart`, `plugin.uninstall`), and it types nothing into a shell (`terminal.send`, and `run` of
`terminal.new` and `terminal.quick`), since nobody was asked whether it may run programs there. Each is refused with
that reason. The window says that a page is a plugin's view, never the page. An HTML page calls them as its thread does,
asked as the thread is. `plugin.act` and `plugin.new` are no page's: the first clicks in views for an author at the
command line, the second runs `go` and links a new plugin.

A page that belongs to a thread is held to that thread: what it calls runs as the thread's call, and asks what the thread would be asked. The window says which thread that is, never the page, and one that is archived or gone is none. A page of no thread is held to a new thread: "its own" mode is then the one a new thread gets, auto while no setting chooses another, so `thread.new` without a mode asks nothing.

| Why | Actions |
| --- | --- |
| Runs or installs something outside the sandbox | `terminal.new` (with `run` or `argv`, or `replace` of a shell that runs another program), `terminal.quick` (with `run`), `terminal.send` (`text` and `keys` too, except into a terminal that runs the thread's own command, whose card said that the thread can type into it), `action.add`, `action.edit` (its command), `plugin.install`, `plugin.enable`, `plugin.update` (a plugin that is on), `skill.install`, `skill.enable`, `skill.setup`, `skill.update`, `thread.new` (with a looser permission mode than its own), `thread.edit` (to a looser permission mode than its own), `settings.set` (a program to run or a plugin registry) |
| Reads what the user typed or saw | `terminal.text` (a terminal that was not started for its own command) |
| Speaks for the user | `project.delete`, `project.remove`, `workspace.remove`, `workspace.edit` (taking a project out), `thread.remove` (unless it started it), `plugin.uninstall`, `app.restart`, `daemon.stop`, `undo.run` (where a call that puts the change back would ask, with that call's question) |

## Internal

69 names that pages, plugins and threads cannot use. An internal action can have a key and a palette row. What became of the others, and the daemon's own calls, is in [PLUGIN-INTERNAL.md](PLUGIN-INTERNAL.md).

**Yours alone.** They decide who is trusted, or hold secrets. Only the user can do them, in the window or in their own terminal. Nobody can ask for them, and the setting that turns asking off is the same.

`page.trust`, `page.get`, `plugin.secrets.list`, `plugin.secrets.delete`, `request.answer`, `ember.followup.answer`, `ember.reset.prepare`, `ember.reset.apply`.

`ember.followup.answer` approves or turns down a batch of follow-ups that Ember proposed, until the request queue asks it. `ember.reset.*` stays the window's alone: the reset is reviewed on the Settings page.

**Ember's own.** How Ember keeps its tasks, requests and memory, and what it knows of the user. Only Ember, the window and the user's own terminal can use them. Everybody else sends Ember a message. Its chat is as private: `thread.read`, `thread.search` and the reads of a transcript refuse it, or leave it out, to every other thread, page and plugin. Sending Ember a message and its workers' messages from Ember are not touched. A page and a plugin read only `ember.status` and `ember.task.list` of Ember's data.

`ember.recall`, `ember.request.list`, `ember.request.get`, `ember.request.messages`, `ember.request.add`, `ember.request.link`, `ember.memory.list`, `ember.memory.add`, `ember.memory.edit`, `ember.memory.remove`, `ember.followup.list`, `ember.followup.propose`, `ember.followup.act`, `ember.task.add`, `ember.task.start`, `ember.task.edit`, `ember.task.done`, `ember.task.versions`.

**Keys and palette rows.** They mean something only on screen. The window does most of them itself, and the daemon only knows the title and the key.

`thread.info`, `thread.diff`, `thread.agent.up`, `thread.jump`, `composer.history`, `terminal.cycle`, `palette.open`, `view.back`, `view.find`, `view.sidebar`, `view.zoom`, `view.built-in`, `dictation.toggle`, `dictation.allow`, `dictation.hold-key`, `dictation.paste-last`, `dictation.recent.open`.

**The window's reads and notes.** Each serves one field, menu or dialog of core. They are names and not RPCs, so that the window has one way in.

`thread.placement`, `thread.commands.builtin`, `thread.request`, `thread.snooze-options`, `thread.message.resend`, `thread.setup.discard`, `project.inspect`, `project.publish-owners`, `repo.search`, `repo.get`, `worktree.cleanable`, `worktree.detail`, `pr.branches`, `file.infer`, `file.viewable`, `file.directories`, `search.record`, `search.seen`, `ember.task.version`, `ember.task.version.file`, `backdrop.list`, `backdrop.read`, `backdrop.import`, `backdrop.remove`, `dictation.learn`, `theme.report`, `layout.window`, `notification.act`, `notification.seen`, `page.update.dismiss`, `file.picked`, `dialog.answered`.

**A process of the app.**

`search.report`.

**An undo's way back.** Only `undo.run` calls them, with what the change recorded, never with arguments of anybody's own.

`git.branch.restore`, which makes a deleted branch again at the commit it was at: open arguments could make any branch again at any commit. `workspace.restore`, which brings a removed workspace back as it was, its folder from where the app kept it: open arguments could move any folder the app keeps for an undo. `project.restore`, which registers a removed project again under its id and puts back its actions and its places in workspaces: open arguments could register any folder under any id, or give a project any command as an action.

`view.find` is `page.find` and `thread.find` today, each with `.next` and `.previous`, and `view.back` has `view.forward`: they are internal under those names until they become one name each.

`view.sidebar`, `view.zoom`, `view.built-in` and `thread.jump` are new here: ⌘B, ⌘+ and ⌘1 to ⌘9 are in no list today, so nobody can change those keys, and "Switch to Built-in" needs one. ⌃⌘1 to ⌃⌘9, a space by its place in the top bar, stay the window's own: they are no command, and so have no row.

## Gone

| Name in the last draft | Why |
| --- | --- |
| `repo.get`, `repo.search` | Only the dialog that adds a project needs them: internal. |
| `action.last` | Only an offer in the window, which works it out itself. |
| `terminal.stop` | Its one button stops an action's run: `action.stop`. |
| `terminal.detach` | No plugin uses it. Another key gives another shell. |
| `plugin.reload` | The app watches the folder. |
| `skill.delete` | Code Foundry did not install a local skill, so it cannot turn it off either: its folder is the user's to delete, or an agent's. |
| `dictation.start`, `dictation.stop` | A script that calls them never gets the words. |
| `data.read`, `data.watch` | Every read has its own name, with `--select`, and `--watch`. |

## What has to change for this list

| Change | Size | Needed for |
| --- | --- | --- |
| A fetch, pull or push can be cancelled (`git.cancel`), and a clone is an operation that `worktree.list` follows. The app cannot cancel one either | small | can come after 1.0.0 |
| One queue of requests to the user, for ⚿, answered in the app or in the user's own terminal. Done: a call that waits for the user's yes is in `request.list`, on a card in the app and in `request.answer` (#1444 to #1489). `dialog.show` is no request, since only the app's window draws it: its questions wait in a line of their own, which the daemon hands to the window in front one at a time (PLUGIN-VIEWS.md, section 7) | large | plugins |
| Drawing pages and plugin views without a window, for `page.check` and `plugin.check` | large | can come after 1.0.0 |
| Theme contrast is checked by the daemon. The check needs every slot's colour, which the window's theme model derives, so the daemon needs that model first; until then the window's report is what the daemon knows | large | no date |

## Still to try

- **`thread.ask`** could be `thread.send` with `assuming`. Agents are used to it, so it stays until a test with real workers
  says otherwise.
- **`thread.compact`** stays: it is refused in the middle of a turn, and nothing is put in front of it. A sent "/compact"
  has neither.
