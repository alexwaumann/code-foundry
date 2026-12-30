# The internal API

Four reviews combined (two of the internal names, two of the daemon's RPCs). Nobody outside the app depends on any of this,
so it can change at any time, also after 1.0.0. The names that stay are listed in
[PLUGIN-ACTIONS.md](PLUGIN-ACTIONS.md#internal).

| | Today | Target |
| --- | --- | --- |
| Internal names | 85 commands are marked internal | 69, the list in PLUGIN-ACTIONS |
| Internal arguments | 28, of 20 names | about 13 |
| RPCs | 47 | Fewer: the `Gh.*` reads that the window still makes itself (`GetViewer`, `GetDashboard`, `GetPullRequestDetail`, `ListReviewerCandidates`) go when it makes them by name. The diff view's went with its original; a file's contents keep theirs |

## The rule: one way in

The window, the CLI, pages and plugins all call names, over one RPC (`Command.Invoke`, and `Command.Watch` to follow a read). An
RPC of its own is only for what a name cannot carry: a stream of small changes, raw bytes, or something that belongs to this
one window or mounted page. An internal name is a normal name that others are refused.

## RPCs that stay

| For | RPCs |
| --- | --- |
| Names | `Command.List`, `Command.Invoke`, `Command.Watch`; a page's watches: `Data.Watch`, `Data.Change`, `Data.Settle` |
| Connection and window | `Health.Ping`, `Event.Watch`, `Event.SetClientState` (with the viewport and the sidebar's order), `Layout.Apply` |
| Threads | `Thread.WatchThread`, `Thread.StageAttachment`, `Ember.WatchBoard`; raw bytes: `Thread.ReadAttachment`, `Ember.GetVersionFile` (a saved screenshot can be larger than a read's answer holds) |
| Terminals | `Terminal.Attach`, `Terminal.Write`, `Terminal.Resize` |
| Files and projects | `Filesystem.SearchText`, `Project.Clone`; raw bytes and a page's grant: `Filesystem.ReadFile`, `Filesystem.PreviewFile`, `Filesystem.StreamFile` |
| Pages and views | `Page.Open`, `Page.Backend`, `Page.Store`, `Page.Fetch`, `Page.Credential`, `Page.Report`, `Plugin.PrefetchResource` (a read ahead for a page in a tab about to open, or for a page itself) |
| The CLI's plugin tools | `Plugin.FollowLogs` (a stream of single lines, where a followed `plugin.logs` sends the newest lines again on each change), `Plugin.ShotSurface` (a PNG of a view, from the app's host) |
| Dictation | `Watch`, `Session`, `Audio`, `Start`, `Stop`; `Report`, for what the host and the window know of the microphone, the hold key, the inputs and where a hold goes |
| Mac host | `Ui.PublishTheme`, `Ui.GetTheme`, `Ui.WatchIntents` (what only the host can do, such as a window to open); `Ui.WatchShots` and `Ui.PublishShot` until pages are drawn without a window |

What goes: about 132 that only the daemon itself calls, which become plain Go methods; 3 that nobody calls
(`Project.Watch`, `Terminal.Get`, `Search.ListRecent`); and about 95 that do what a name does.

## What became of the internal names

| Names | Become |
| --- | --- |
| `composer.draft.*`, `tab.keep`, `tab.closes-with-thread` | operations of `Layout.Apply`, which has them already |
| `file.save` | `file.write` without text |
| `view.forward`, `view.find.next`, `view.find.previous`, `dictation.hold.pause`, `dictation.hold.resume` | an argument of `view.back`, `view.find`, `dictation.hold-key` |
| `ember.task.update`, `.cancel`, `.revise` | `ember.task.edit`. `ember.task.done` stays, as it checks the branch |
| `ember.followup.decide` | `ember.followup.answer`, the user's alone, until a follow-up proposal is a question of the request queue that `request.answer` answers |
| `layout.threads-open-as.preview` | the question that `settings.set` asks |
| `search.find`, `search.open-hit` | `search.record`, and `search.seen` with a hit |
| `ember.remember` | `ember.memory.add` with a kind |
| `thread.snooze.events` | `thread.snooze-options` |
| `thread.commands`, `thread.reseed`, `ember.reseed`, `plugin.installs`, `notification.test` | nothing: the window has it already, or nobody calls it |
| `dictation.hold` | `dictation.hold-key --phase`: the GUI host runs it on each press of the hold key, and it has no other way to the window |

## Where the reviews disagreed

- **A name or an RPC for a dialog's own read** (`file.infer`, `project.inspect`): a name, by the rule above.
- **Cloning a project** keeps its RPC, for its progress and for cancelling.
- **Ember's board** keeps its stream, so that its parts always fit together.
- **`Layout.ImportLegacy`** is gone (#1430). Who updates from a version before 2026-11-12 loses the arrangement of old panel tabs,
  and no work.

## Order

1. **Done (#1429):** who may call what is decided by the credential. A thread's opens the RPCs its CLI needs, 10 since its
   searches go by name.
2. **Being built, by itself:** remove the RPCs that only the daemon calls, and the dead ones. It is mechanical, depends on no open
   decision, and after it a new action needs no RPC.
3. **With the list of names:** the window's reads move to names, one area at a time. It reads and follows them through one
   helper, `src/api/reads.ts`, typed from the records of `pagelib/operations.ts`. Moved: settings, backdrops, the updater,
   skills, memory, the actions' card and run dialog, the editor apps and their icons, and the version (130 to 111); searches,
   Ember's saved results, and the thread list, search, placement, MCP status, built-in slash commands and the Find dialog's
   previews (111 to 99); prompt history, on `thread.search --role user` with `thread`, `noProject` and `full`, and the Needs
   card's ask, on `thread.request`, the window's own read for the lines of a terminal that a thread asks to read (99 to 97); the composer's skills and files, folder completion, the include suggestions and the paths a text
   names, whose chips ask once for a batch (`file.infer` with `paths`, and the internal `file.viewable`), and the write that
   `file.write` had replaced (97 to 90); adding a project, its folder's scan, the repositories on GitHub, the accounts to publish to, a
   project's branches and the worktrees a clean-up would remove (`worktree.cleanable`) (90 to 83); dictation's word list and
   what corrections teach it (`dictation.learn`, and its undo, `dictation.unlearn`), with what the host and the window report in one `Dictation.Report` (84, with
   `Plugin.PrefetchResource` that stays, to 79); the pane area's size and the sidebar's order, now parts of
   `Event.SetClientState`, the window's theme reports (`theme.report`) and its whole layout after a gap in the layout's events
   (`layout.window`, which has what `layout.get` leaves out) (79 to 75); the Default branch cells, on `project.list`, the
   pull requests of the branches on screen, one batch a frame on the internal `pr.branches`, the thread card's worktree, on
   the internal `worktree.detail` that keeps the store's cached answer (`diff.get` computes it again on every read), and why
   a command is not there, which `command.list` by name now says (75 to 70); the Plugins page's lists, logs, registries,
   environments and secrets, on `plugin.list`, `plugin.logs`, `plugin.search` (which now says the installed version) and
   `plugin.secrets.list` (which now says the origin a secret may go to), and a click in a plugin's page, on `plugin.act`
   with the window's own `instance` (70 to 64).
4. **Done, with the requests to the user:** the page bridge went from 20 RPCs to 9, and the three ways in which a page acts
   became one (below). A page's watches, what it keeps, its fetches, a plugin page's errors and backend, and its secrets
   (#1572, 64 to 59); a page that is shown, of either kind, on `Page.Open` (#1578, 59 to 57); a page's one-shot reads by name
   on `Command.Invoke` with its `PageRef` (#1586, 57 to 56); a page's acts on `Command.Invoke` with the gesture, and the
   user's answer to what one asks (#1591), which `cf.run` (#1596), `cf.invoke` (#1603, 56 to 54) and `cfView.invoke` (#1608,
   54 to 53) make.
5. **With each built-in view:** its own RPCs go when the original does. The diff view's six went with it: the compare
   RPCs of `Project` and `Gh.GetPullRequestDiff` and `GetPullRequestFile`, whose reads pages make as `diff.get`,
   `diff.file` and `git.log` (53 to 47). The file view's original had no RPC of its own: the reads it made are the
   finder's preview's and the HTML page's too, and only `ReadFile`'s `tail`, for a log's last part, went with it.

## The page bridge

Built (#1572 to #1608).

The nine RPCs that stay take one `PageRef`, which only the window's credential may give: an HTML page (its path, and the
artifact and document of a self-contained one) or a plugin's page as it is mounted (instance, binding, version and tab).

| RPC | Was | Pull request |
| --- | --- | --- |
| `Data.Watch`, `Data.Change`, `Data.Settle` | `Page.WatchArtifactResources`, `Plugin.WatchFrontendResources`, `Plugin.ChangePageWatches`, `Plugin.SettlePageWatches` | #1572 |
| `Page.Store` | `Page.PageStorage`, `Page.SetPageStorage`, `Plugin.PagePreferences` | #1572 |
| `Page.Fetch`, `Page.Report`, `Page.Backend` | the two `ProxyFetch`, `Plugin.ReportPageErrors`, `Plugin.RequestPageBackend` | #1572 |
| `Page.Credential` | `Page.ArtifactCredential`, `Plugin.PageCredential` | #1572 |
| `Page.Open` | `Plugin.WatchSurface`, `Page.HoldArtifact`, `Page.GetPage` (whose path alone is `page.get`). A thread may open a plugin's page only, for `plugin check` | #1578 |
| `Command.Invoke` with a `PageRef`: a page's read by name | `Page.ReadArtifactResource`, and the reads of `Plugin.CallFrontend` | #1586 |
| `Plugin.PrefetchResource` with a `PageRef`: a page's own read ahead | the `prefetch` of both | #1586 |
| `Command.Invoke` with a `PageRef` and the gesture: a page's act; with an `answer`, the user's answer to the page's question | `Page.InvokeArtifactAction`, `Page.ApproveArtifactAction`, and the acts and approvals of `Plugin.CallFrontend` | #1591, #1596, #1603, #1608 |

A call with a `PageRef` and no gesture is a read, and a name that is no read for its page is refused. With the gesture it is
an act, which takes `args_json` through the encoder of `cf.invoke`, so that an unknown key or a wrong type is refused before
anything is asked; a read's name with the gesture is still a read. `cf.run`, `cf.invoke` and `cfView.invoke` act on it.
Every one of the nine but `Page.Open` is refused to a thread.

How a page acts on `Command.Invoke` (`internal/api/page_act.go`, the questions in `page_asks.go`):

| | |
| --- | --- |
| The question | Comes back as `asked` on the act's own response, with every result field empty. It is held in the daemon's memory, bound to its call, and answered on `Command.Invoke` with the same page and an `answer` (its id, and allow or not), which takes no name, arguments or context. Only the window's credential is given it or answers it: it is in no request list, `request.answer` does not find it, and it is not in the bell, the thread's strip or Needs you. An answer works once; another page's, or a second one, is told it is not found. The yes runs exactly the bound call, after the page's trust, its document or mounted version and its thread are checked again: if the thread changed the call is judged again, and if the rest changed nothing runs and the page hears why. If the call then asks something the dialog did not say, the user is asked again |
| How it ends unanswered | It waits as long as the user takes. It ends when trust is taken back, when a self-contained page is edited, when the page closes (the view that its `Page.Open` holds ends, or a plugin's view is unmounted), when the plugin stops, when the window that acted goes and does not come back within 10 s (the act's `window`, the window's client id, the same on each events stream it opens; none: the last window), and when the daemon restarts. A view's `Page.Open` that breaks and is held again within those 10 s, or a plugin's view whose question is open and is watched again within them, is the same view. An HTML page in a frame that holds no view of its own (it read no `file.stat`) has no end that the daemon sees but these. The daemon tells the window with `dialog.close` and its `said`, which the window shows as a toast if the question was on screen, and tells a window that was away again when it comes back, as a resumed stream replays no intent; a page whose tab the user closed ends its question itself, without a word. An end counts as a no |
| Its limits | One open question at a time: an HTML page's counted by path, so a reload or a second tab does not start afresh, and a plugin's by its mount, so that two windows on two pull requests of one view ask apart. An HTML page also waits 5 s after a no, and after 3 noes in a minute until the first is a minute old; a yes leaves no gap. A plugin's page has no such wait, whether the no was the user's or the page's end: it asks only after a press that the window saw, and a no ends that press, so it cannot ask again without the user. An HTML page in a frame has only what `bridge.js` says of its press. The time the user takes to answer is not the call's: a long call keeps its own limits from when it runs |
| A plugin's command | `plugin.<name>.<command>` is an HTML page's act by its name, as the menu's commands are: its arguments are what `cf.run` has always taken (a text, a number, a boolean or a list of these; null is left out), the registry checks them against the command's own (an unknown one is refused before anything is asked) and asks what it asks anybody, and the page gets the command's JSON as it is. A result over 2 MiB is refused `too-large`, in words that say the command ran. Without the press it runs nothing and is refused `gesture`, after the page's trust: no plugin command can say that it only reads. The host's own `plugin.*` verbs are not plugins' commands, and a plugin's page runs commands through its plugin |
| `yes` | Answers a command's own question, as `command.Yes` does, and never a ⚿ question or the consent to run somebody's code |
| The press | For `cf.run`, `cf.invoke` and `cfView.invoke`. In the app's own view of a page, the click or key that the view saw just before the page's message (`PageGesture`): it lets the page start acts for a minute at most, each one for 2 s after the last ended or after a read or fetch that the press started, and a no ends it. The user's yes to a question renews the minute, and so does their answer in the app's dialog or picker that the act opened (`ask`, `pick`: what they made or picked, or work they started there that still runs), so that the page can follow up on it however long they took. In a frame, which the app sees no input of, `bridge.js`'s own activation in the frame (5 s, and again after the user's answer in the app's dialog or picker that an `ask` or `pick` opened) and the frame having the user's attention, as for `cf.invoke`. A call without it is refused `gesture`, which says to start it from the click. The one act without it is a plugin page handing in the text typed in it (`file.edit`), as the user types |
| The thread it acts for | `active_thread_id` if that thread is one of the page's owners and live, judged as that thread; otherwise none, judged as sandboxed. It is judged at the call, and again at the yes. A plugin's page acts in its own context |
| Trust | Held for the whole call, for every page |

Measured (2026-12-25): a list of records is cheaper as JSON than as protobuf, mostly because the window decodes JSON
several times faster (300 threads: 2 ms against 45 ms). Large text is the other way round: a 5 MiB file takes about 49 ms to
decode as JSON and 4 ms as protobuf, so a file's contents and a pull request's patch keep their RPCs.

Settled: agents may read and edit the dictation vocabulary, so that one can go through the user's messages and correct it:
every name in it is in the threads that they can read.
