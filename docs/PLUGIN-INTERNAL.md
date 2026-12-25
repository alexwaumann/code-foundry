# The internal API

Four reviews combined (two of the internal names, two of the daemon's RPCs). Nobody outside the app depends on any of this,
so it can change at any time, also after 1.0.0. The names that stay are listed in
[PLUGIN-ACTIONS.md](PLUGIN-ACTIONS.md#internal).

| | Today | Target |
| --- | --- | --- |
| Internal names | 86 planned (22 commands are marked internal today) | 67 |
| Internal arguments | 30 | about 13 |
| RPCs | 64 | about 43, since `Plugin.FollowLogs` and `Plugin.ShotSurface` stay (45 if a file's contents and a patch keep theirs) |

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
| Pages and views | `Page.Open`, `Page.Backend`, `Page.Store`, `Page.Fetch`, `Page.Credential`, `Page.Report`, `Plugin.PrefetchResource` (a read ahead for a page in a tab about to open) |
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
   what corrections teach it (`dictation.learn`), with what the host and the window report in one `Dictation.Report` (84, with
   `Plugin.PrefetchResource` that stays, to 79); the pane area's size and the sidebar's order, now parts of
   `Event.SetClientState`, the window's theme reports (`theme.report`) and its whole layout after a gap in the layout's events
   (`layout.window`, which has what `layout.get` leaves out) (79 to 75); the Default branch cells, on `project.list`, the
   pull requests of the branches on screen, one batch a frame on the internal `pr.branches`, the thread card's worktree, on
   the internal `worktree.detail` that keeps the store's cached answer (`diff.get` computes it again on every read), and why
   a command is not there, which `command.list` by name now says (75 to 70); the Plugins page's lists, logs, registries,
   environments and secrets, on `plugin.list`, `plugin.logs`, `plugin.search` (which now says the installed version) and
   `plugin.secrets.list` (which now says the origin a secret may go to), and a click in a plugin's page, on `plugin.act`
   with the window's own `instance` (70 to 64).
4. **With the requests to the user:** the three ways in which a page acts become one.
5. **With each built-in view:** its own RPCs go when the original does.

Measured (2026-12-25): a list of records is cheaper as JSON than as protobuf, mostly because the window decodes JSON
several times faster (300 threads: 2 ms against 45 ms). Large text is the other way round: a 5 MiB file takes about 49 ms to
decode as JSON and 4 ms as protobuf, so a file's contents and a pull request's patch keep their RPCs.

Settled: agents may read and edit the dictation vocabulary, so that one can go through the user's messages and correct it:
every name in it is in the threads that they can read.
