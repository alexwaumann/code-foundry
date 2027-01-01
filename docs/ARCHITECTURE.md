# Architecture

Code Foundry is a macOS desktop app for running many Claude Code threads across git
repositories and worktrees. This file says what the parts are, which one owns what, and where the
work is going. It is the source of truth for structure.

- [**Today**](#today) is how it is built. If the code says something else, one of the two is a bug.
- [**Where it is going**](#where-it-is-going) is decided and **not built yet**, unless it says so.
- [CONTRACT.md](CONTRACT.md) has the rules for every public name: page operations, plugins, CLI.
- How one part works inside is in its package comment. What plugin and page authors need is in the
  skills that the app ships (`internal/skills/files`).

## Today

### The parts

```mermaid
flowchart LR
  subgraph window["Window (Code Foundry)"]
    host["Wails host<br/>what needs the Mac"]
    ui["React frontend<br/>draws"]
    pages["Pages and plugin views<br/>each in a web view of its own"]
  end
  cli["CLI (code-foundry)"]
  daemon["Daemon (code-foundry daemon)<br/>owns all state"]
  claude["claude -p<br/>one for each thread at work"]
  backends["Plugin backends"]
  engine["Dictation engine"]
  shells["Shells"]
  host -- "Unix socket" --> daemon
  cli -- "Unix socket" --> daemon
  ui -- "loopback HTTP and WebSocket" --> daemon
  pages -- "messages" --> ui
  daemon -- "stream-json" --> claude
  daemon -- "JSON-RPC over stdio" --> backends
  daemon -- "JSON over stdio" --> engine
  daemon -- "PTY" --> shells
  claude -. "runs the CLI, over loopback" .-> daemon
```

- **The daemon owns everything that is not pixels**: threads, terminals, projects, GitHub,
  settings, the layout of the window, plugins, the database. It starts by itself when a client
  needs it, one for each home, and it outlives the window: closing the window stops no thread.
- **The window** is two programs in one. The Wails host does only what needs the Mac: windows,
  menus, the Dock, hotkeys, the microphone, file drops, the web views of pages. The React frontend
  draws, and talks to the daemon directly. It also runs in a plain browser, which is how it is
  tested.
- **The CLI** is a client like the window. A thread runs it too, and so can start and steer other
  threads.
- **A thread** is a conversation with Claude Code. It runs headless, as `claude -p` with JSON in
  both directions, and the app draws the conversation itself. The process is only the engine: it
  starts with a message and is stopped once the thread has been idle for longer than its prompt
  cache lives. The next message resumes it. The user is never told which threads have a process.
- **Plugin backends, the dictation engine and ripgrep** are processes of their own, so that a crash
  or a leak there does not take the daemon with it.

The programs are plain executables, installed side by side in `~/.code-foundry/app`. There is no
`.app` bundle, because managed Macs often block one that is not signed.

### Who may talk to the daemon

| Listener | For | Credential |
| --- | --- | --- |
| Unix socket | the user's CLI, the Wails host | the file's permissions (0600) |
| Loopback API, a random port | the frontend, and the Wails host where it acts as the window (its own commands, a page's secret) | the daemon's token, from a file with 0600 |
| | a thread's CLI | the thread's own token, in its environment: for what the CLI needs |
| | the hidden Claude of agent search | a token for three commands, which ends with the search |
| Loopback pages, a port that is kept | HTML pages, plugin views and their files | the address, which cannot be guessed |

The socket and the loopback API serve the same handlers: Connect with protobuf, from `proto/`. The
frontend's streams are one WebSocket each, because WebKit allows six HTTP/1.1 connections for each
origin and streams would use them up. The pages listener serves files and no API.

- **Who asks is read from the token**, never from what the call says. So an agent that gets an
  argument wrong does not pass for the user, and a message's sender is the thread that sent it. The
  API puts that into the call's context once, for every command. What a call says is only what it is
  about: with `--context-thread` a thread acts on another one, and still asks as itself.
- The socket needs no token, so there the process at the other end says first who asks
  (`daemon/peer.go`): the kernel names it, and under a process that the daemon started it is what
  the daemon gave that one, so a thread's command is its thread's whatever it sends. One that
  launchd took over is named by the environment it and its parents started with, and one that
  names a thread without its token is refused rather than taken for the user.
- A thread's token opens the few procedures that its CLI calls (`internal/capability/threads.go`),
  and no others: what a thread does is a command or a read of the public data, so what those refuse
  holds. The refusal says so. A test reads the CLI's calls and compares them with the list.
- Among the commands a thread may do nearly all that the user may. What it is refused are the
  commands and settings marked as the user's or the window's own.
- That is no sandbox. A thread that is not sandboxed runs as the user, whose files and socket are
  open to it.
- The daemon is in no sandbox, and neither is what it starts. So a sandboxed thread's call that
  would get past its sandbox (a command line to run, an action to save) does not run: it waits for
  the user's yes as a request (`internal/store/request`), and the thread is woken with how it went.
  Claude's init message says whether a thread is sandboxed; until it does, the daemon takes it to be.
- A sandboxed thread reads by itself only the terminals of the commands that the user allowed it.
  The others hold what the user typed and saw, so a read of one asks, by every way to it:
  `terminal.text` asks, and a watch or a page of the thread's is refused what it would have to ask for
  (`request/reads.go`). An agent's event stream has no command lines.
- What a thread is told the end of, it has whole in `<home>/output/<thread>/`: a command's output,
  written as it prints, and a terminal it read. Only the daemon writes there, and a sandbox lets the
  thread read its own folder of it. A thread keeps 100 MB, the oldest going first, until it is
  archived.
- A sandboxed thread's Claude starts with settings that keep from it the window's token, the
  database, other threads' output and a resident's own files, and keep it from writing in the
  home but its worktrees, projects, artifacts and what it is given there (`thread/private.go`,
  `paths.ThreadKept`): its permission rules reach its file tools, and its sandbox, which takes
  them, what a command reads and writes. Whether it is
  sandboxed is what Claude said last, kept across restarts, as Claude says it only once it runs.
  A thread that a sandboxed thread starts or forks (`thread.new`, `thread.fork`, `pr.task`, by its
  credential or its page) is sandboxed whatever its project's settings say: its settings turn the
  sandbox on (`Thread.Sandboxed`), and so do those of the threads it starts. Managed settings still
  come after them.
- A thread uses loopback because a sandbox can keep it from the socket.
- A plugin runs as the user once it is on, and so does a watched plugin's build and a Claude Code
  plugin's hooks. So a sandboxed thread's install, enable or link of one asks too, and the yes is
  bound to the version and the consent that the card showed (`command/asks_plugin.go`). What the
  daemon writes where a thread says, it writes nowhere in its own folder but the checkouts and the
  artifacts folder (`preview.Floor.KeptFromThreads`): what is trusted is recorded there, and a
  sandbox keeps the thread itself from writing there.
- A page has no token. It sends messages to the frontend, which knows from where they come which page
  asks, and calls for it with a `PageRef` that names the page: only the window's credential may give
  one, and the daemon checks on each call that the page is still trusted, or a plugin's still
  mounted. The API also refuses the origin of the pages listener, so a page that got hold of a token
  could not use it. A plugin's backend has no token either: it asks over its stdio.

### Stores, snapshots and the bus

**A store owns state and is the only one that changes it. Everybody else reads its snapshot,
listens to the bus, and asks the store for changes.** (`internal/store/*`)

```
intent ─► internal/api ─► store ─► process, disk, database
                            │
                            ├─► snapshot, never changed once published
                            └─► event on the bus ─► frontend, pages, plugins, CLI, glue
```

- A handler reads a snapshot, follows the bus or forwards an intent. It decides nothing, so what
  decides is in one place and is tested without a server.
- A store publishes its new state and the event about it as one (`bus.Commit`). Whoever reads
  something new can then rely on its event being there too. State that shows up before its event
  makes pages show two halves of a change.
- A store imports another only where it cannot work without it. Two stores that merely affect each
  other are joined in `internal/daemon`: the layout does not know what a thread is, and
  `daemon/layout.go` turns a thread's end into a change of the layout.
- No store imports the API or the daemon, and a store does not have to be a goroutine: a terminal
  is an actor, the layout is one mutex, and some keep no state.
- C libraries are called by one goroutine each, since their state is seldom safe between several.

What owns what:

| Area | Store | Owns |
| --- | --- | --- |
| Threads | `thread` | conversations, Claude processes, status, messages between threads, wakes, usage, search |
| | `ember` | the home, memory and task board of Ember, the agent that plans and delegates; its chat is a thread |
| | `memory`, `skill` | what the app remembers for threads; the skills they get |
| | `search` | agent search: a hidden Claude that looks through the threads |
| | `artifact` | what threads made for the user to keep, and which threads link each |
| | `request` | what threads asked the app to do and the user has to allow first, and doing it once allowed |
| Code | `project` | projects, worktrees, git status, comparisons, watching files |
| | `workspace` | named sets of projects that threads work on together |
| | `gitops`, `desktop` | fetch, pull and push, one at a time for each checkout; opening editors and Finder. Both write one journal, `operation` |
| | `clone`, `newproject` | getting a project from GitHub, or making one |
| | `gh` | everything from GitHub: one record for each pull request, polling, writes |
| | `action` | the commands a user saves for a project, and their runs |
| Window | `layout` | spaces, panes, tabs, drafts' places |
| | `unsaved` | the text the user typed in the editor and has not saved, in memory only, one for each file |
| | `terminal` | shells and what is on their screens |
| | `notification` | the bell |
| | `settings`, `usertheme`, `backdrop` | the settings file, the user's themes and backdrops |
| Extending | `plugin` | packages, consent, backends, what pages and plugins read, watch and do |
| | `page` | HTML pages: which are trusted, who made them |
| App | `dictation`, `update` | speech to text; new versions |

### Commands and page operations

Two declarations say what can be done from outside. Everything else is generated from them or
checks itself against them.

- **A command** (`internal/command`) is a user action with a name, arguments and a rule for when it
  is there. The palette, keys, menus, the CLI, pages and plugins all run the same one. A feature
  registers commands; it does not add a case to a switch. A command calls Go methods of
  `internal/api` with ordinary parameters, so a new action needs no RPC: `proto/` has only what a
  client outside the daemon calls. *Some RPCs that the window calls still do what a command does.*
- **What a key, a palette row or a menu runs is a call**: a command, with or without arguments.
  A command declares the calls that the user is offered (`Rows`), each with a title, default keys
  and a place in the palette, so a direction or an off switch needs no command of its own. A call
  is named the way it is typed, and there is one spelling of it: `pane.focus left`. That is the
  key of the user's binding in `settings.toml`, and what the frontend's tables go by.
- **A name from before 1.0.0 is no command, but it is known** (`internal/command/renamed.go`):
  calling it fails with the call to make instead. Threads, scripts and skills that have the old
  name find the new one that way. `cmd/namelint` keeps it out of this repository.
- **A page operation** (`pluginsdk/pageapi`) is a read, an action or a navigation for pages,
  plugins and scripts, with typed arguments and results. A read can also be watched. Each public read
  is a command of its own name too (`RegisterReads`), whose `--json` is the read and whose `--watch`
  follows it, with the guards of the read: what a page may not read, its command refuses in the same
  words. The frontend's types, the SDK and the mock daemon come from the declaration.
  `command.list` names every action and read, one in full, and what a menu offers.
- **An action is declared once, on its command** (`Command.Page`): `cmd/pageactiongen` writes its
  page operation from the command's arguments, result and description, and the line that has the
  command run it. Only an action whose arguments differ for a page for a reason is declared by hand
  in `pluginsdk/pageapi`. Every public command that changes something is a page operation, or is on
  the short list in `internal/pageop/every_action_test.go` with its reason.

What both have in common:

- **Asking first is an answer, not a dialog.** A command that needs a confirmation fails with the
  question and the text under it (`Confirm`, `ConfirmDetail`), and the caller asks and calls again. So the daemon needs no window to ask. Consent to
  run somebody's code can be given only by the user, not by a page or a plugin.
- **What only the user may allow waits for them, and nobody else answers it.** A command declares
  what it asks (`Asks`); a sandboxed thread's call then becomes a request on the thread's card, or on
  the nearest one above it in the sidebar, and returns at once. A yes carries out exactly what the
  user read, with the thread's own token. A page's call gets the app's own dialog instead, and a
  caller's `--yes` counts for neither. What speaks for the user (removing a project or a thread
  that the caller did not start, uninstalling a plugin, stopping the app: `SpeaksForUser`) asks in
  every thread, sandboxed or not, with the question that the user's own call gets, so that one deed
  is asked once. What was running when the daemon stopped is not run again: the thread is told.
- **A call from a thread does not take the user's focus**, and gets no default from it. It names
  the pane or tab that it means. Otherwise agents would move the window under the user's hands.
- **After an action, the watches of the page that asked show what it changed**, before the action
  resolves. No page has to read again or keep a copy. `internal/daemon/daemontest` runs every
  action and holds it to the list of what it changes.
- **What one change is, a page gets in one message**, so that two lists never disagree. A value that
  is slow is waited for only briefly.

### The frontend

`gui/frontend`, React with Zustand.

- `src/api` maps the generated types to view models. Nothing else imports the generated types, so a
  change in `proto/` stops there.
- The arguments that the frontend gives a built-in command are checked as it compiles, against the
  names the command declares (`src/api/commandCall.ts`, over the generated `commandArgs.ts`): a
  renamed argument would otherwise be sent under its old name, which the daemon refuses.
- One event stream feeds the frontend's stores. Beside it, only what is on screen holds a stream:
  one for each visible thread, one for each visible terminal, one for a page that watches. Each
  costs the daemon work, and threads in the background must cost the window nothing.
- The daemon sends a heartbeat on a quiet stream. A daemon that hangs keeps its sockets open, so
  silence is the only sign.
- Most kinds of tab are drawn by a component in the registry of surfaces
  (`src/shell/surfaces`). They reach their own tab only through `shell/host.ts`.
- `gui/frontend/mock` is a mock daemon with the same messages and results. The browser tests and
  `make drive` run on it.

Some decisions are still made here though they are not about drawing. They move to the daemon: see
[the gaps](#what-closes-before-what).

### Dialogs

Every dialog, the app's and a plugin page's, is built on one foundation in `gui/frontend/src/lib`, so
that none drifts from the others and a change to all of them is made once.

- `dialogPolicy.ts`: the backdrop, places, widths, bounds and animation. `dialogFrame.ts`: the close path
  that every close takes, with its six reasons (cancel, close, escape, outside, owner-gone, aborted),
  the dialog's own check (`useBeforeClose`) before its caller's (`onBeforeClose`). `dialogResult.ts`:
  `DialogResult`, resolved with data or cancelled with the reason, and `DialogError`, whose code says
  what kept a dialog from the user. `dialogDefinition.ts` and `openDialog.ts`: `defineDialog` and
  `openDialog`.
- Two hosts draw them: `components/ui/dialog.tsx` in the app, and `pagelib/dialog.tsx` in a plugin's
  page, into a window of its own over the app. `DialogOutlet.tsx` draws what `openDialog` opened, in
  the app's outlet (`components/dialog/AppDialogOutlet.tsx`) or in the one a page's `openDialog`
  mounts. `src/lib/dialogContract.test.tsx` holds both hosts to one contract.
- Which to use. A question, a title and one to three buttons: `ask`, or `requestConfirm` for a yes or
  a no (`stores/confirm.ts`), drawn by one renderer for the app's, a command's, a page's and a
  plugin's. A dialog that a call opens and that answers it: `defineDialog` and `openDialog`; one that
  shows counts as the app's own, so that a guarded question waits for it, and one that a caller
  asked for answers it through `runAsked` (`stores/askedOpenDialog.ts`). A `Dialog` with an `open` of
  its own only where that state is something else's, such as a sheet or the palette.
- A feature builds on the foundation, never the other way: it imports no feature.
  `src/design/dialogFoundation.test.ts` checks that, and lists with their reasons the few dialogs out
  of the frame, those that mount their own `Dialog`, and the runs that hold a caller by hand.

### The layout

The window has **spaces**; a space is a tree of **panes**; a pane has **tabs**; a tab shows a thread
or something linked to one, such as its diff.

- The daemon owns the layout, so that a key, the CLI and an agent arrange the same window. The
  frontend keeps only what depends on the drawn frame: which panes are folded for lack of room,
  full screen, a drag.
- The rules are pure functions in `internal/layout`: what makes two tabs the same, where a new one
  goes, what closes with a thread. Every change is an operation on a copy, and an operation that
  fails changes nothing.
- The frontend and the mock have a copy of the geometry and of the identity rules, because a drag
  has to show the result before the daemon knows of it. The same JSON cases in
  `internal/layout/testdata` test all of them.
- The sidebar's order is the window's, which reports it in thread ids whenever it changes
  (the `sidebar_order` of `Event.SetClientState`, from the window's own credential only). `thread.next` chooses by that
  report and goes from the focused tab of the daemon's layout (`internal/sidebar`), so that what
  the window shows and where the key goes cannot differ, and quick presses each go one on.

### Artifacts

An **artifact** is something an agent made for the user to look at and keep: a page (HTML), a document
(Markdown) or images. It has a record with an id (`internal/store/artifact`), which is what a card,
a tab and a command name. The daemon finds it by its file too, with links resolved.

- **Nobody owns one.** Threads link it, as they link pull requests: a thread that attaches, edits
  or opens it, and the threads above that one. So a second thread can go on with what a first one
  made, and removing the first takes nothing from it.
- **A link that was taken off stays off**, until the thread edits it or the user links it again. Off is
  a row and not a missing one, since the next attach would otherwise bring it back.
- **It goes with the last thread that links it.** A thread's folder of artifacts is deleted once the
  thread is gone and nothing in it is an artifact that somebody links. Only a folder named exactly
  as a thread's id is one: any other, and a file elsewhere, is the user's and is never deleted.
- An edit is seen in the path of Claude's edit and write calls.
- **A saved one outlives its threads and its checkout.** Saving puts it in the library, and no link
  going takes it away. A file of it that is gone is written back from its current version: in the
  app's folder where it was, and for a removed checkout in a folder of its own there, named by its
  id, which goes when its record does. A file in a folder that is still there, such as a checkout on another branch, stays gone,
  since that folder is the user's.
- **Versions** are made from the first save on: at the save, and at the end of each turn that
  changed a file, also by a script, which a stat shows. The last 10 and the current one are kept, in
  `artifact-versions/`. Nothing changes them: they are read-only on disk, checked against their
  digest before use, and refused as an artifact's file.
- **Going back** writes a version over files that a thread may be writing. So what they hold is kept
  as a version first, each file goes in with one swap of names (three renames on a volume that
  cannot swap, such as HFS+), and what came out is kept too if a write came in between. A file
  written beside one is removed only once what it holds is in a version: after a failure it stays,
  with a journal row in the database, and the next start keeps it. The version going back is kept
  through each version made on the way, and the one that was current until the next is made. A
  link, a file the user cannot write and a locked file are refused; mode bits stay.
- **Deleting** asks first, and leaves a file outside the app's folder.

### Pages

An agent can show the user HTML. There are two kinds:

- **A visual** is part of a reply. It is cleaned against a list of what is allowed, never changes,
  and cannot call the app.
- **A page** is a file, shown in a tab. If it is **trusted** it can read, watch and act through
  `window.cf`, as a plugin's view can. If not, it is only drawn, and gets nothing from the app.

How it works:

- Every page has an origin of its own, on the pages listener. Its port and its key are kept, so a
  page has the same origin after a restart.
- Trust belongs to the path and survives edits. An agent rewrites its page many times, and a
  question after each edit would teach the user to agree without reading. A page that an agent
  creates in its thread is trusted from the start.
- A page's preview serves the files in its folder only: its checkout's, or its own folder's, and a
  link is followed only as far as it stays there. A repository can carry links, so one beside a
  page does not let it read the rest of home.
- A page never reads the files where keys usually are, nor the app's own data
  (`internal/preview`). What it asks of the network with `cf.fetch` goes through the daemon, which
  refuses addresses on this machine and the local link.
- **Keys** go to the page first. A shortcut of the app that the page leaves alone (⌘T, ⌘J, ⌘=)
  runs in the app, as if it was pressed there. A page could send that request itself, so the app
  runs it only when the window saw those keys go down in the page a moment before, from the
  keyboard, and each press counts once. The window can see that for a page whose host script runs
  apart from the page's own: a plugin's view, an artifact, a trusted page. From any other page a
  shortcut runs only the few that change what is shown: the palette, the sidebar, tabs, panes,
  Back.
- A shortcut that answers for the user never runs from a page, seen or not: one that allows or
  approves something, sends a message in the user's name, or changes what a thread may do without
  asking (`AnswersForUser` on the command). In the app such a key is about what the user is
  looking at; from a page it would be about what the page put in front of them.
- `/cf/v1/` has a version in its address, since pages are files on the user's disk that live for
  years.
- **Export** makes one file of a page, to send. It reads the page through the pages listener, in
  the daemon, so that it gets exactly what the tab would, and puts in what the page loads from its
  own origin: styles, fonts, images, its scripts. The bridge and the page library's modules cannot
  go along, and it says so.

### Plugins

A plugin is a folder with a `plugin.json`: views, a backend, commands, skills, or some of these.
It is trusted as a whole. The user agrees once, and that holds for the plugin's source: a package
with the same name from elsewhere asks again and gets none of the old one's secrets or data.
There are no single permissions, since a backend runs as the user and could get around each of them.

- A **view** is a web page in a tab. It uses the same client as an HTML page, with the app's own
  React and components. A few hidden ones stay loaded for a short while, so that going back is quick.
- A **backend** is a process that speaks JSON-RPC with the daemon. One that crashes is started
  again, with growing pauses.
- A plugin written for another version of the protocol is kept and not started, and says so.

A plugin's view can stand in for one of the app's own. The roles are declared once, in
`pluginsdk/unstable/hostkit/view_role.go`: the pull requests dashboard, a pull request, a file, the
diff of a checkout and the diff of a pull request. A setting chooses the plugin for each. Only the
user can change it.

Their packages ship with the app, in `plugins/bundled`. Those of the pull requests, the diff and
the file are built-in plugins (below): always on, and what opens unless the user chose another. The
Projects package is an ordinary plugin, which starts disabled and asks for consent, and the Projects
pages draw their original meanwhile. An HTML file shown Rendered stays with the app's own view,
which gives its Source to the chosen one.

### On disk

Everything is in `~/.code-foundry`, or in `$CODE_FOUNDRY_HOME`. `internal/paths` has the whole list.

| What | Where |
| --- | --- |
| Threads, projects, layout, caches of GitHub | `db.sqlite`. A database from a newer build is refused, not repaired |
| Settings | `settings.toml`, which the user may edit |
| Worktrees and projects the app makes | `worktrees/`, `projects/` |
| Plugins, and what they keep | `plugins/`, `plugin-data/` |
| Artifacts that threads make, a folder for each thread | `artifacts/`. Before 1.0.0 it was `pages/`, which stays as a link to it |
| What pages keep (`cf.storage`), their trust, the names of their keys | `page-file-storage/`, a folder for each page's path |
| Versions of saved artifacts, which no thread may change | `artifact-versions/` |
| Memory, themes, Ember's home, logs | `memory/`, `themes/`, `residents/`, `logs/` |
| Skills for threads | `claude/`, written again by the daemon at each start |
| Which upgrade steps are done, and copies of what they changed | `upgrades/` |
| Secrets of plugins | the macOS Keychain, never a file |
| Sockets, tokens, ports, running children | files beside the database |

**What an update does once** to a home from an older version is a step in `internal/upgrade`, never
in a store, so that all of it is found in one place. There is one file for each version that steps
lead to (`to_1_0_0.go`). The steps run when the daemon starts, after the database's migrations and
before the first store opens, in the order of their versions, and `upgrades/done` records which ones
a home has had. A step that fails is tried again at the next start, and only one that a store cannot
live without stops the daemon. Steps are never deleted: a user may update from any version to any
later one. So a step reads the old shape by itself, and not through code that follows today's.

**Paths that were given out stay valid.** Threads' sessions, conversations, layouts and pages name
files by their path. A folder that moves leaves a link with its old name, and everything that keys
a file (the page store, the artifact store, the preview's floor) does so by its path with links
resolved, so the old path leads to the same records. What compares paths by their names, such as
the folders a thread's Claude is given, takes the old name too.

Claude Code's own transcripts stay where it puts them. The app reads them for usage and links.

### Decisions to know before changing them

- **Shells do not survive the daemon**, and neither do Claude processes. A thread is resumed; a
  shell's tab comes back with a new shell in its last folder. Keeping processes alive would take
  another process that owns them.
- **A new daemon stops what a dead one left behind.** Each long-lived child has a file with its pid
  and start time. Without it, a Claude whose daemon crashed would work on unseen, beside the one that
  was started in its place.
- **Terminals are emulated in the daemon** (libghostty-vt) and drawn in the window (xterm.js). So a
  view can come and go, and an agent can read a screen that nobody looks at.
- **GitHub is asked over one HTTP client in the daemon**, with the token of `gh`, and only about what
  concerns the user. One small request finds out what changed, and only that is read. Many `gh`
  processes would be slow and would use up GitHub's limit.
- **A pull request has one record**, and every answer from GitHub goes into it by one rule for which
  is newer. Lists and details from separate caches would contradict each other. What it waits for
  and what it needs of the user are worked out with the record, so the lists, the bell, the CLI and
  every view read one answer, and a place may only pick from it. Whether the user can merge it is
  worked out with the detail, and `pr.merge` holds every caller to that answer; what GitHub has not
  said yet refuses nothing, since GitHub decides. Where a task about it goes is worked out for who
  asks, from the threads that link it: `pr.get` says it and `pr.task` follows it.
- **Files are watched with one FSEvents stream**, with a slow poll behind it. What the app does itself
  it does not wait to be told of: after a push it reads what that moved.
- **Only a worktree that the app made is ever cleaned up**, and never one with work that is nowhere
  else, unless the user is asked.
- **A thread that a thread created belongs to its creator.** It is not in the sidebar while the
  creator exists, and is archived with it. This is one rule without a setting.
- **The app adds no permission question of its own for Claude's tools.** Claude Code's modes decide,
  and the app shows what it asks. What the app asks is only about what the daemon would do for a
  sandboxed thread, outside its sandbox.
- **Terminal output, text and pages stream many times a second.** So components select only what they
  draw, and long lists draw only what is in view.

Not planned: other systems than macOS, and a daemon on another machine. The protocol would allow
the second; nothing implements it.

## Where it is going

This is the target for 1.0.0, the next release. Every breaking change is made before it. **Nothing
in this half is built, except where it says so.** Whoever builds a part moves it to the first half.

### Principles

1. **The daemon does the work.** It has the data, keeps it fresh and carries out every action. A UI
   draws and asks for things. Everything works without a UI. A UI may ask for a fresh read, but
   does not decide when one is needed. *Today some decisions and some actions still need a window.*
2. **One list of names.** Keys, palette, menus, the CLI, pages, plugins and agents use the same
   actions and reads with the same arguments. What can be read can be followed with `watch`.
   *Today some public actions are no page operation yet: they are listed, each with what brings it,
   in `internal/pageop/every_action_test.go`.*
3. **The agent does the work; the user points and decides.** Before something is added, ask: would
   the user be better off asking the agent? If so, what is needed is a better way to show the agent
   what they mean, such as quoting a text with its file or circling a part of a page. It is not a
   tool for doing it by hand. Small things by hand stay, such as a secret in a `.env`.
4. **Core is small.** What is not core is a built-in plugin, made with the public API, that a user
   can replace.
5. **Trust is whole.** A plugin that is installed and enabled is trusted. A page is trusted or it is
   not. A trusted page and a plugin's view can call the same actions, which is every public one.

### Core and built-in plugins

Something is core if one of these holds:

- Plugins need it to exist or to be shown.
- It guards trust or confirmations.
- It must work with every plugin broken.
- It protects work that the user has not saved.

Threads and Ember are core because they are the product.

| Core | Built-in plugin |
| --- | --- |
| Threads, conversation, composer, thread info | Pull requests dashboard |
| Ember and its side chats | Pull request |
| Tabs, panes, spaces, sidebar | Diff |
| Commands, palette, menus, keys | File viewer, with editing and sets of images |
| Settings, notifications, terminal | Projects pages |
| Showing pages and plugin views; trust and confirmations | |
| Data and actions of Git, GitHub and files | |
| MCP panel, usage, skills, memory, themes, the shops for skills and plugins | |
| Dictation, updates | |

A built-in plugin:

- is always on, cannot be removed, needs no consent and runs no programs;
- is what opens if the user's choice is off, broken or not made for the file. If the built-in fails
  too, the app draws a plain card with Retry and a way to open the thing elsewhere. The user turning
  the chosen plugin off or removing it also clears the choice, in the daemon
  (`settings.Store.ForgetPluginViews`); a crash, an update or a restart keeps it;
- uses public names only, held by a test, so that a replacement can do as much;
- is kept, once it is not on screen, as any plugin's page is: up to three hidden pages stay loaded
  for three minutes, and their streams stop after 15 seconds. One with text that is not saved stays
  until it is saved or dropped (`src/shell/pageCache.ts`);
- is changed by copying it and choosing the copy in Settings. The tab menu of a replacement has
  "Switch to Built-in".

**The originals are deleted one view at a time.** The built-in gets a list of what the original
does, passes it, and becomes the default. Then the original goes, in a step of its own, once the user
has tried the built-in. Code that core still uses moves out first. The pull request, diff and file
views' originals are gone; the Projects pages, which have no built-in yet, keep theirs.

### Ember's code

Ember's window code is in `gui/frontend/src/ember`, so that its side chats are built in one place.
The rest of the app imports it only from three entries, and a lint rule holds that: `@/ember` for
what is drawn, `@/ember/state` for names and state (so that a store does not load what is drawn),
and `@/ember/testing` for a test's fixtures. The daemon's side is `internal/store/ember`, with its
handlers and verbs in their areas' packages like any store's. What Ember adds to the settings (its
page's icon, its reset, Enable Ember's flame, an editor) it registers when it loads
(`src/ember/register.ts`), so that the settings do not import it.

The app still knows Ember in these places. Each is something the side chats change, so each is
left as it is until they are designed, and their design starts from this list:

- Which body a thread gets (`ThreadPane`: Ember's chat or a thread), and its header's actions.
- What the "ember" view is and where it routes (`stores/ui` view names, `selectionBridge`).
- The composer's reply focus: a draft per request and the text a reply sends (`lib/threadDraft`,
  `ThreadComposer`, `CiteLayer`, `threadActions.sendThreadDraft`).
- What needs the user: the Dock badge and the sidebar's order put Ember first (`dockAlerts`,
  `sidebarReport`).
- The sidebar's Ember row, its rail button and the list's keys around it (`Sidebar`,
  `SidebarRail`, `railLook`, `ThreadListbox`).
- Thread search reads the links that Ember's chat draws (`lib/threadFind`).
- Ember's chat is kept from other threads, pages and plugins by one rule decided in three places:
  `internal/api` `thread_ember_chat.go` and `events_ember_chat.go`, and `internal/pageop`
  `ember_chat_kept.go`.

### Views

There is no contract that a view has to fulfil. **The action defines what can be asked**: `pr.open`
has arguments, the app gives them to the view, and the view uses what it wants of them. The
built-ins support everything, held by a test. A contract would make every small view carry all that
the largest one can do.

**Editing a file**: the view draws the editor, the cursor, find and Save. The daemon writes the
file, and refuses a save over one that changed meanwhile. *The daemon's part is built.*

### What closes before what

The daemon has the data that a replacement view needs. What it lacks are decisions that the window
makes today. Each is moved before the view that needs it. Otherwise its rules would be copied into
every replacement, and the copies would differ, as they do already.

| Before | What moves to the daemon |
| --- | --- |
| The pull request views | nothing more: each record says what it needs from the user, and its detail whether it can be merged and why not, and which thread gets a task about it |
| The diff view | one way to read a diff, for a checkout and for a pull request |
| The file view | nothing more: the daemon holds the unsaved text, the questions before a restart or a stop come from it, and it tells a thread that the file it asked the user to edit was saved |
| The projects view | the actions for projects, worktrees and Git, open to a plugin's view |
| 1.0.0 | pointing: quotes with their file and lines, and images, for any thread. A plugin's question to the user, asked once and answered once. Which threads need the user |
| No date | checking a theme's contrast; drawing a page or a view for a check without a window |

### The details

- `PLUGIN-VIEWS.md`: the kinds of view, unsaved text, asking the user, dialogs, menus, artifacts, and
  the order all of it is built in.
- `PLUGIN-ACTIONS.md`: every public action and read, with its arguments and whether it asks the user.
- `PLUGIN-INTERNAL.md`: the names and RPCs that only the app uses.

### Open questions

Neither is decided. Do not build on an answer.

- How Ember's side chats work. They are part of 1.0.0, and are designed with the user first.
- How a page looks and is shared outside the app.
