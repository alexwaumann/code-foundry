# code-foundry — Architecture

A macOS desktop app for running and supervising fleets of Claude Code threads
across many git repositories and worktrees. Every user has `git`, `gh` (authenticated),
and `claude` (authenticated) installed on a recent MacBook Pro running current macOS.

This document is the source of truth for structure and boundaries. Feature-level
docs, with the decisions behind each change, are in `docs/notes/`; git history has the rest.

## 1. Shape

Three processes, one protocol.

```
┌──────────────────────────┐     Connect (protobuf) over loopback HTTP + bearer token
│  GUI  (Wails v3 window)  │◄──────────────────────────────────────────────┐
│  React + xterm.js        │                                               │
└──────────────────────────┘                                               │
                                                                           ▼
┌──────────────────────────┐     Connect (protobuf) over Unix socket  ┌──────────────────┐
│  CLI  (code-foundry …)   │◄───────────────────────────────────────►│      DAEMON       │
└──────────────────────────┘                                         │  owns everything  │
                                                                      │  that is not      │
                                                                      │  pixels           │
                                                                      └──────────────────┘
```

* **Daemon** (`code-foundry daemon`) owns PTYs and terminal emulation (libghostty-vt) for
  shells, the Claude session lifecycle (claude -p over stream-json) and its status, git
  and GitHub workers, SQLite, and the command registry. It never renders. It outlives the window: closing or crashing the GUI
  does not kill threads.
* **GUI** is a Wails v3 shell hosting a React frontend. The frontend talks to the daemon
  *directly* with Connect-Web over a loopback HTTP listener. The Go host process in Wails is
  deliberately thin: window, menu, native dialogs, and injecting the daemon's address and
  token into the page. It also adopts the user's login-shell PATH when it was started
  with launchd's minimal one, auto-starts the daemon from the CLI installed next to it,
  and relaunches itself when the daemon asks (`app.relaunch` at once, `app.restart` once
  the daemon has exited). It sets the Dock badge, bounces the Dock icon and plays the
  alert sound (NSSound, an embedded WAV) when the frontend asks (`SetBadge`, `Bounce`,
  `PlaySound`; the frontend's `stores/dockAlerts.ts` decides from the threads, the bell's
  time-sensitive notifications and the `notifications.*` settings, and `notifications.test` previews the sound through a
  `PlayAlertSound` UI intent; no notification banners for a bare executable,
  `docs/notes/dock-alerts.md`). It paints the window behind the page in the active
  theme's sheet and keeps those colours for the next launch (`SetWindowBackground`,
  `window-background.json` in the config home; `docs/notes/theme-engine-3-settings.md`),
  and reopens the window at its last frame fitted to the screens attached, 90% of the
  primary work area on a first launch (`window-frame.json`; `docs/notes/window-frame.md`).
  It takes file drags from the OS (`EnableFileDrop`) and hands a drop's paths and its
  target's `data-drop-id` to the page (`app:files-dropped`), and shows the open panel
  for attaching (`PickFiles`; `docs/notes/attach-drop.md`).
  It also captures the microphone for dictation: while `DictationService.Watch` says
  LISTENING it streams 16 kHz frames with `DictationService.Audio`; it starts itself as
  its own responsible process so the macOS prompt names Code Foundry, not the terminal
  (`docs/notes/dictation-3-host.md`). While `dictation.enabled` and `dictation.anywhere` are
  on (it reads the settings from the same stream) it keeps a menu bar item, and closing the window hides it
  and drops the Dock icon instead of quitting (`gui/menubar.go`,
  `docs/notes/dictate-anywhere-settings.md`). The item's menu is made of sections as it opens
  (`gui/menubar_items.go`): dictation's rows start, paste, pick the microphone and pause the hold key
  (`gui/menubar_dictation.go`, `docs/notes/dictation-menu-bar.md`). For a session whose client is `system` it
  shows the dictation overlay, a non-activating panel with its own small page
  (`dictation-overlay.html`) that reads the daemon and asks to be hidden when it has played
  the session (`gui/overlay.go`, `docs/notes/dictate-anywhere-overlay.md`).
  With dictation on and Accessibility granted it listens for the hold key on a listen-only
  event tap, with a second one that takes the Escape only while a dictation runs
  (`docs/notes/dictation-hold-key.md`): it runs `dictation.hold` for the window's composer, or opens a `system` session
  and pastes the phrases into the app in front (`gui/hold.go`,
  `docs/notes/dictate-anywhere.md`). It keeps the last 20 dictations in memory, which nothing else
  has: ⌥⇧V in any app pastes the newest again or, held, opens the picker of them, a panel with
  its own page (`dictation-picker.html`; `gui/recent.go`, `gui/pastelast.go`, `gui/picker.go`,
  `docs/notes/dictation-recent.md`). A command that only the host can carry out reaches it as a
  `ShowView` with a name in `hostIntents` (`gui/hostintents.go`). One GUI runs per home: a second launch shows the first's
  window and exits (`gui/singleinstance.go`).
  No business logic lives in the Wails host.
  A home other than the default one gets its own WebKit data store (`gui/webstorage.go`).
* **CLI** subcommands (`code-foundry thread new --project foo`, `code-foundry thread focus <id>`, …)
  are clients of the same daemon API. A Claude Code session running inside the app can call
  the CLI, so threads can orchestrate other threads.

Four executables (three from one version stamp), installed side by side as plain executables (no
`.app` bundle; managed Macs often block unsigned bundles) in `~/.code-foundry/app`:
`Code Foundry` (the Wails GUI), `code-foundry` (daemon + CLI; `~/.local/bin/code-foundry`
links to it), `code-foundry-dictate` (the dictation engine the daemon runs),
`code-foundry-rg` (ripgrep's official binary, which the daemon runs for text search;
`THIRD-PARTY-NOTICES.txt` holds its licences) and `VERSION` (the release tag the updater
reads). `code-foundry gui` starts
the GUI next to it. `code-foundry daemon` runs the daemon in the foreground. Every client
auto-starts the daemon if the socket is absent. Packaging and updates:
`docs/notes/bare-binary-distribution.md` (layout and launch) on top of
`docs/notes/phase3d-packaging.md` (releases and the update flow). Releases come in two
channels: a `vX.Y.Z-tip.N` prerelease per green sweep on main (the full suite on the
merged tree, run on a Mac of ours after every merge, `docs/notes/local-sweep.md`), and stables
promoted from the newest sweep-green commit with `make promote`
(`docs/notes/release-channels-handoff.md`).

## 2. The one rule

**Stores own processes and publish snapshots. Views read snapshots and emit intents.**

The daemon's stores are goroutine-owned actors. Each publishes an immutable snapshot
(`atomic.Pointer[Snapshot]`) and emits typed change events on an internal bus. API
handlers are thin: they read snapshots, subscribe to events, and forward intents to
stores. Nothing in the daemon imports the GUI, and nothing in the GUI reaches a store
except through the protocol.

## 3. Repository layout

```
cmd/code-foundry/          main package: subcommand dispatch (daemon, gui, cli verbs)
cmd/code-foundry-dictate/  the dictation engine: whisper.cpp + Silero VAD, run by the daemon
                           over stdio JSON (docs/notes/dictation-1-engine.md)
cmd/sweep/                 the local sweep: main's whole suite on a Mac after every merge, a launchd
                           agent (`make sweep-install`, docs/notes/local-sweep.md)
proto/codefoundry/v1/      *.proto — the API. buf-managed. Generated code is committed.
gen/go/                    generated Go (connect-go + protobuf-go)
gui/frontend/src/gen/      generated TS (protobuf-es + connect-es)
internal/
  daemon/                  bootstrap, listeners (UDS, loopback API, loopback pages), token file, lifecycle,
                           and the glue between stores (layout.go: thread and terminal events to
                           layout ops, §14); daemontest runs the whole of it for a test, and holds
                           the list of what each action changes (§10)
  wstunnel/                one Connect server stream over one WebSocket, replayed through
                           the loopback listener's bearer check and handlers
  presence/                whether the user is looking at the app (GUI clients' visibility
                           and focus), with ordered subscribers
  api/                     Connect service handlers. Thin. One file per service.
  bus/                     typed in-process event bus (generic pub/sub, bounded, non-blocking)
  command/                 command registry: name, arg schema, when-predicate, handler
  claudestream/            the stream-json / control protocol client (pure Go)
  layout/                  the window shell's model and every rule on it, pure: spaces, pane trees,
                           tabs, surface identity, placement, smart swap, a thread's remembered
                           tabs, drafts, the first-load import (§14)
  store/
    terminal/              PTY + libghostty-vt actor per terminal; output tee; snapshots
    layout/                the layout's one writer: SQLite rows, snapshot, events (§14)
    thread/                threads: claude -p over stream-json, items, naming, status, resume
    project/               registered projects, worktrees, git status, FSEvents stream
    gh/                    GitHub GraphQL/REST polling over HTTP (token via gh), PR/CI cache
    operation/             what gitops and desktop share: one journal of operations (ids, history,
                           events), an executor per store, the process runner
    gitops/                git operations, one at a time per checkout: fetch, pull, push, and the
                           jobs others do in a checkout's turn (Do)
    desktop/               opens folders, files and URLs in other apps (editor, Finder, browser),
                           on workers of its own; installed editors and their icons
    clone/                 gh repo clone into the projects dir with streamed output, then register
    newproject/            new projects in the projects dir (git init, register); gh repo create to publish
    backdrop/              the user's backdrop images: copies named by content, selected through settings
    update/                release checks via gh (stable or tip channel), downloads and installs with the embedded installer
    workspace/             saved project sets with a managed dir for their instructions and
                           skills (docs/notes/workspaces-v2-2-workspaces.md)
    action/                per-project actions (named command lines) and their runs, in a
                           kind=action terminal or in the background with captured output
                           (docs/notes/actions-1-daemon.md)
    plugin/                plugins: discovery, consent, one actor per enabled plugin (stdio
                           JSON-RPC), plugin.<name>.* commands, Keychain secrets, surfaces,
                           predicates, session environment (§10)
    ember/                 Ember, the resident agent: its home (SOUL.md, MEMORY.md, seed/),
                           epochs (consolidation by a one-shot claude -p, then a reseed), the
                           task board, its workers' models (docs/notes/ember-2-store.md)
    notification/          the bell's notifications: one per source and key, show_at and snooze
                           on the wall clock, dismiss, withdraw, act, seen since arrival
                           (docs/notes/notifications-1-store.md, notification-seen.md)
    memory/                the app memory: the user's standing preferences (<home>/memory/,
                           one file per entry with provenance, and MEMORY.md), appended to
                           every thread's system prompt at spawn
    dictation/             voice dictation: the Whisper model (<home>/dictation/models,
                           resumed download, sha256-pinned) and the small clean-up model that
                           follows it by itself, the code-foundry-dictate engine
                           process (stdio JSON), one session at a time, the model kept loaded
                           (docs/notes/dictation-2-daemon.md)
    search/                the search dialog's history and Agent search's hidden runs
                           (claude over stream-json, not threads), quote-verified hits, Promote
                           (docs/notes/search-5-agent-daemon.md)
    page/                  who owns each HTML page file (the thread that last showed or wrote it), the
                           user's answers for pages no thread owns, and their storage
                           (docs/notes/page-ownership-daemon.md)
    settings/              $CONFIG/settings.toml: schema, validation, reload on hand edits
    skill/                 the Skills marketplace: Claude Code's marketplaces, installs (§10)
    usertheme/             the user's theme files in <home>/themes (§13)
  workflow/pr/             creating and opening a branch's pull request: one gitops job each, which
                           also asks GitHub (gh, the gh store's cache) and desktop. A push counts
                           whatever follows; an unclear creation is looked up, never repeated
  capability/              scoped bearer tokens (Agent search's run): the RPCs and commands a
                           scope allows, issue/revoke/expiry; the loopback auth and the
                           command handler check them
  childproc/               a child process in its own group with owned pipes (Claude, plugins), and
                           the ledger of the children that run, which the daemon after one that
                           died stops (docs/notes/r2-orphans.md)
  dictate/                 the dictation engine's protocol, phrase segmentation and output
                           filters, and the steps a phrase's text goes through (spoken*.go;
                           docs/notes/dictation-spoken-text.md), pure Go; dictate/whisper is
                           the cgo model actor. dictate/cleanup turns the clean-up model's
                           labels into text, pure Go; cleanup/coreml is its cgo actor
                           (docs/notes/dictation-cleanup-model.md)
  ripgrep/                 finds the shipped ripgrep (code-foundry-rg beside the daemon; PATH
                           only for a dev build) and checks it runs
                           (docs/notes/file-search-3-ripgrep.md)
  repolock/                the git commands of every store take turns where git does not make them:
                           the remote-tracking refs and .git/config, which linked worktrees share.
                           Checkout first (gitops' queue), repository second, one part at a time
                           (Do); the project store's fetches on a timer give way to the rest (DoBackground)
  procscan/                the user's processes by working directory (sysctl + lsof), and
                           stopping process groups: what a thread left running in its worktree,
                           what a dead daemon left running
  db/                      SQLite (modernc.org/sqlite, WAL) + migrations; refuses a database
                           migrated by a newer build (db.ErrNewerSchema)
  termsave/                each shell's last folder and foreground command (terminal_restore), for
                           its restore after a daemon restart (docs/notes/terminal-restore.md)
  client/                  Go client for the daemon API, used by CLI and the Wails host
  paths/                   XDG-ish paths: config dir, socket, token, db, logs, worktrees, projects
  settingvalue/            a setting's value in its forms: as it travels, as it is typed, as JSON
  guide/                   the agent guide and the skills' references, rendered from commands and settings
  skills/                  the Claude Code skills written for every thread at daemon start
                           (the entry skill, orchestrate, help, plugin, pages), and Ember's own (ember)
  pageop/                  the page operations' providers, one file per operation (§10)
  pluginscaffold/          `plugin new`: a plugin repository from the minimal example (§10)
  fsx/                     the home-directory boundary, directory completion, file reads and writes,
                           file search's candidates and the ignored files include patterns add
  fuzzy/                   path ranking for `@` completion and the file finder (pure)
  textsearch/              text search (SearchText): ripgrep over exactly file search's files, in
                           ordered chunks, caps and code-point ranges (docs/notes/file-search-4-text-rpc.md)
  logfile/                 a size-capped log file with one rotation (daemon and plugin logs)
  model/                   the one list of Claude models the app offers
  pricing/                 Claude API token prices for the usage figures
  termlabel/               the label contract on terminals (kind, owner, free shells, the quick slot)
  tcc/                     which process macOS's privacy checks (TCC) treat as responsible
  version/                 the build version and provenance
  bridge/, pagelib/,       what HTML pages the model shows load from /cf/ and the preview
  preview/, proxyfetch/,   route, cf.fetch, and the daemon's view of the colour themes (§13)
  theme/
pluginsdk/                 the plugin SDK, its own module (stdlib only, Go 1.24): manifest, protocol,
                           Serve, Host, pageapi (the page operations), plugintest (§10); unstable/ is
                           what it shares with the app, outside its promise (§15)
plugins/                   example plugins, built by `make plugins`: hello (what a Go backend adds),
                           minimal (the plugin skill's template, embedded by embed.go),
                           reader (a page of code and Markdown files),
                           changes (a thread's live diff)
gui/
  main.go                  Wails v3 host (thin)
  frontend/                Vite + React 19 + TypeScript + Tailwind v4 + shadcn + Zustand
  build/                   Wails build assets; darwin Taskfile builds the bare GUI executable
scripts/                   install.sh (embedded in the binary), package.sh, release.sh,
                           next-version.sh, ghostty-vt.sh, whisper-cpp.sh, attest.sh, drive.sh, gui-drive.sh,
                           sweep-report.sh, sweep-retry.sh, sweep-green.sh, sweep/ (the sweep's
                           agents' briefs), go-test.sh, guide-eval/
docs/                      this file, GETTING-STARTED.md and THEMES.md (embedded by embed.go,
                           package docs, for the help skill), notes/ (decisions and gotchas, a note per step)
```

Module path: `github.com/alexwaumann/code-foundry`.

## 4. Protocol

Protobuf schemas under `proto/`, compiled with `buf`. Server is `connect-go`; the browser
client is `@connectrpc/connect-web`; the Go client is `connect-go`. Both speak binary protobuf:
Connect-Web defaults to JSON, so `api/endpoint.ts` asks for binary (`?json=1` in a development
build reads the traffic as JSON; `docs/notes/binary-transport.md`).

Transport:

| Client | Transport | Auth |
|---|---|---|
| CLI, Wails host | Unix socket `$CONFIG/daemon.sock` | filesystem permissions (0600) |
| Frontend, unary calls | `http://127.0.0.1:<random port>` | bearer token from `$CONFIG/daemon.token` (0600) |
| Frontend, every stream (the dictation overlay's too) | `ws://127.0.0.1:<same port>/stream/<procedure>`, one WebSocket per stream through `api/wsFetch.ts`, with no fallback to fetch, never on the Unix socket or the pages listener (`internal/wstunnel`, `docs/notes/ws-tunnel.md`, `docs/notes/ws-transport.md`). A daemon from before the tunnel opens the update dialog (`TUNNEL_SINCE`, `lib/update.ts`) | `allowedOrigin` before the upgrade, then the same bearer token in the first frame; the client counts what it has taken and the daemon stops 8 MiB ahead |
| CLI inside a thread | `CODE_FOUNDRY_ENDPOINT` (the loopback listener) | `CODE_FOUNDRY_TOKEN`, the thread's own token; both set in every thread's Claude env, never auto-starts a daemon |
| CLI inside a thread's action run | Unix socket | filesystem permissions, with the thread's `CODE_FOUNDRY_TOKEN` to say which thread asks |
| CLI inside Agent search's hidden run | `CODE_FOUNDRY_ENDPOINT` | `CODE_FOUNDRY_TOKEN` is a token scoped to that search (`internal/capability`): `thread.search`, `thread.read` and its own `search.report` only, revoked when the run ends (`docs/notes/search-5-agent-daemon.md`) |

**Who asks is read from the token** (`capability.Caller`), never from what the call says: the
daemon's own token is the app's window, a thread's token is that thread, and a call over the Unix
socket without one is the user's CLI. Only the window runs the commands and sets the arguments
that are marked internal (§7), and a message's or a stop's sender is the thread whose token came
with it (`docs/notes/internal-commands.md`).

Every Claude process also gets `CODE_FOUNDRY_THREAD=<its thread id>`, which the CLI sends
as its default `--context-thread`: an agent's `code-foundry terminal new` or `action run`
belongs to its own thread and opens as a tab linked to it, placed beside it, without taking
the user's focus (`docs/notes/actions-1-daemon.md`, `docs/notes/shell-6-lifecycle.md`). The daemon puts
the directory of `CODE_FOUNDRY_BIN` (the CLI it runs as) on the PATH of everything it
starts, so a thread finds `code-foundry` by name (`docs/notes/orch-small-fixes.md`).

The Unix socket and the loopback listener serve the same handlers. The port and token are
written by the daemon on start; the Wails host reads them and injects them into the page
before load. A third listener, the pages listener, serves no API at all (§13).

Services (v1):

* `ThreadService`, the lifecycle — Create, Fork (all of a conversation, or up to and
  including a finished turn: `at`, `docs/notes/fork-from-turn.md`), List, Get, Rename, Remove (keeps a
  24 h in-memory tombstone: Get is NOT_FOUND with a `RemovedThread` detail, Wait answers
  `removed`, List adds them on `include_removed`, subscribers get a `removed` wake;
  `docs/notes/removed-thread-signal.md`), RunIn, Move,
  Pin (the user's pin, persisted; `docs/notes/workspaces-4-sidebar.md`), Archive (close,
  remove the thread's shells, unpin, stamp `archived_at`; pin and send
  unarchive; `docs/notes/archive-threads-1-daemon.md`), Snooze (unarchive and set
  `snoozed_until`, nothing else: the process, a turn, the shells and the pin are left as
  they are, `docs/notes/snooze-without-teardown.md`; the store wakes it on the wall
  clock into NEEDS_ATTENTION "snooze ended", on the runner when it runs at its prompt;
  `docs/notes/snooze-threads-1-daemon.md`;
  both are the user's to undo: another thread's message or a wake leaves a snooze held
  while the thread works, and a thread may message, unarchive, pin or unsnooze only a
  thread it created, by the creator chain (`holds.go`,
  `docs/notes/snooze-holds-archive-refuses.md`);
  with `save` the same with no wake time, `saved_at` instead of `snoozed_until`;
  `docs/notes/save-for-later-1-daemon.md`), Wait (block until a thread settles, by default: idle or needs attention, a pending prompt included; or until it is idle, needs attention, has an error or is disconnected; `thread.wait`, `docs/notes/agents-1-wait-events.md`, `docs/notes/thread-wait-settled.md`), Label, Report and SetBudget (agent metadata: labels, a report, a spending limit whose budget stop interrupts Claude into NEEDS_ATTENTION "budget reached"; with Create's created_by and brief, `docs/notes/agents-2-metadata.md`), Subscribe, Unsubscribe and ListSubscriptions (wake subscriptions: the daemon sends a thread a wake message, a user message with origin WAKE, when a target thread settles or meets another condition, or an action run finishes; persisted, edge-triggered from the thread store's commit and again on each new pending request, 60 per subscriber per hour; `thread.new --notify`; `docs/notes/agents-4-wake.md`, `docs/notes/wake-detail.md` for what a settled wake says; WatchThread carries the watched thread's list; StopWaiting removes its wakes and stops its background shells: `docs/notes/wait-list-daemon.md`), StageAttachment (images and PDFs a message refers to, as bytes or an absolute path the daemon reads; `docs/notes/pdf-attachments-1-daemon.md`, `docs/notes/attach-by-path.md`) and ReadAttachment (a staged file's bytes).
  Also RegenerateName (a new name from the last three turns, `docs/notes/regenerate-thread-name.md`),
  RetrySetup, CancelSetup and DiscardSetup (a background setup's ways out, §6), AddProject and
  RemoveProject (a thread's project set, `docs/notes/thread-project-set.md`), LinkPullRequest
  (a link by hand) and PullRequestOwner (the thread a copied link comes from;
  `docs/notes/pr-daemon-actions.md`, `docs/notes/pr-task-forward.md`), CheckPlacement (where a
  new thread would go, nothing made; `docs/notes/thread-info-facts.md`) and Ask (a created
  thread asks its creator, who gets a wake; `docs/notes/thread-ask.md`) and PassUp (a lead hands
  its worker's question to the user as a question on the lead; the answer goes to the worker
  and wakes the lead; `docs/notes/pass-up-question.md`).
  The daemon starts a thread's process when a message is sent and stops it once the
  thread has idled at its prompt past its prompt cache expiry
  (`docs/notes/thread-lifecycle.md`); the thread list reaches clients through
  EventService's thread list source. Create takes a project set (`project_ids`), can
  copy another thread's placement (`like_thread_id`, `new_branch`; a creating thread's
  is copied the same way) and answers collision hints; Checkouts lists a thread's
  checkouts (`docs/notes/workspaces-v2-1-threads.md`); SetWorkspace sets or clears a
  thread's workspace reference (`thread.workspace`, the GUI's Save as workspace:
  `docs/notes/workspaces-v2-3-composer.md`). Create can
  make the worktrees first (`new_worktree`), reference a workspace (`workspace_id`: its
  members are the set, its folder may be the cwd), or start without a project in the
  home directory (`no_project`; `docs/notes/no-project-1-daemon.md`; the GUI's "No
  project" picker row and composer: `docs/notes/no-project-2-gui.md`), sends the first prompt as
  the thread's first user message, and carries a permission mode (never
  bypassPermissions); see `docs/notes/new-thread-composer.md` and
  `docs/notes/workspaces-v2-2-workspaces.md`. Every thread runs headless (`claude -p` over
  stream-json, no terminal; the conversation is ThreadService items). The terminal
  thread mode (Claude's own interface in a PTY) was removed on 2026-10-12
  (`docs/notes/rendered-only.md`). A thread carries lifecycle `state` (starting,
  connected, closing, disconnected; the daemon's business, internal to clients: the GUI
  never shows it, `docs/notes/hide-connection-state.md`) and
  `status` (busy, idle, needs-attention; error when the process ended mid-turn or did
  not start) with `status_reason` and `status_changed_at`,
  persisted (`docs/notes/thread-status-persistence.md`).
* `ThreadService` — the conversation: ListItems, WatchThread (server stream: an items
  snapshot, then appended/updated items, text deltas and pending-request changes, all
  seq-ordered; an open WatchThread marks the thread's turns seen while a GUI window is
  visible and key, `docs/notes/alerts-foreground.md`),
  Send (also while busy; a stopped thread starts with the message), Respond (a permission request or AskUserQuestion: allow,
  allow for session, deny with a reason, answers), Interrupt, SetModel,
  SetPermissionMode, SetEffort (Claude has no live effort switch: the runner restarts
  the process with `--resume` and the new `--effort`, at once when idle, else when the
  running turn ends, `Thread.effort_pending` meanwhile; the thread stays connected; the
  new process gets the thread's allow-for-session grants again as `--allowedTools` /
  `--add-dir`; a stopped thread's model, mode and effort changes only go to its row), McpStatus and McpReconnect (the thread's MCP servers as Claude last
  reported them, checked at the start of every turn, kept and persisted while the thread
  is stopped; a refresh or reconnect starts a stopped thread without a prompt; WatchThread carries
  each check; `docs/notes/mcp-panel.md`), SlashCommands (the commands Claude reports in its
  initialize reply and `commands_changed` pushes, minus a daemon-side deny table, kept and
  persisted while the thread is stopped; the items snapshot and WatchThread carry them; Send refuses a message starting with
  a command the app replaces, such as `/clear`; `docs/notes/slash-commands-1-daemon.md`),
  BuiltinSlashCommands (Claude Code's own commands, for a composer whose thread has no list
  yet: read from a short-lived `claude --safe-mode --no-session-persistence` handshake the
  first time a composer asks, held in memory, and read again when a thread's handshake reports
  another Claude Code version; `internal/store/thread/builtincommands.go`),
  Compact (`/compact`), Restart (a running process again with `--resume`, to pick up what
  changed outside the conversation; `docs/notes/plugins-env-restart.md`), StopShell (one of
  the thread's background shells; `docs/notes/thread-servers.md`), ListPrompts (the user's
  earlier prompts; `docs/notes/prompt-history-1-daemon.md`), Search (§6) and AddNote (a
  `note` item, no turn). ShowHtml and ShowTheme serve the pages the model
  shows (§13).
  The items snapshot and WatchThread also carry the thread's subagent runs (`agents`: every
  Agent run, foreground, background and nested, in spawn order, with live status,
  activity and report; `docs/notes/agents-1-daemon.md`).
  See `docs/notes/rendered-threads-1-daemon.md`
  and `docs/notes/rendered-threads-3-interaction.md`.
* `ThreadService` — the primitives of the resident agent (`docs/notes/ember-1-primitives.md`).
  Reseed gives a thread a fresh Claude session with a seed: its next process starts a
  new conversation (no `--resume`) with a system prompt append and add-dirs that every
  later spawn passes, and the first message of that session starts with a prefix
  (`UserMessageItem.seed_prefix`); the items stay, `Thread.epoch` goes up, an idle
  process stops at once and a working one when its turn ends (`reseed_pending`).
  Resident threads (`Thread.kind` RESIDENT, `resident_name`) are the daemon's own agent
  threads, made only by the store's `EnsureResident`: no project, never auto-named,
  never archived, snoozed, removed or forked, left out of a filtered List unless
  `include_resident`, kept out of the user's lists by the GUI. Wake subscriptions also
  take a timer target (`target_at` once, `target_every` repeating; wall clock, persisted,
  one catch-up wake after a stop; `thread subscribe --at/--every`). Any subscription
  takes a note (`--note`, why: in a timer's wake header, every wake's JSON and the
  listings); a thread wake's JSON has the turn's `started_at` and `ran_for`
  (`docs/notes/ember-fixes-2-timers.md`).
* `EmberService` — WatchBoard (server stream: the whole board, then
  again on every change of a task, of Ember's state, of a task's worker thread or of its
  timers, and a heartbeat when quiet): Ember, the resident agent, and its task board,
  each task with its worker's derived status and report (`docs/notes/ember-2-store.md`),
  and its pending timers (`EmberBoard.timers`, followed through the thread store's
  `SubscriptionsChanged`). Read only: Ember and the CLI change the board
  with the `ember.*` commands. Settings turn Ember on, pick its models and guide its
  decisions and updates. The resident's delivery hook reads the current preferences
  beside its seed, including changes during a session (`docs/notes/ember-autonomy.md`). Its
  chat is its resident thread. Private `ember.request.*` commands group delivered user
  messages and top-level tasks across epochs. WatchBoard includes summaries, with
  the original message id and root task ids (`docs/notes/ember-requests.md`).
  `ember.recall` reads the same history, visible replies, answers and task results
  across epochs. Explicit edits and forgetting screen later automatic summaries
  (`docs/notes/ember-recall.md`). The `ember.memory.*` commands inspect and change its
  private entries in `residents/ember/MEMORY.md`. They travel only in the resident's
  seed (`docs/notes/ember-private-memory.md`). A thread Ember or a thread below it creates without a
  model runs on `ember.worker_models` (round robin) at `ember.worker_effort`
  (`CreateThreadRequest.model_defaulted`: the CLI's settings default counts as none).
* `TerminalService` — Create, List, Get, Attach (server stream: initial screen snapshot then
  live output chunks; cancelling it detaches), Write (input bytes), Resize, Kill, Remove,
  and Close (kill, wait for the exit, remove; shells, action runs and skill setups only).
* `ProjectService` — Register (a git repository, or any folder as a project without git;
  "~" expands, the path must be absolute; the Add Project dialog's Local folder tab calls
  it directly, the CLI through `project add <folder>`), InspectFolder (what Register would
  make of a folder: a repository, else the git repositories directly inside it; the Add
  Project dialog asks first and offers a folder of repos as a rooted workspace through
  the `project.add-workspace` command, which registers each repository and creates the
  workspace with the folder as its root; `docs/notes/workspaces-v2-6-scan.md`),
  Unregister, List, Get, CreateWorktree (optionally fetching the base first), RemoveWorktree,
  DeleteBranch (a branch no worktree has checked out, `-d` unless forced, origin's on
  request; `docs/notes/orch-cli-batch.md`), CleanupWorktrees (remove worktrees whose work is in origin/<default>: `merged_clean`,
  no thread (archived ones aside; any of its checkouts) or terminal on it; never deletes branches;
  each removed or kept worktree comes with its reason, which the confirmation lists;
  `force` also removes those kept only for uncommitted changes, which are marked so
  the command can ask first; a removal refused for uncommitted changes, here or in
  RemoveWorktree, carries an `UncommittedWork` detail; each worktree also carries `managed`,
  `landed` and its `cleanup_reason`, which the Projects page's "Worktrees without threads"
  reads instead of re-deriving git rules;
  `docs/notes/projects-polish-3.md`, `docs/notes/cleanup-eligibility.md`,
  `docs/notes/projects-redesign-2-leftovers.md`),
  Refresh (a status reconcile now), Rename (the display name only; nothing on disk), ListRefs,
  Watch, GetWorktreeDetail (the files changed against the base branch, Phase 3a),
  InitGit (`git init` and an empty first commit in a project without git;
  `docs/notes/add-project-2-nogit.md`), SearchGitHub and LookupGitHub (GraphQL through
  the gh store, for the Add Project dialog), Clone (server stream: `gh repo clone` into
  `<config home>/projects/<owner>/<repo>`, output lines, then the registered project;
  `docs/notes/add-project-3-dialog.md`), Create (a new project in
  `<config home>/projects/<name>`: git init, an empty first commit, register),
  ListPublishOwners (the viewer and their organizations with the visibilities each
  allows when GitHub says) and Publish (`gh repo create --source --remote origin --push`
  for a git project without origin; gh's error verbatim;
  `docs/notes/add-project-4-create.md`) and Delete (unregisters a project Create made and
  removes its folder, for a new project the dialog cancels).
  CompareWorktree lists what differs between any two of a checkout's merge base, working
  tree, index or a ref, GetWorktreeCompareFile reads one file's two sides on demand,
  ListCompareCommits lists the commits between them and GetCompareCommit one commit's
  message (`docs/notes/diff-commits.md`);
  refs and paths from callers never reach git as given (`docs/notes/diff-viewer-1.md`).
* `GhService` — GetViewer, GetDashboard, GetRepoActivity, GetBranchPullRequests (the
  viewer's PR dashboards, six months of stats (`docs/notes/gh-stats-six-months.md`),
  default-branch CI, the viewer's PRs on a branch), GetPullRequest (on demand). The daemon
  tracks the GitHub repositories of registered projects itself. Its events are
  EventService's `gh` source: data events go out only when data changed; `Polled` after every poll carries the
  freshness time. The pull request tab: GetPullRequestDetail (on demand, cached per PR,
  invalidated by the poll's fingerprints), ListReviewerCandidates, SetReviewRequest,
  RevertPullRequest (`docs/notes/gh-pr-detail.md`), MergePullRequest, SetPullRequestDraft,
  SetPullRequestAutoMerge, SetPullRequestCheckbox, SubmitPullRequestReview and
  AddPullRequestComment (what GitHub confirmed shows everywhere before the reply, §9 `gh`;
  GitHub's refusals relayed as FAILED_PRECONDITION; a review may name
  the head commit the reviewer was shown, which it is then of, and is refused once the pull
  request has another;
  `docs/notes/pr-review-submit-1-daemon.md`), and GetPullRequestDiff and GetPullRequestFile
  for its diff tab (§7).
* `GitOpsService` — Fetch, Pull, Push, CreatePullRequest, OpenPullRequest, OpenEditor,
  Reveal, OpenUrl. Git operations (`gitops`) run one at a time per checkout, the two pull
  request workflows (`workflow/pr`) among them; launches (`desktop`) never wait for them.
  Both stores record in one `operation.Journal`, so clients see one history and one event
  order. An operation that has done its work is shown as running, and keeps its checkout,
  until the project store has read what it changed (`Request.Settle`, `AfterOperation`) or 5
  seconds have passed (`gitops.SettleTimeout`), whether it worked or not: whoever sees a push finished
  sees the branch no longer ahead.
  The journal also keeps the last Git operation that ended in each of 100 checkouts,
  and a running one's output so far, whose growth is a topic of its own (`OutputChanged`): only
  the page reads `git.operations` and `git.operation.output` give those.
  A failed operation is a result (state FAILED, output), not an RPC error. The GUI reaches it only through
  the git.*, pr.*, worktree.open.editor, worktree.reveal and view.open.url commands, plus
  two direct reads: ListEditorApps and ListAppIcons (Finder's and the editors' icons,
  read from the installed bundles; `docs/notes/app-icons.md`).
* `CommandService` — List(context) → available commands with their arg schemas; Invoke.
  A command that asks first fails Invoke with a `ConfirmationRequired` detail; clients ask
  and invoke again with `confirmed`. A confirmed command may ask a second time with
  `args` to merge (removing a worktree would delete uncommitted work: `force`) and
  optionally the result that stands if the user declines; the GUI asks again, the CLI
  prompts again on a terminal, and `--yes` never answers it
  (`docs/notes/dirty-worktree-confirm.md`). A page or a plugin can say the same yes up
  front (`yes` on the call, `confirm: yes` in `host/invoke`). `Registry.Invoke` is the one
  place that decides what it answers (`command.Yes`): not consent to run somebody's code
  (`Command.Consent`: a plugin installed or enabled), nothing for a caller that does not say
  who it is, and it logs each question it skipped with its caller.
* `UiService` — WatchIntents (server stream: focus thread, open palette, …); PublishTheme
  (the GUI's active theme and its resolved slots, §13) and GetTheme (the theme last
  published, for the dictation overlay's page); PublishThemeReport (the GUI's contrast
  report on a user theme, which `theme save` and `theme check` print); WatchShots and
  PublishShot (the app's host is the one capturer of `plugin surface --shot`'s PNGs,
  `internal/shot`; it holds WatchShots and answers one request at a time, `gui/shot.go`). Commands emit intents in-process (`command.BusEmitter`). Intents
  carry only what the layout does not hold: a ShowView for window state (the sheets,
  back and forward, thread info, full screen, the finds, a plugin surface's
  `panel.<kind>`), FocusThread and FocusTerminal (the keyboard into a prompt or a terminal
  once the layout has focused its tab). Tabs, panes and spaces are the layout's
  (`LayoutService`); the `view.open.*` verbs send no intent (`docs/notes/shell-22-retire-verbs.md`).
  `ui.presence` tells a thread's model whether the user is looking and whether a window
  shows its thread (`docs/notes/control-1-thread-scoped-views.md`). A Notify may carry a `link`
  ("settings:<page>"), a button on the toast (`docs/notes/memory-page.md`).
* `LayoutService` — Get, Apply, SetViewport, ImportLegacy: the window shell's spaces, pane
  trees and tabs, which the daemon holds so the CLI and a thread's model arrange the same
  layout a key press does (§14). Apply takes one `LayoutOp` (a case per op of
  `internal/layout`) and answers where it landed (space, pane, tab, placement rule, what
  closed, was kept or restored); every commit is a delta on EventService's `layout` source.
  SetViewport reports a window's pane area, which placement measures in. ImportLegacy
  brings a classic window's stored panels over once (§14).
* `EventService` — Watch: one server stream that multiplexes every store's events and UI
  intents (sources project, workspace, terminal, thread list, thread, gh, gitops, theme,
  settings, update, action, plugin, skill, memory, search, layout, notification, page, ui; the thread source carries threads' pending requests only, a
  snapshot then changes, never items; filterable). On connect it sends each source's snapshot in that order, then live events; a source that drops events for a
  slow client resends only its own snapshot. This is the GUI's only long-lived sync
  stream, and `code-foundry events --source …` reads the same one. Live events pass
  through one hub that numbers them (`Event.seq`, one daemon-wide sequence) and keeps
  the last 4096; `since_seq` resumes a stream without snapshots while they cover it
  (`code-foundry events --since`; `docs/notes/agents-1-wait-events.md`). A stream sends
  live events in `seq` order, intents included, and resends a source it lost events of
  before anything later, so the last `seq` a client applied is always safe to resume
  from. Every event
  carries the daemon's `epoch` (drawn at startup); a `since_epoch` of another daemon
  starts over with snapshots (`docs/notes/agents-5-cli.md`). The GUI opens it as
  `client_kind` GUI with a per-stream `client_id`, its visibility and focus, and updates
  them with SetClientState. The registry of GUI clients writes the daemon's presence
  (`internal/presence`: none, background or foreground, and attended when a window is
  visible and key), which any store can read and subscribe to: its kind paces the
  GitHub poll (`docs/notes/gh-poll-tiers.md`), attended decides whether an open thread
  view counts as seen (`docs/notes/alerts-foreground.md`).
* `SettingsService` — GetSchema, Get, Update over `$CONFIG/settings.toml` (TOML,
  hand-editable, reloaded on change). See `docs/notes/phase3b-settings.md`. ListBackdrops,
  ImportBackdrop, RemoveBackdrop and ReadBackdrop keep the user's backdrop images (copies in
  `$CONFIG/backdrops`, internal/store/backdrop) that `appearance.backdrop = custom` shows
  (`docs/notes/custom-backdrop.md`); Update refuses `custom` unless `appearance.backdrop_file`
  names one of them (`docs/notes/backdrop-custom-guard.md`).
* `UpdateService` — Get, Check, Download, Install, Relaunch, RequestRestart, Watch. The
  hourly release check on the `update.channel` setting's channel (stable: the newest full
  release; tip: the highest release, prereleases included; re-checked at once when the
  setting changes; `Newer` is the only install rule, so no switch offers a downgrade),
  download progress, and relaunch and restart requests. A check that finds a newer release
  downloads it at once (`docs/notes/update-auto-download.md`); Download (`app.update`) is
  the fallback by hand. A download only stages the release in `app.new`; the install on disk changes inside the restart, so a
  window reopened meanwhile still matches its daemon. Nothing restarts automatically.
  `app.restart` (the GUI's "Restart now"; confirmed, warning about busy threads) installs
  a downloaded update (two renames), publishes `restart_requested`, then the daemon exits
  like `daemon.restart`; GUI hosts relaunch once their Watch stream ends and the new
  window auto-starts the installed daemon. `app.relaunch` and `daemon.restart` restart
  the halves separately and install nothing. See `docs/notes/update-restart.md`,
  `docs/notes/update-download-then-install.md` and `docs/notes/release-channels.md`.
* `WorkspaceService` — List, Create, AddProject, RemoveProject, Rename, SetDefaultPrimary,
  SetRoot, Remove. A workspace is a saved set of projects (`members`, sorted ids), a
  `default_primary` (a member or `workspace`; a project named "workspace" wins over the
  keyword), an optional `root_path` (under home, never home itself nor inside a
  registered project; `root_missing` when it moved, which SetRoot repairs) and a managed
  dir, `<config home>/workspaces/<id>` (0700, repaired at start): a synthetic workspace
  keeps its CLAUDE.md, AGENTS.md and `.claude/skills` there; a rooted one holds links to
  its root's, re-checked at every spawn, and its files are read from the root itself.
  Names are NFC and never look like an id. The daemon drops unregistered projects from
  every workspace and refuses removing a synthetic one while a thread that is not
  archived runs in its managed dir; the workspace events source reads every folder again on connect. No
  branch, no worktrees. See `docs/notes/workspaces-v2-2-workspaces.md` and
  `docs/notes/workspaces-v2-fix-1-workspace.md`. The GUI gets workspaces from
  EventService's `workspace` source (a `workspaces` slice).
* `FilesystemService` — ListDirectories: completes a typed path prefix to directories
  under the user's home (is_git, registered, common completion), for the palette's
  `path` prompts and the Add Project dialog's Local folder tab. Every project path must resolve under home; `project.Register` enforces
  it too (`docs/notes/add-project-1-paths.md`). ListSkills (`.claude/skills` and
  `.claude/commands` of given checkouts, plus the user's) and SearchFiles (fuzzy match over
  a checkout's git-listed or walked files, cached ~5s) feed the composer's `/` and `@`
  completion (`docs/notes/composer-tags-1-daemon.md`; the GUI's tags and `/` card:
  `docs/notes/composer-tags-3-skills.md`; the `@` card: `docs/notes/composer-tags-4-files.md`).
  SearchFiles also lists the git-ignored files that include patterns name (the
  `files.include_ignored` setting plus each project's own, `ProjectService.SetIncludeIgnored`),
  marked `ignored`; SuggestIncludeIgnored helps add one (`docs/notes/file-search-1-includes.md`).
  The GUI edits both lists (Settings › General's list and a git project's Search section) and
  labels such rows `ignored` in cmd+P and the `@` card (`docs/notes/file-search-2-includes-gui.md`).
  SearchText streams the content matches of the same files (the shipped ripgrep over their
  paths; smart case, word, regex; stable order, capped; `docs/notes/file-search-4-text-rpc.md`),
  which the finder's Text mode shows (`file.find.text`, cmd+shift+P: matches by file, the file
  around the selected one, Enter at the line, ⌘⏎ an `@` file tag with its line;
  `docs/notes/file-search-5-text-mode.md`).
  ReadFile and WriteFile serve the file viewer: WriteFile replaces a file atomically
  anywhere under home except the config home outside its checkouts, and answers a file
  that changed since the read with a plain `conflict` field (`docs/notes/file-edit-1-daemon.md`).
  ReadFile and PreviewFile also read the temp folders (`/tmp`, `$TMPDIR`), where agents write; only
  they do, so a temp file has no editing and no bridge (`docs/notes/read-temp-files.md`).
  ReadFile's `tail` reads a text file's last MiB from a line start, and it reads no bytes of
  video or audio (`media`): StreamFile mints a media grant in the preview's table, and
  `GET /media/<grant>/<name>` on the API listener (outside the bearer check and CORS) streams
  the file with Range support, applying ReadFile's rules on every request and serving only
  media types (`docs/notes/file-previews-2-daemon.md`).
  The File tab's editor calls it directly; a draft lives only in the window's memory and only
  the window saves it: `file.save` is the window's own and refuses every caller that reaches the daemon
  (`docs/notes/file-edit-2-gui.md`). `view.open.file --edit` asks the user to edit a file: the
  verb refuses what the tab could not edit and writes the request into the File tab's params
  (`asker`, `askId`, `note`), nothing from inside the file reaches its answer, and the tab's
  Save and tell thread sends one ordinary message after the write
  (`docs/notes/file-edit-3-agent.md`, `docs/notes/shell-22-retire-verbs.md`).
* `ActionService` — List, Create, Update, Delete, Run, GetRun, WaitRun, StopRun, LastRun. Per-project
  actions (name unique per project ignoring case, command, icon, in terminal or in the
  background, run on worktree create, position; SQLite, cascading with the project) and
  their runs (in memory, 50 per project; a record of each run, 500 per project, persists
  for `action list` and LastRun, the action a thread's info card offers). A run belongs to a thread or a worktree like a
  shell, runs `$SHELL -lc <command>` there with `CODE_FOUNDRY_PROJECT_ROOT` and
  `CODE_FOUNDRY_WORKTREE`, in a `kind=action` terminal or as a background process whose
  last 64 KiB of output WaitRun returns, and `Output` a part of them (`RunOutput`, at most ten
  a second, says that there is more); StopRun ends one (`action.stop`, and an
  interrupted `action run --wait` of a background run). A new thread's worktree runs the
  project's on-worktree-create actions in the background, one after another, each stopped
  after 10 minutes; `run_finished` events carry every end
  (`docs/notes/actions-1-daemon.md`). The action.* commands are the CLI's surface.
* `PluginService` — List, Enable (with consent, else the text to consent to), Disable,
  Restart, Dev (link a folder and enable it), Reload, Logs, FollowLogs, ListSecrets,
  DeleteSecret, and the registry's Browse (`refresh` reads every registry again), Install, Update and
  Uninstall (`docs/notes/plugins-7-registry.md`). Frontend-only packages use WatchSurface
  for the page and WatchFrontendResources for all that the page watches. For executables
  the daemon speaks newline-delimited JSON-RPC 2.0 over stdio. Their manifest commands are
  `plugin.<name>.<command>` (§10; `docs/notes/plugins-1-core.md`; design in
  `docs/sketches/plugins/`).
  WatchSurface, GetSurface and Act serve plugin surfaces: an HTML page and the model, actions
  and requests that a backend publishes for it, per instance `<plugin>/<surface>/<scope>`, opened on the
  first watcher; each surface's `plugin.<name>.show.<surface>` command carries its
  availability (a when clause over host facts) in CommandService.List and opens a thread or
  pr surface as a tab linked to the thread, placed by the layout's rules (`--focus` moves the
  user's focus; `docs/notes/plugins-2-surfaces.md`, `shell-24a-import-moves.md`).
  Environment returns what plugins add to new threads
  (`session/setEnvironment`: env, PATH entries, `--add-dir`s, scoped by project; `plugin
  env`). A plugin follows the app by watching the declared operations (`pluginsdk.Watch`, on
  the same loop as a page's watch), never through EventService.
* `SkillService` — Search, Installed, Registries: the Skills
  marketplace, read only; its actions are the `skill.*` commands (§10;
  `docs/notes/skills-3-api.md`).
* `MemoryService` — Get (the whole memory with provenance and caps): the app
  memory, read only; its actions are the `memory.*` commands (`docs/notes/memory-dir.md`).
  The GUI shows it on Settings › Memory, fed by the EventService memory source
  (`docs/notes/memory-page.md`).
* `NotificationService` — List: the bell's notifications (what plugins and
  `notification.post` post; one per source and key, a dismissed key stays dismissed until
  its content changes, show_at and snooze held on the wall clock), read only; its actions
  are the `notification.*` commands, `notification.act` running an action through the verb
  its kind maps to. EventService's `notification` source carries the whole snapshot per
  change with the ids that arrived apart from those updated, since only an arrival toasts;
  the snapshot counts the shown time-sensitive ones for the dock badge and the shown unseen
  ones for the bell's corner badge (`notification.seen`, `docs/notes/notification-seen.md`). A notification
  naming a thread is withdrawn when the thread is removed
  (`internal/daemon/notification_threads.go`; `docs/notes/notifications-1-store.md`).
* `DictationService` — Watch (the whole state: on/off, the anywhere, hold key, hands-free and sounds
  settings, model and download, this Mac, the open session, mic denied, the host's
  Accessibility report, the window's composer target), Download, CancelDownload, RemoveModel, Start, Stop,
  Session (one session's levels, phrases and end), Audio (the Wails host's microphone
  client stream), MicDenied, Accessibility, Inputs (the host's input devices), ComposerTarget: voice dictation into the composers
  and, through the host's hold key, any app, transcribed on this Mac by the
  code-foundry-dictate engine the daemon runs (`docs/notes/dictation-2-daemon.md`,
  `docs/notes/dictate-anywhere.md`).
* `SearchService` — StartAgent, Watch (server stream: the entry, then its steps, hits,
  answer and end), WatchRecent, Stop, ListRecent, Get, OpenHit, MarkSeen, RecordFind, Forget,
  Clear, Promote, Report: the search dialog's history (the last 50 searches) and Agent
  search, a hidden claude -p run on the utility model that searches the user's threads with
  the CLI and reports quote-verified hits; Promote continues it as a thread
  (`docs/notes/search-5-agent-daemon.md`).
* The colour themes have no service of their own: EventService's `theme` source carries
  the curated catalog's ids and the user's theme files with their contents
  (`internal/theme`, `internal/store/usertheme`, files in `<config home>/themes`); the
  `theme.*` commands save, copy and delete, and the `appearance.theme_dark` /
  `theme_light` settings pick. The daemon derives no colour: the GUI resolves every
  theme's slots (`docs/notes/user-themes.md`, `docs/THEMES.md`).
* `HealthService` — Ping, Version.

Rules:

* Streams carry `bytes` payloads for terminal output. Never base64, never re-encode.
* Every message type is owned by the service that emits it. No shared "misc" proto.
* Breaking changes bump the package version. v1 is append-only once Phase 1 lands.

## 5. Terminal store

One actor per terminal:

```
PTY (creack/pty) ──reader goroutine──► tee ──► libghostty-vt (feed)
                                          └──► attached subscribers (bounded channels)
```

* The actor is the only goroutine that touches its vt instance. cgo is not thread-safe
  across goroutines without serialization; we serialize by construction.
* `Attach` sends a **snapshot** built by libghostty's VT formatter (scrollback, the screen
  with SGR attributes, cursor, modes, and the primary screen under an alternate one;
  `snapshot.go`), then live chunks. The snapshot is a byte sequence xterm.js can consume
  after a reset.
* Slow subscribers are dropped, not blocked. The PTY reader never stalls on a client.
* The terminal store is program-agnostic. It spawns argv/env/cwd. Shells are its only
  production use since threads run headless; its Observer and ScreenText hooks remain
  for a future program that wants them. `ScrollbackText` (scrollback + screen as plain
  text, from the emulator) serves plugin `terminal/read` with `scrollback`.
* `Text` is a bounded number of rows as plain text, read from the emulator at a cost that does
  not grow with the scrollback. `TextChanged`, at most ten a second for each terminal and always
  after the last change, says when to read again. Who follows a terminal that way is not
  attached, so it is never dropped and has no say in the size. `TerminalUpdated` and
  `TerminalRemoved` are two topics without an order between them: a reader takes them as
  a reason to ask the store, never as the terminal's state.
* The emulator answers terminal queries itself, color queries included: the GUI's published
  theme gives it default colors (`SetColors`), and xterm.js swallows the queries.
  A reply from the GUI would land after the emulator's own replies and could reach the
  shell as typed text (`docs/notes/terminal-color-replies.md`).
* Resize is driven by the attached GUI terminal; the daemon applies it to the PTY and vt.
  With no attachment, size is the last known size.
* Labels are opaque to the store; their contract lives in `internal/termlabel`: `kind`
  (`shell` on a shell `terminal.new` started, `action` on an action run in a terminal),
  `thread` (the owning thread), `project` and `worktree` (the owning worktree), and on
  action terminals `action`, `action.name` and `action.run`. `terminal.new`
  gives every shell an owner (thread, else worktree) and refuses a cwd outside every
  registered project. Two more cases: a **free shell** (`terminal.new-free`, cmd+shift+t:
  `kind=shell` and no owner, in the home directory; `termlabel.Free`, `IsFree`) and a
  thread's **quick terminal** (`slot=quick`, `terminal.new --quick`; one per thread, the
  command serialising the check and the start). `terminal.reset` starts a fresh shell in the
  owner's directory labelled `replaces=<old id>`, then closes the old one, so its tab can
  follow (`docs/notes/shell-5-terminal.md`). `SetLabels` changes a running terminal's labels
  without touching its process (the first-load import labels quick shells). The shell
  reaper (`internal/daemon/shells.go`) removes a shell when it exits or when its worktree,
  project or thread goes away (a free shell only when it exits), with a periodic sweep for
  dropped events (`docs/notes/bottom-panel-1-daemon.md`). An exited action terminal stays,
  its tab too (the user reads its output; closing the tab removes it), but goes with its
  owner like a shell (`docs/notes/actions-1-daemon.md`).
* Facts, for terminal tabs' names and the quick terminal's hint (`facts.go`, `proc.go`): the
  shell's live directory (`live_cwd`, `proc_info` on its main pid), the foreground job's
  command line (`foreground`, from the PTY's foreground group and `kern.procargs2`) and the
  last command that ended (`last_command`), sampled on the actor 200 ms after output and
  again 1 s and 4 s into a quiet spell, published with `TerminalUpdated`. No shell
  integration: an idle terminal costs nothing (`docs/notes/shell-5-terminal.md`).

## 6. Thread store

Owns the Claude processes. It uses the terminal store only to reap a thread's shells;
before it removes them for an archive or a removal it calls `Options.ShellsGoing` with the
reason, so the layout glue closes the thread's tabs first (§14). A snooze removes nothing.

* Spawns `claude -p` over stream-json in a worktree with the chosen
  model/effort/permission-mode flags through `internal/claudestream` and sends the first
  prompt as the first user message (with image blocks; see below). It records the Claude
  session id (from `~/.claude/projects/<slug>/*.jsonl`) so dead threads can be resumed
  with `claude --resume`.
* A thread has a **project set** (`project_ids`, sorted by id; persisted as a JSON column)
  and one **primary** (`project_id`/`worktree_path`: the cwd); a thread without a project
  has an empty set, runs in the home directory (`Options.Home`), pre-trusted like any cwd,
  and RunIn refuses it (`docs/notes/no-project-1-daemon.md`); Move takes it into one
  project or workspace, placed by Create's code, renamed from its conversation, through
  Claude's `set_cwd` (started in home to do it when stopped;
  `docs/notes/move-no-project-1-daemon.md`). The thread owns one
  **checkout** per member, by path (`checkout_paths`, the `checkouts` JSON column; the
  primary's is the cwd), and what a checkout has checked out (HEAD, detached, upstream
  ahead/behind, the operation in progress) is read from the project snapshot at that
  path, never from the row, so a checkout whose branch moved (`git switch`, a stacked
  branch) is the same checkout (`checkouts.go`, `docs/notes/thread-checkouts.md`).
  `branch` is the branch a worktree-mode thread was created for, a record: a checkout on
  another one is `moved`, and recreate checks it out again unless the cleanup that
  removed the worktree recorded another HEAD (`last_heads`). Create records the
  paths by the creation rule: in worktree mode (`created_worktree`) a git member's
  worktree made for the branch at the project store's `DefaultWorktreePath`, or one that
  exists for it (that path while it has the branch checked out, or a hand-made linked
  worktree on the branch; never the project's main checkout: while it has the branch
  checked out, making the thread's worktree is refused, naming the project, the branch and
  the checkout, since a second worktree on one branch makes a commit in one look reverted
  in the other; nor a worktree at that path switched to another branch, another thread's
  checkout now: refused too, naming its HEAD and thread); a plain folder is the folder; in
  checkout mode each member's own checkout. A member with none recorded (a row from
  before, filled at daemon start from that rule; a worktree missing then) is resolved by
  the same rule and recorded at its next start; a recorded checkout-mode one that is gone
  falls back to the member's own checkout, with a timeline note. Collision hints compare
  paths.
  `thread new` places a thread (`placement.go`): `--projects` gives the set,
  `--new-worktree` makes one new branch in every git member (in parallel, fetch first,
  pre-trusted, recorded as made; one failure removes what the others got and fails the
  Create naming the project; a named `--branch` only on origin is fetched and tracked;
  Creates at the same time share a named branch's worktrees under the per-(project,
  branch) lock and reserve an auto-named one, so the second gets `-2`), `--like` copies
  another thread's set, branch, primary, workspace reference, mode and checkouts (the
  same paths, whatever they have checked out; `--workspace` with it replaces only the
  reference), and a thread made by another (`created_by`) copies its
  creator's the same way unless `--project`/`--worktree` name a place outside its set
  (`--created-by=` opts out of both). A narrowed `--projects` with no git project drops
  worktree mode. Create reports what it did with the primary (`CreateThreadResponse`
  `made_worktree`, `existing_worktree`/`shared_with`, `worktree_mode_dropped`) for the
  CLI's summary (`docs/notes/workspaces-v2-fix-2-threads.md`).
  Every spawn (create, a start on send, fork) first makes missing worktree-mode worktrees
  again on the created-for branch and records unrecorded members (`ensureMembers`, beside
  `recreate.go`'s for the primary) and gives Claude `--add-dir` for every other member's
  checkout; a missing one is a spawn error. `workspace_id` is an
  optional reference to a workspace (`thread new --workspace`: its members are the set
  unless `--projects`, its default primary the cwd, `workspace` its folder): every spawn
  re-checks its managed dir, passes it as an `--add-dir` (not when the thread runs in it
  or the root) and appends its CLAUDE.md (else AGENTS.md, at most 32 KiB, read from the
  root of a rooted one) under "Workspace <name> instructions", unless the thread runs in
  the managed dir, the root or a folder inside the root, where Claude loads them itself
  (a rooted workspace whose root moved adds nothing; a spawn whose cwd is gone fails
  naming it, a workspace's managed dir is made again); that block follows the
  static line every thread gets pointing at the skills below and sending split-up,
  parallel or multi-branch work to the orchestrate skill rather than the Agent tool
  (`ThreadPrompt`; `docs/notes/agents-5-cli.md`, `docs/notes/agent-skills.md`,
  `docs/notes/orch-skill-v2.md`, `docs/notes/workspaces-v2-2-workspaces.md`). `ThreadService.Checkouts` (`thread checkouts`) lists a
  thread's checkouts; Create answers collision hints (a checkout another live thread has)
  that the CLI prints on stderr. An archive hands the thread to the daemon
  (`Options.Archived`), which removes each worktree-mode worktree the app made that is clean
  and that no other thread or terminal holds (`project.ArchivedVerdict`,
  `internal/daemon/cleanup_archived.go`; cleanups of one path run one at a time), never
  its branch (`docs/notes/workspaces-v2-1-threads.md`). A removal does the same with the
  removed thread (`Options.Removed`, after its row and tombstone; the abandoned sweep stays
  the backstop; `docs/notes/remove-cleans-worktrees.md`). Unregistering a project runs the
  same verdict first over every worktree the app made for it
  (`api.Project.WithBeforeUnregister`); a member whose project is no longer registered is
  left out of a start with one timeline note.
* **Skills**: at every start the daemon writes five Claude Code skills, `code-foundry`
  (the entry skill: what the app is, the one rule, which skill to read, and
  `daemon.capabilities` for what exists now; `docs/notes/control-4-capabilities.md`),
  `code-foundry-orchestrate` (delegating work to other threads), `code-foundry-help`
  (how-to questions about the app), `code-foundry-plugin` (building plugins, §10) and
  `code-foundry-pages` (HTML pages that call the app through `/cf/v1/bridge.js`, §13), to
  `<config home>/claude/.claude/skills` (`internal/skills`: static SKILL.md files
  embedded, references rendered from the registry and the settings schema through
  `internal/guide`, `docs/GETTING-STARTED.md` embedded by the `docs` package). Every spawn passes `<config home>/claude` as its first
  `--add-dir`, before the attachments dir, a workspace's managed dir, the other members' checkouts and grants
  (`docs/notes/agent-skills.md`). The entry skill's `reference/scopes.md` says where a standing rule goes:
  the app memory (every project), the workspace's folder that `thread checkouts` prints
  (`CLAUDE.md`, `.claude/skills/<name>/SKILL.md`: a set of projects; `ThreadPrompt` says
  so too) or a repo's own `CLAUDE.md`, and that a member's `CLAUDE.md` is read before
  editing there (only the primary's loads); the orchestrate skill's children inherit
  the creator's projects, workspace, branch and mode, narrowed per worker with
  `--projects` (`docs/notes/workspaces-v2-5-skills.md`). Every skill file carries a
  provenance line under its title (`version.Info.Provenance`: the build, and its source on GitHub at the release
  tag or commit), and the help skill sends internals questions to that source
  (`docs/notes/control-2-skill-provenance.md`).
* **App memory** (`internal/store/memory`): the user's standing preferences about the app
  and the model inside it, in `<config home>/memory/`: one markdown file per entry (its
  provenance in frontmatter: created, the thread that added it and its name then) and an
  index, `MEMORY.md`, written and never read (at most 40 entries, 4 KiB injected), written
  only by the daemon through `memory.*`. Every spawn reads the entries (`Options.Memory`) and, when there are any, appends
  them under one heading after the `ThreadPrompt` line and a workspace's instructions, before a thread's
  own append (`docs/notes/control-3-app-memory.md`, `docs/notes/memory-dir.md`).
* **Spawn extras** (`spawnextras.go`): what plugins contribute to every spawn through the
  same `claudeCommand` path, read from the plugin store by a function the daemon sets
  (`SetSpawnExtras`): their `--add-dir`s right after the skills dir (then attachments,
  the managed dir, the other members' checkouts, grants), their env after the daemon's, their PATH
  entries in front of PATH. A spawn may wait up to 2 s for a plugin still starting; the
  effort restart never waits and re-reads them. Naming and shells get none
  (`docs/notes/plugins-3-events-flags-env.md`).
* **Seen** (`seen.go`): `AddSeenHook` tells its hooks each moment the user sees a thread
  (a viewer opening while attended, or presence rising with the thread open, the
  acknowledge points of a finished turn).
  `ThreadService.RunIn` moves a thread to another of its checkouts (that member becomes
  the primary) with the control protocol's `set_cwd` once it is idle (`docs/notes/workspaces-2-launch.md`, superseded
  on the typing detail by `docs/notes/rendered-only.md`).
* **Status** (busy / idle / needs-attention) comes from the stream, never from a screen:
  busy from send to `result`, needs-attention while a `can_use_tool` or question is
  pending, finished until seen, error when the process exits mid-turn. The status is
  persisted: a stopped thread keeps the one it ended with (busy, or waiting on a request,
  becomes error "interrupted": nothing can answer it once the process is gone, after a
  daemon's crash as after its stop), across daemon restarts, until the next start replaces it
  (`docs/notes/thread-status-persistence.md`; its screen detector is gone).
* **Lifecycle** (`lifecycle.go`): a message to a stopped thread reserves it, writes the
  user item and resumes the conversation with the message as the first prompt (a failed
  start is an error item and status error); every 30 s the store stops threads idle at
  their prompt past their prompt cache expiry (nothing pending, unfinished, queued or
  running in the background; up at least 5 minutes), disconnect reason "idle"
  (`docs/notes/thread-lifecycle.md`). A start of a thread whose worktree the app made and
  a cleanup or `project.worktree.remove` removed makes it again first, at the same path, so
  `--resume` finds the transcript, on the branch it had when removed (recorded by the removal,
  while that branch exists) else the created-for one, and the thread's other worktree-mode worktrees
  too; user checkouts keep the refusal (`recreate.go`, `docs/notes/recreate-worktree.md`,
  `docs/notes/recreate-last-head.md`).
  A conversation whose transcript Claude Code deleted (its `cleanupPeriodDays`) cannot
  continue: the start is refused (`ErrTranscriptMissing`, FAILED_PRECONDITION, nothing
  written; Send, Fork and the MCP and slash command queries alike) and
  `Thread.transcript_missing` says so, checked at daemon start, when a process ends and on
  a refusal, never per snapshot; a reseed is the one way to start over, and a resident
  thread starts a new conversation as before (`transcriptmissing.go`,
  `docs/notes/transcript-deleted.md`). Such a thread is a red error row in Active whatever
  status it kept and never counts as needing the user (the Dock badge, the window title,
  Needs you, a space tab, the Needs you jump, an alert: the GUI's `isAttention`); Mark as
  unread refuses it.
* **The runner** (`runner.go`, `stream.go`): `internal/claudestream` speaks the control
  protocol (initialize handshake, `can_use_tool` routed to the store, interrupt,
  set_model, set_permission_mode, set_cwd for RunIn). The stream is projected into
  `thread_items` (user message, assistant text, thinking, tool call, permission request,
  question, turn end, error, compaction, command output): streaming items stay in memory
  and are written when complete, so a restart rehydrates them and a resumed process appends.
  Every turn ends with a turn end: when the process ended before Claude's result (a close,
  a crash, a daemon stop or a daemon that died), the daemon writes one itself, subtype
  `process_ended` (`turnclose.go`, `docs/notes/thread-fold-1-daemon.md`).
  A `note` item is the daemon's own line, not the stream's: a fork's items start as a
  copy of its parent's (never live: pending requests cancelled, running tools ended),
  then the note "Forked from <parent>" (`fork.go`, `docs/notes/fork-copies-history.md`).
  Transcript tailing (naming, usage, PR links, `/clear`) reads Claude's own JSONL beside
  the stream (`docs/notes/rendered-threads-1-daemon.md`). It watches files only (the
  transcript and open subagent runs' files), never a folder: kqueue opens an fd per entry of a
  watched folder; a transcript not there yet is found by the tick or at turn end
  (`docs/notes/transcript-fds.md`). Each turn end carries the turn's own cost
  (Claude reports running totals per process; a process's first turn is measured from
  what Claude restores on `--resume`, the resumed transcript's last `cost-state` record,
  read at spawn; unset when the totals do not fit) and the model that replied
  (`docs/notes/rendered-threads-4-optin.md`). Each result also records the thread's
  context size (the last top-level response's tokens) and when, persisted; the cache
  expiry is that plus the `threads.cache_ttl_seconds` setting, and the composer says
  when the next message re-reads a cold context
  (`docs/notes/rendered-threads-cold-cache.md`).
* **Create has two stages** (`setup.go`, `setup_run.go`, `docs/notes/instant-threads-1-daemon.md`).
  The fast one refuses what needs no slow work, with nothing made, then publishes the thread
  with its provisional name and its first message in the timeline. The setup stage names the
  branch while it fetches the bases, makes the worktrees and spawns, recording each step in
  `Thread.Setup` (`threads.setup`). A caller either waits for it (a failure removes the
  thread and what was made, and is the call's error) or passes `background_setup` (a failure
  stays on the thread, `setup failed`). While it runs the thread is STARTING with a
  reservation and busy "setting up"; in worktree mode it has no cwd and no checkouts.
  A background setup has its ways out (`setup_actions.go`,
  `docs/notes/instant-threads-2-actions.md`): `thread.setup.retry` goes on at the step that
  failed, `thread.setup.cancel` stops it and removes what it made (idle `setup cancelled`),
  `thread.setup.discard` undoes the send and gives back the draft. A message sent during it
  queues on the row behind the first prompt; one sent after it failed tries it again. All
  cleanup goes through `rollback`: only what was made, nothing another thread holds, never
  with force, and the project store undoes a `git worktree add` it killed. The GUI shows a
  setup as one timeline row under the first message and in the sidebar's status
  (`lib/threadSetup.ts`, `components/thread/SetupRow.tsx`, `docs/notes/instant-threads-3-gui.md`).
  The new-thread composer's send runs it in the background; the composer's Cancel, Try again and
  Edit are `stores/setupActions.ts` (`docs/notes/instant-threads-4-composer.md`).
* Auto-naming via an independent `claude -p` call producing a short natural title
  ("Fix the login redirect") and, for a new worktree or workspace, its branch in the same
  call, in the `projects.branch_naming` mode: `semantic` (default, `<type>/<slug>`, the
  type validated against feat, fix, chore, docs, ci, refactor, test, perf, build),
  `prefix` (`<prefix>/<slug>`) or `custom` (the model follows
  `projects.branch_instructions`; git checks the result). `thread new --branch` with a
  slash is the branch, without one the slug; an existing one is checked out. Taken
  generated branches get `-2`..`-9`; anything unusable is `cf/<thread id>`
  (`branchname.go`, `docs/notes/natural-thread-names.md`,
  `docs/notes/branch-naming-modes.md`). Until it answers, a thread with a first prompt
  has a provisional name, the prompt's first line or sentence cut to 48 characters
  (`name_provisional`, `provisional.go`); the title replaces it, a rename clears it, the
  branch never uses it (`docs/notes/provisional-names.md`). Once a thread whose worktree Create made has
  started, `Options.WorktreeCreated` hands the worktree to the daemon, which runs the
  project's on-worktree-create actions in the background (the thread store does not
  know about actions; `docs/notes/actions-1-daemon.md`).
* **Linked pull requests** come from Claude's own `pr-link` transcript records: every
  distinct URL in first-seen order, persisted in `thread_pull_requests`, backfilled from
  the transcript's history when a thread is resumed (`docs/notes/linked-prs.md`). A
  thread also has every link of the threads it created (`CreatedBy`, transitively, not
  forks): each new link is copied up the chain with its source and the direct child it
  came through (`docs/notes/linked-prs-children.md`). And it has every pull request whose
  head is a branch it works on (each of its checkouts' HEAD) in the
  project's GitHub repository: the daemon matches them against the GitHub store's cached
  lists (dashboards and branch lists, no new polling) and pushes them to the thread
  store as `branch` links (`docs/notes/linked-prs-branch.md`). A pull request opened
  with `pr.create` or `pr.revert` is linked to the thread that ran it as a `manual` link,
  like `thread.pr.link` (`docs/notes/pr-create-links-thread.md`).
* **Search** (`search*.go`, migration 0054): an FTS5 trigram index (contentless, one
  document per item id, so a fork's copies are indexed once) over the text that stays
  visible when a turn folds: user messages, assistant text, questions and their answers
  (a registry of extractors by item kind, `searchTexts`). Every item save writes its
  document in the same transaction; a trigger drops a document with the last row holding
  its id; threads from before the index are backfilled at startup in the background.
  `ThreadService.Search` (`thread.search`): smart case, all words, names only under three
  characters; the user's threads by default (the sidebar's, archived included), wider with
  `include`, or only what it leaves out with `only`; a hit goes to the oldest thread in scope holding the item; at most the
  5,000 most recently indexed matches are read (`docs/notes/search-3-index.md`).
* **Hidden children** (`sidebar.go`): a thread another thread created is its creator's to
  manage and is not shown in the sidebar while its creator exists (removed, not
  archived, shows it); nothing overrides that, and nothing is stored: `InSidebar` is the
  one rule, which the GUI derives from the thread list. Archiving or removing a thread
  first takes every thread below it along (`ArchiveCascade`, the `descendants-of` walk),
  and `ThreadFilter.archive_cascade_of` lists them for the command's confirmation
  (`docs/notes/hidden-children-1-daemon.md`, `docs/notes/no-sidebar-override-2-daemon.md`).
* **Token usage** is a pure fold over assistant records (each request once), per
  (model, tier, speed, UTC day), summed over the thread's sources: every transcript it
  used (`/clear` starts a new one) and every subagent run under them, followed from the
  transcripts' own Agent tool records. The total is persisted in `thread_usage`, each
  source in `thread_source_usage`, runs in `thread_agent_runs`; values are only ever
  replaced by complete folds (a resume rescans every source from byte zero). Removing a
  thread adds its buckets to `usage_retired`. Cost is priced at read time by
  `internal/pricing` (`docs/notes/session-usage.md`).
* **Subagent runs** are the same records, live: the stream's task frames give each run
  its lifecycle (running, done, failed; activity, Claude's counters, report or error; a
  SendMessage wake runs again in place), persisted with the run. A background run's
  Agent call stays running until the run ends, which adds a note item. Runs still
  running when their process ends fail: subagents run inside it
  (`docs/notes/agents-1-daemon.md`).
* **Processes** a thread leaves behind: Claude runs in its own process group, which the
  runner signals as the last step of every end of the process (after the graceful close
  or a crash). Claude Code puts each Bash call in a group of its own, so Archive and
  Remove also look for the orphans (parent launchd) whose working directory is in the
  thread's cwd and that started after the thread was made. They stop those orphans'
  process groups only when the cwd is a worktree Code Foundry made (under
  `Options.WorktreeRoot`); in a project's own checkout they only log them. Never for a
  cwd that is home or above it or that another live thread shares, never an app bundle
  (`strays.go`, `internal/procscan`, `docs/notes/ember-fixes-2-small.md`).
* **A daemon that dies** (SIGKILL, a crash) ends none of its children, and a Claude works on
  to the end of its turn. So each long-lived child (Claude, background action runs, plugins,
  dev builds, terminals' shells) has a small file in `<home>/children` while it runs: its pid
  and the kernel's start time (`childproc.Ledger`). The next daemon, holding the lock and
  before it opens a store, stops what those files still name exactly, as far as a clean stop
  would have: SIGTERM, SIGKILL after 2 s, 4 s in all at most (`docs/notes/r2-orphans.md`).
* Persists thread metadata in SQLite so the sidebar can show resumable threads after a
  daemon restart. v1 does not keep Claude processes alive across daemon restarts.

## 7. Command registry

Every user-facing action is a `command.Command`:

```go
type Command struct {
    Name    string            // "thread.rename"
    Title   string            // "Rename Thread"
    Args    []ArgSpec         // for CLI flags and palette prompts
    When    func(Context) bool // context-aware availability
    JSON    reflect.Type      // what --json prints (§15)
    Run     func(context.Context, Context, Args) (Result, error)
}
```

`Context` is what the caller is looking at: active thread, active project/worktree, active
view, and the workspace the active thread or composer references (`thread.run-in` is
offered for any thread, the daemon refusing one with no other checkout; the `thread.*` commands,
send/respond/interrupt/items/set-model/set-mode/set-effort/mcp/mcp-reconnect/commands/agents, are
offered whenever a thread is active). The GUI sends its context with `List` and `Invoke`;
the CLI passes an explicit context from flags or none. The palette, keybindings, and CLI subcommands are three front
doors to this one registry. Adding a feature means registering commands, not editing a
switch.

What is the app's own part of an action is marked `Internal`, on a command or on an `ArgSpec`:
`ForWindow` (a draft's bookkeeping, the composer's text with its tags, the neighbour as drawn),
`ForQuestion` (what a confirmation showed, which only the answer to it carries back, sealed) and
`ForSearch` (agent search's report). `List` gives it to nobody else, so help, completion, the
guide, the skills, `daemon.capabilities`, `cf.run` and the contract (§15) have none of it, and
`Invoke` refuses it from a CLI, a page or a plugin. The keybindings and the palette keep an
internal command that has a place in them (`docs/notes/internal-commands.md`).

Agents drive threads through the same registry (`docs/notes/agents-5-cli.md`): an arg
with an `IDKind` (thread, action run, subscription, terminal) takes a unique suffix of
the id, resolved by `Invoke` through the lister its domain registered; `thread.list`
chooses its threads with the read of the same name (`ThreadFilter`) and asks the daemon's
list (`ListThreadsRequest.filter`) only for the removed ones; `thread.new --key` is
idempotent (`thread_requests`); `thread.read` pages items both ways; `thread.send --wait` and
`thread.wait --after` wait for the turn after a message, and a plain `thread.wait` for
the turn after the thread's latest message (`docs/notes/send-ordinal-wait-after.md`). `code-foundry guide` (a local
verb, like `--help`) prints a Markdown guide for agents generated from `CommandService.List`
(`internal/guide`, which also renders the entry skill's `reference/commands.md`): the
conventions and the command index (verb and title per category; a registered verb is listed
unless `Command.NoIndex` marks it), and a topic per category that `code-foundry guide <topic>`
prints in full, `thread` with its own conventions (`docs/notes/guide-command-index.md`).
Inside a thread's Claude process `help` puts the common flags on one line; everywhere else it
prints the whole text.

Pull request commands: the pull request tab's actions (`pr.merge`, `pr.revert`,
`pr.review.request`, `pr.refresh`; docs/notes/gh-pr-detail.md; `pr.review`, `pr.comment`;
docs/notes/pr-review-submit-1-daemon.md, with the tab's Review menu in
docs/notes/pr-review-submit-2-gui.md) and the thread starters `pr.ask`,
`pr.explain`, `pr.fix.findings`, which pick or create a worktree and type a prompt built
from the pull request (docs/notes/pr-thread-commands.md). Its diff is a tab of its own
(kind `prdiff`), which the page's Diff button opens beside it; it is read-only and has no
commands: it reads `GhService.GetPullRequestDiff` and renders it in the Diff tab's viewer
(docs/notes/pr-diff-tab.md, docs/notes/pr-diff-button-menu.md).

The window shell's commands (§14) are families in the same registry, so a key, the palette,
the CLI and a thread's model reach the same op:

| Family | Verbs | Does |
| --- | --- | --- |
| layout | `layout.get` (`--json`), `space.list`, `tab.list` | read the layout: spaces, splits with sizes, panes, tabs, each thread's space and remembered tabs |
| space | `space.new`, `.rename`, `.remove` (`--to` a space or `--archive` its threads; asks first), `.switch` (`--index n`), `.move` | the top bar's spaces |
| pane | `pane.focus` and `.focus.<left/down/up/right>`, `.move.<dir>` (swap), `.move` (beside, into, the outer edge, another space), `.split`, `.close`, `.resize`, `.fullscreen`, `.collapse` | panes; the GUI passes the drawn neighbour as `--to` |
| tab | `tab.focus`, `.move`, `.close`, `.close-others`, `.next`, `.previous`, `.rename`, `.auto-name` | tabs; `tab.close` on a thread's tab is `thread.close`; `tab.close-others` keeps one tab of its pane (one reopen entry; terminals among them ask) |
| thread | `thread.open` (its tab, with its remembered tabs), `thread.close` (from its space, never archived), `thread.space.move`, `thread.new --compose <tab>` | a thread's own tab |
| composer | `composer.new` (New thread in the shell), `composer.draft.start`, `.label`, `.clear`, `.discard`, `.open` | the composer tab and its drafts |
| view.open | `view.open.file`, `.page`, `.diff`, `.pr`, `.gallery`, `.mcp` (`--thread`, `--pane`, `--focus`); `view.thread-diff`; `view.pullrequests`, `view.projects` | open a surface as a tab placed by the rules |
| terminal | `terminal.open` (its tab, or focus on it), `terminal.new` (`--pane`, `--quick`), `.new-free`, `.quick` (`--open`, `--close`, `--height`), `.cycle`, `.reset`, `.rerun` | terminal tabs and the quick terminal |

A verb called from inside a thread (`Context.FromUser` false) gets no default from the
user's focus: it names its space, pane or tab, and runs with `KeepFocus`, so a tab it opens
waits behind the user's focused tab. Verbs that only move the focus (`space.switch`,
`pane.focus`, `view.thread-diff`, `terminal.cycle`, `pane.fullscreen`) refuse it without
`--focus` (`docs/notes/shell-4-commands.md`). `code-foundry guide layout` is their topic.

The default key table is the specification's (`docs/notes/shell-model.md`, Keys), pinned
by `TestShellKeyTable` in Go and `keys/shellKeys.test.ts` in the window; a chord is a
command's `Keybindings` or one of the window's view actions, and `shell/keyPresenters.ts`
says what each verb does in the window (`docs/notes/shell-20-cutover.md`):

| Key | Runs |
| --- | --- |
| cmd+n | `thread.new` (the shell's New thread: focuses the space's empty composer or opens one) |
| cmd+t / cmd+shift+t | `terminal.new` with the focused tab's thread / `terminal.new-free` |
| cmd+j / cmd+shift+j | `terminal.quick` (open and focus, focus, close) / `terminal.cycle` |
| cmd+shift+d / cmd+shift+i | `view.thread-diff` / `view.thread-info` |
| cmd+p / cmd+shift+p / cmd+k | `file.find` / `file.find.text` / the palette (view action) |
| cmd+w / cmd+shift+w | `tab.close` / `pane.close` (a surface with unsaved work asks first) |
| cmd+[ / cmd+] | `view.back` / `view.forward`: the focus history, across panes and spaces |
| cmd+shift+[ / cmd+shift+] | `tab.previous` / `tab.next` |
| ctrl+cmd+h j k l, arrows; with shift | `pane.focus.<dir>`; `pane.move.<dir>` (both do nothing in full screen) |
| ctrl+cmd+1…9 / cmd+1…9 | `space.switch --index n` / the nth thread of the sidebar (view actions) |
| cmd+shift+enter, escape | `pane.fullscreen`; escape leaves (a window listener) |
| cmd+shift+m | `pane.collapse`: the focused pane to a rail, or open again (nothing in full screen) |
| cmd+shift+n | `thread.needs.next`: the Needs-you popup of the next thread that waits (Ember first while it waits) |
| cmd+r / cmd+shift+r | `tab.rename` / `tab.auto-name` (a thread's tab renames or renames again the thread) |
| cmd+b | the sidebar (view action) |

Retired with the panels: cmd+shift+e, cmd+\ and cmd+alt+\; a stale override of a removed
verb in `settings.toml` is reported and dropped, never fatal.

Outside the shell's table, putting a thread away is one key (`docs/notes/put-away-chords.md`):
cmd+shift+a is `thread.archive` (it was the Needs-you view action until that became
`thread.needs.next` on cmd+shift+n), cmd+shift+s `thread.snooze.default` (the setting
`threads.default_snooze`), cmd+shift+u `thread.unread`. cmd+shift+b is
`thread.finished.next`: the unread thread whose status changed last, in any space, opened
as a sidebar row's click opens it (the next one when that is the focused thread; nothing
when none is), presented per window like `thread.needs.next`. A default given to a chord users could
already bind is marked `Command.KeybindingsYield`: a user's override on it keeps the chord and
the new command goes without it, reported on its row.

## 8. Frontend

* React 19, Vite, TypeScript strict, Tailwind v4, shadcn/ui, Zustand, `cmdk` for the palette.
* `@xterm/xterm` with `addon-webgl` (falls back to xterm's DOM renderer on context loss), `addon-fit`,
  `addon-web-links`, `addon-search`. Terminal rendering sits behind a small `TerminalRenderer` interface so
  a libghostty-vt-fed grid renderer can replace it later.
* State discipline: sliced Zustand stores, one per daemon service. Streams update slices;
  components subscribe to the narrowest selector. Lists are virtualized. No global
  re-render on daemon events.
* Streams: the GUI holds one `EventService.Watch` stream, one `ThreadService.WatchThread` per
  visible thread view (a thread's tab, the floating composer while it is expanded, the Needs-you
  popup; one stream when several show the same thread) and one
  `TerminalService.Attach` per visible terminal view (a terminal tab, a thread's quick terminal),
  each only while it is visible. These streams stop for an
  inactive tab, a pane folded to a rail (it mounts no body), a pane behind full screen
  (not mounted), another space's
  panes, and a quick terminal whose thread's tab is not active. The rest follow
  what is open: `PluginService.WatchSurface` per open plugin surface, one `PluginService.WatchFrontendResources`
  or `PageService.WatchArtifactResources` per page that watches anything, `EmberService.WatchBoard`
  while Ember is shown, the dictation streams below, `SearchService`'s `Watch` and `WatchRecent`
  while a search needs them, and `ProjectService.Clone` while the Add Project dialog clones a
  repository. Everything else is a unary call. Every stream is a WebSocket
  (`docs/notes/ws-transport.md`), which leaves WebKit's six HTTP/1.1 connections per origin to the
  unary calls, so nothing rations them. Being visible bounds them, and a plugin view draws each
  thread or terminal once, so its limits (32 and 16) bound what it can hold
  (`docs/notes/ws-remove-slots.md`).
* Dictation (`stores/dictation.ts`, `docs/notes/dictation-4-gui.md`): one shared
  `DictationService.Watch` only while `dictation.enabled` is on (composers hold it) or the
  settings section is on screen, and one `DictationService.Session` while a composer dictates. A phrase lands at the caret of the
  composer that pressed the mic (every composer: thread, new thread, Ember, a pull request
  tab's ask and review), tinted by a ProseMirror decoration, never a mark. The host's hold key
  drives the same session through `dictation.hold`, and the window tells the daemon whether
  a composer can take it (`ComposerTarget`).
* Stream liveness: the daemon sends a `StreamHeartbeat` on every long-lived stream the
  GUI holds after 5 s without other messages (`api.HeartbeatInterval`, mirrored by
  `api/stream.ts` `HEARTBEAT_MS`). A hung or stopped daemon keeps its sockets open and
  says nothing, so `runStream` reconnects an attempt that heartbeated and then went silent
  for three intervals (`StreamSilentError`), a thread shows "catching up…" while its Watch
  retries, and Events' `silent` flag names a socket that brings nothing while pings
  answer. Hiding or showing the window touches no stream. The post-snapshot flushes and
  the resync on show were for fetch in WKWebView, which held a stream's last bytes back,
  and went once every stream was on the tunnel (`docs/notes/ws-stall-workarounds.md`).
* A thread's tab is `components/thread`: a header (the branch chip, the thread info toggle,
  one three-dot menu with Open ▸ and Move to space ▸; `ThreadHeader.tsx`) over a virtualized
  work-log timeline built from the items' structure (`lib/threadTimeline.ts`; text deltas
  re-render only their row), turns that fold under their header the moment they finish (the
  latest too; the turns a thread's own workers start read as one card with the replies stacked
  under it, `lib/workerRuns.ts`, `docs/notes/worker-card.md`; the other lead threads it
  messages read as one line each and their messages to it as a From row, `lib/peerLines.ts`,
  `docs/notes/other-thread-lines.md`), inline diffs on `components/code` (@pierre/diffs, themed from the app's syntax
  colours by `lib/codeTheme.ts`; `docs/notes/file-viewer-2-code-foundation.md`),
  lowlight-highlighted markdown in the terminal palette, and the
  follow-up composer with a pending permission or question docked into it. Its items live
  in `stores/thread.ts`, fed only by that thread's `ThreadService.WatchThread` (snapshot, then
  seq-ordered events, batched per frame); the EventService `thread` source only carries
  pending requests. Sending, interrupting (the composer's button only; no keybinding),
  answering (`thread.respond`; every pending request docks, oldest first, answerable by
  click or 1/2/3) and the model / mode / effort pickers are the `thread.*` commands
  (`docs/notes/rendered-threads-2-gui.md`, `docs/notes/rendered-threads-3-interaction.md`).
  The follow-up composer's `/` card offers the running process's slash commands from the
  thread's log (Claude Code's own in a last "Claude Code" group, inserted as plain text),
  and while there are none (as in the new-thread composer) the ListSkills scan (the projects',
  the user's, the app's and the enabled plugins') followed by
  Claude Code's own commands from BuiltinSlashCommands (`docs/notes/slash-commands-2-gui.md`).
  Every fenced code block and Bash command has Copy; a shell block in Claude's reply also
  has Run in terminal, a new terminal tab linked to the thread through `terminal.new
  --run` (the daemon types the line once the shell has printed its prompt;
  `docs/notes/code-block-actions.md`). Text selected in one of Claude's answers can be
  cited into the composer with a comment: an amber `cf-cite://` chip whose body the draft
  keeps, sent as a self-contained `[Assistant quote](cf-cite://v1/…)` link the bubble
  reads back, painted over the answer with the CSS Custom Highlight API; GUI only, no
  command (`components/thread/cite`, `docs/notes/citations.md`). cmd+f (`thread.find`, with
  cmd+g / cmd+shift+g) opens a find bar over the card's column: matches counted from the
  items (messages, Claude's rendered text, answered questions), painted the same way where
  rows render, ticks along the scrollbar, a folded question opened and put back
  (`components/thread/find`, `docs/notes/search-2-thread-find.md`). With the keyboard in a
  terminal the same chords are `terminal.find` and its siblings: the same bar over the
  terminal, searching its scrollback, or only the screen in the alternate screen (vim, less)
  (`terminal/find.ts`, `docs/notes/terminal-find.md`). In a plugin's page and in an HTML page
  they are `page.find` and its siblings: the same bar over the page, which takes the keys before
  the page does. The page's side (`internal/preview/find.js`, which the app puts in front of
  `pageClient.js` and the daemon in front of `frame.js`) reads the
  drawn text, asks each list that draws some of its items for all of them (`view.onFind`), and
  matches, marks and scrolls there; the window hears only the count (`docs/notes/page-find.md`).
* Only visible views are watched or attached: one WatchThread per thread on screen
  (`stores/thread.ts` `startThreadWatch` counts its holders), one Attach per terminal
  view. Switching a pane's tab, folding a pane or switching space ends the old stream and
  opens the new one. Background
  threads cost nothing in the frontend. Watching is also how the daemon knows a thread
  is being looked at: while a thread has a WatchThread subscriber and a GUI window is
  visible and key (attended), finished turns count as seen (`docs/notes/alerts-foreground.md`).
* The window (`App.tsx`, `components/shell`; the specification is
  `docs/notes/shell-model.md`, what was built `docs/notes/shell-build.md`). The **top bar**
  (`TopBar.tsx`) spans the window above the sidebar, not aligned to it, and is its drag band:
  the traffic-light gutter, the app name, the sidebar toggle, the Needs-you control while the
  sidebar is collapsed, back and forward, the **space tabs** (`SpaceTabs.tsx`: a glyph drawn
  from the space's own tree, its name, how many of its threads need the user while Needs you
  lists only the current space, and, in either scope, a brighter name and a success-coloured
  dot while the space has unread threads (an unseen finished turn or a call that does not
  block, `lib/shellSections.ts` `isUnread`; the count takes the dot's place; never on the
  current tab); click, rename in
  place, drag to reorder, Remove space… through a dialog that moves or archives its threads)
  and "+", and at the right end the **bell** (`components/notifications`: the shown
  notifications' count, its list of cards whose buttons are the `notification.*` commands, and an
  arrival toast through `notify` while it is shut; fed by the event stream's notification source
  in `stores/notifications.ts`; `docs/notes/notifications-3-bell.md`). Under it, the sidebar and the current space's **pane grid** (`PaneGrid.tsx`):
  panes placed from the layout's tree, 12 px gutters that drag (`pane.resize`) and take the
  keyboard. A pane (`PaneView.tsx`) is its tab strip (`PaneTabStrip.tsx`: the tab is the
  title; tabs shorten, then go icon-only, `geometry/tabFit.ts`, with a tooltip only for a cut
  name; the status dot on a thread's icon, in its sidebar status colour; "+" at the end, `PanePlusMenu.tsx`, a menu of
  surfaces; collapse and full screen at the right), the quiet row under the strip that names a linked
  tab's thread and links back (`LinkedRow.tsx`), and the active tab's body. Only ready
  [frontend plugin documents](notes/preview-webview-cache.md) can stay mounted behind it.
  A space with no pane shows the composer (`EmptySpace.tsx`).
* The layout slice (`stores/layout.ts`) is the daemon's layout and nothing else: a snapshot
  then deltas by rev (a gap reads it again with `Get`), flattened into spaces, trees, panes,
  tabs and thread records that keep their object identity across commits, so a pane
  re-renders only when it changed. Only `focusTab` and `focusPane` apply before the daemon
  answers (an overlay until the commit at their rev); every other change is a layout verb
  (`shell/commands.ts`) and waits for its event (`docs/notes/shell-10-layout-slice.md`). What
  depends on the drawn frame is window state, never stored (`stores/shellView.ts`): the
  frame, rails, full screen, the floating composer, focus requests. The grid reports its box
  with `SetViewport` (`shell/viewport.ts`).
* Geometry (`shell/geometry`, pure; `docs/notes/shell-9-geometry.md`): `plainRects` equals
  the daemon's `Rects` to the px (shared fixtures); `frameRects` holds each pane at its
  minimum (480 × 400 whatever its tabs, 300 × 220 for a pane of terminals only; Go's
  `internal/layout/fit.go` has the same numbers); `treeFits` says whether a tree fits with no
  automatic fold, the daemon's `layout.Fits` (shared `fits.json`): an action that would add an
  open pane or raise a pane's minimum is offered only when the result fits, in the daemon's ops
  and placement and in the window's drag targets and "+" menu (`shell/drag/room.ts`;
  `docs/notes/shell-25f-sizes.md`); `rails.ts`
  folds the panes that cannot keep theirs into 36 px rails of tab icons (panes without a
  thread tab first, least recently focused first; never the focused pane or its thread's),
  computed per frame and never stored, so a larger window unfolds them; a pane the user
  collapsed (`pane.collapse`, its `collapsed` mark stored with the pane) is always a rail and
  never in that order (`docs/notes/shell-25d-collapse.md`); `neighbour` is the pane a direction
  key goes to. A divider stops at the minimums as drawn, starts from what is drawn, and its
  cursor says which ways it can still move (`shell/resize.ts`).
* Surfaces: a tab's body comes from the shell's surface registry (`shell/surfaces`): thread,
  compose, prs, projects, terminal, and the panel surfaces (file, diff, pullrequest, mcp,
  gallery, ember.board, `plugin.*`), which draw the `src/surfaces` specs inside a scroll
  box that is also the pane's focus root and dispatches the surface's own keys
  (`surfaces/panel.ts`). Kinds and identity are the daemon's table, ported once
  (`shell/identity.ts`, pinned to `internal/layout/testdata/kinds.json` and
  `identity.json`). Surfaces reach their tabs only through the **host seam** (`shell/host.ts`,
  `hostShell.ts`): `openTab` (a user's open takes the focus; `behind` keeps a new tab behind
  the editor in use), `setTabParams` and `retitleTab` (each update from the one before),
  `tabPlace` / `useTabPlace` (a thread's linked tabs in its space), `subscribeTabs`. Every
  `LayoutService.Apply` the window sends (the seam's, a tab's or pane's focus) goes one at a
  time in the order made (`stores/layout.ts` `applyLayout`), so one action's ops land in its
  order (`docs/notes/shell-25i-open-order.md`). A linked tab's body
  acts for its thread (`shell/panelKeyContext.ts`), an unlinked one for what the window has
  focused (`docs/notes/shell-8-host-seam.md`, `shell-gaps-b-surfaces.md`,
  `shell-gaps-c-identity.md`).
* Focus: the layout holds which pane and tab have the focus; the window moves the keyboard
  after it (`requestPaneFocus`: a thread's prompt, a composer, a page's `[data-focus-root]`).
  The selection bridge (`stores/selectionBridge.ts`) writes `ui.selection` from the current
  space's focused tab for code that reads one selection, and routes `select()` to
  `thread.open --focus`. The focus history (`stores/focusHistory.ts`: space, pane and tab per
  entry, per window, 100 kept) is cmd+[ and cmd+]. The command context's terminal is the
  focused terminal tab's or the quick terminal with the keyboard
  (`docs/notes/shell-gaps-a-focus.md`).
* Drag (`shell/drag`, `ShellDnd.tsx`): any tab, a pane by its strip's free space, a sidebar
  row. Hit-testing is geometry over the drawn frame (the grid's outer band, strips, a pane's
  edge bands and middle, a rail as one target, a space tab), and the preview replays the
  daemon's own tree edit and lays it out, so it is the rectangle that lands. A drop is one
  `tab.move` or `pane.move` (a row: `thread.open` with its place); on a space tab a
  thread's tab runs `thread.space.move`, and a pane `pane.move --space`, which moves it whole
  with its threads and their linked tabs (`docs/notes/shell-14-drag.md`,
  `shell-14b-outer-edge-size.md`, `shell-15-spaces.md`).
* Full screen (`shell/fullscreen.ts`, `pane.fullscreen`): the space's focused pane over the
  whole grid, the others unmounted; the top bar and the sidebar stay and the direction keys do
  nothing. Over a linked tab the thread's own composer floats (`FloatingComposer.tsx`): a pill
  that holds nothing, expanded by a click or ⌘L with the thread's WatchThread, its draft the
  thread's (`docs/notes/shell-19-rails-fullscreen.md`).
* Terminals (`docs/notes/shell-13-terminals.md`): a terminal tab (`TerminalTab.tsx`) is named
  by what runs (`lib/terminalName.ts`: a manual name, else the foreground command, else
  `<shell> · <folder>`) with an icon by program; when its thread is elsewhere the linked row
  says so with Reset; a tab a snooze restored shows the last command and Run again, never run
  by itself. The quick terminal (`QuickTerminal.tsx`) sits under a thread's conversation and
  composer, pushing them up while the composer and 120 px of conversation fit, else over the
  bottom of the pane.
* The first draw (`shell/legacyImport.ts`, `ShellNotice.tsx`): the window waits for the
  layout; while it says `legacy_imported` is false, it sends the classic window's stored
  `code-foundry.panel` and `code-foundry.bottom` values to `ImportLegacy` once and draws from
  the answer; a failure offers Try again and Open without them. A daemon with no layout
  opens the update dialog (`SHELL_SINCE`, `lib/update.ts`; `docs/notes/shell-20-cutover.md`).
* Sidebar (`components/sidebar/shell`; `docs/notes/shell-16-sidebar.md`): New thread, Pull
  Requests (with its review count), Projects and search, then **Needs you** (the user's own threads that wait on them: a permission, a
  question, a plan, a woken snooze; from every space or this one,
  `sidebar.needs_scope`, switched by one pill), **Active** (this space's pinned threads, its
  composer drafts, then errors and finished turns, then idle ones), and the collapsible footers
  Working, Snoozed and Archived (Archived lists every space's), scrolling on its own, with a
  status row at its foot. A thread row is three lines: the project and the status (the snooze
  and archive controls on hover), the title up to two lines, the branch with its pull request
  tag and counts, a bell and count among them for the shown notifications naming the thread, which
  the row's hover card lists with their buttons (`docs/notes/notifications-4-row-mark.md`). A click opens the thread's tab in the focused pane, or focuses it; a row
  drags into the grid or onto a space tab; its menu has Open ▸ (the thread's surfaces) and
  Move to space ▸. Cmd- and shift-click select several rows (Finder's rules; window state in
  `stores/sidebarSelection.ts`): a selected row's menu acts on all of them, each item one command
  given `ids`, and a selected row drags the whole selection; the Archived and Snoozed headers take
  a dragged row or selection (archive, save for later) (`docs/notes/sidebar-bulk-select.md`). A Needs-you row's hover card shows the whole ask (a permission's Allow and
  Deny once the request is known whole), its title opens a popup with the thread's
  conversation and today's ask card, and a pane too short for the card shows the ask as one
  line above the composer (`components/needs`, `docs/notes/shell-17-needs-you.md`). A thread
  with several open requests lists one line per request under its title, each with that
  request's card, and its popup steps between them (`docs/notes/needs-you-line-items.md`). A thread
  another thread created is hidden from every sidebar list, the keyboard order and the
  attention counts while its creator exists (no setting, no override; an orphan whose creator
  was removed is listed), one rule in `lib/inSidebar.ts`:
  `docs/notes/no-sidebar-override-1-gui.md`; nothing in the GUI shows whether a thread's
  Claude runs: its composer always sends, starting looks like working, a stopped thread
  reads as its status: `docs/notes/hide-connection-state.md`.
* A pull request is held once in the window (`stores/pullRequests.ts`), under its repository
  and number, and an answer replaces it only with a higher `revision`. The dashboard's and the
  branches' lists (`stores/gh.ts`) are keys in their order; a detail is what only a detail
  has. The Pull Requests page, the pull request tab, the sidebar's and the thread info card's
  rows, Go to Pull Request and the composer's `#` join them while they render, so a change
  shows in all of them in one commit, and only in the rows it is about. A copy that no list
  and no detail names is dropped. A detail also keeps what the pull request had of its head
  commit when it was read: after a push the lists have the new commit first, and until the
  detail is read again its view shows its own, which a merge or a review names.
* Pages are tabs, one of each per space (`view.pullrequests`, `view.projects`: the sidebar's
  rows and rail icons, a pane's "+", the palette; `docs/notes/sidebar-page-rows.md`):
  the Pull Requests page, and the Projects tab, whose location is in its params: an index of
  projects and workspaces by last activity that drills into a project's page (its checkouts
  table and details) or a workspace's page (`docs/notes/projects-redesign-1-index.md`); a
  workspace's page: its projects with where new threads start (Start here, Remove, Add
  project), its threads with each member's checkout for the thread's branch, its instructions
  file (View as a File tab, Write/Edit instructions starting or steering a thread in the
  workspace's folder), skills and folder, Open in Finder, Rename (in place) and Remove; a New
  workspace dialog: `docs/notes/workspaces-v2-4-projects-page.md`,
  `docs/notes/projects-redesign-3-workspace-page.md`.
* The composer is a tab: at most one empty composer per space (New thread focuses it or opens
  one in the focused pane); typing makes it a draft with its own identity, listed in the
  sidebar and kept with its text through a closed tab and a reload
  (`shell/composerDrafts.ts`); sending turns the tab into the thread's (`thread.new --compose`).
  It holds a project set picked in the heading (a workspace row selects its members and the
  reference, projects toggle), chips by project id, Work in, a Runs in picker for the primary
  (a project or the workspace's folder), collision hints under the chips, and "New thread on
  this branch" (`thread.new-like`) prefilled from a thread so only the prompt is typed:
  `docs/notes/workspaces-v2-3-composer.md`.
* The panel surfaces, each a tab placed beside its thread by the daemon's rules
  (`view.open.*`; `src/surfaces`, `docs/notes/side-panel.md` for their history): File (one
  file read from disk as code, rendered markdown or live HTML in a sandboxed frame served by
  the daemon on the grant's own origin (`internal/preview`,
  `docs/notes/html-preview-interactive.md`, `docs/notes/page-preview-serving.md`), or an image; opened from the Diff tab's Open file,
  path chips in Claude's markdown and file tool rows (`docs/notes/file-viewer-4-chips.md`) and
  the file finder, one tab per path; `docs/notes/file-viewer-3-tabs.md`), Diff (two sources of
  one checkout, file by file, with the file list as a rail or on top by the tab's width; one
  tab per thread and checkout, plus one per thread that frames it with `view.open.diff`'s
  `--title`, `--note`, `--path` or `--hide`, the checkout's staying the user's; `--hide` is the
  only way to reduce the controls, and the tab always offers them back;
  `docs/notes/diff-viewer-2.md`, `docs/notes/diff-viewer-3.md`), Pull request (one tab per pull
  request), whose menu starts threads about it through `pr.ask`, `pr.explain` and
  `pr.fix.findings`, MCP (the thread's MCP servers, one card each with status, error, tools
  and Reconnect; opened by the card's MCP row and `view.open.mcp`; `docs/notes/mcp-panel.md`)
  and Gallery (a set of images a thread shows, a grid that opens one over a filmstrip; only
  `view.open.gallery` opens it, one tab per title; `docs/notes/gallery-surface.md`). The
  Worktree, Workspace, Linked PRs, Usage, Agents and Threads surfaces are gone: the thread
  info card shows what they did (`docs/notes/thread-info-card.md`). A depth-1 subagent row
  or a strip name above the composer (background runs) shows that run read-only in the
  thread's tab in its place, the thread staying focused on its one WatchThread:
  `thread.agent.open`, back up by Escape or `thread.agent.up`;
  `docs/notes/subagent-view.md`.
* Every palette command is reachable without the mouse, and common ones also have buttons
  that invoke the same registry command. The palette lists the commands the daemon does not
  mark `NoPalette` (`Command.no_palette`): queries whose only output is a text toast,
  verbs for the model or the CLI to drive the app, Ember's task board, and verbs whose
  required arg is an opaque id a page offers on the right row;
  `internal/command/palette_test.go` keeps that list (`docs/notes/palette-no-palette.md`).
  Chords are listed only in the palette and the Keyboard Shortcuts overlay
  (`docs/notes/phase3-ui-buttons.md`), plus the hint on the sidebar's New thread button. The
  native app menu's Settings…, Thread and Help items run commands in the window through one
  host event and carry no key equivalents (`docs/notes/onboarding-1-entry-points.md`). The
  help overlay's first tab is the getting started guide, `docs/GETTING-STARTED.md` bundled at
  build time (and shipped to threads in the `code-foundry-help` skill); keep every label and
  chord it names in step with the app (`docs/notes/onboarding-2-guide.md`).
* Ember in the GUI (`docs/notes/ember-3-gui.md`): while `ember.enabled` is on and the
  resident thread exists, a pinned row above New thread (the flame glyph,
  `components/ember/Flame.tsx`, in its idle, thinking, working or attention state; "Ember"
  and a status line; the thread list's arrows reach it) opens Ember's chat as a tab in the
  focused pane. The chat is the resident thread's own WatchThread and timeline list (ThreadPane routes a
  resident `ember` thread to `components/ember/EmberPane.tsx`) with its own renderer
  (`components/ember/EmberTimeline.tsx`) and rows (`lib/ember.ts` `buildEmberRows`): a
  thread's turns, built with the thread's exported builders and drawn mostly by the
  thread's row views, with Ember's quirks on top (no wake rows, quiet wake turns hidden, a
  summary of the work on each turn's header, no Fork from here, restart lines;
  `docs/notes/ember-thread-parity.md`). No thread file knows of it;
  task links (`[Title](cf-task://t-…)`) render as pointer lines that open the Board
  surface (`surfaces/ember.ts`, a tab linked to Ember's thread) at the task. One shared
  `EmberService.WatchBoard` (`stores/ember.ts`) feeds the row, the chat header and the
  Board while any of them shows (inline for the row alone, core with the chat or the
  Board). cmd+shift+n (`thread.needs.next`) visits Ember first while it waits, then the Needs-you popups.
  The Dock gives Ember and its team one place according to `ember.interruptions`.
  The window title, Needs you, the space tabs' counts and marks and cmd+shift+b leave it out.
* Skills page (`docs/notes/skills-page-redesign.md`, over `docs/notes/skills-4-gui.md`):
  Settings → Skills is a GUI page (`components/settings/guiPages.ts`,
  `components/skill/settings`) on the shared catalog layout (`components/settings/catalog`)
  over `stores/skill.ts`, held open (`openSkillMarketplace`) while it shows. One virtualized
  list (`VirtualStack`) holds the installed rows, grouped Needs you (an update, setup to run
  or a missing folder), Enabled and Disabled, then the marketplace's: the installed groups
  filter in the client, the marketplace is the daemon's search (150 ms debounce, tier and
  kind chips, at most 200 hits). Registries is a dialog (`RegistriesDialog.tsx`). A row's
  switch enables or disables at once; Uninstall and Remove confirm in the page's dialog and
  answer the daemon's confirm for that call (`stores/skillConfirm.ts`). A GUI-only page lists
  its sections, and the settings search finds them by name (`searchGuiPages`): a hit opens
  the page at the section.

## 9. Project and GitHub stores

* `project`: registered projects and their worktrees. Shells out to `git` for worktree
  create/list/remove and status (branch, ahead/behind, dirty, conflicts, and the
  operation in progress, read from marker files in the admin dir without another git
  command; `docs/notes/worktree-op-state.md`). Every worktree the app makes goes to
  `<config home>/worktrees/<owner>/<repo>/<branch>` (`_local/<name>` without a GitHub
  origin); no setting or request field moves it (`docs/notes/drop-worktree-dir.md`).
  CreateWorktree resolves the new branch's start point in one place
  (`startpoint.go`): with `projects.base_from_origin` (every daemon caller passes it)
  no base or a bare branch name is origin's copy when origin has it, fetched first,
  unless the local branch is ahead of it (or diverged), then the local branch; off,
  the local default and the base as typed, not fetched (checking out a branch only
  origin has still fetches it; `docs/notes/base-from-origin.md`,
  `docs/notes/base-origin-rule.md`). CreateWorktree records each worktree it makes (`project_worktrees`: path, HEAD, time),
  and only a recorded one is `Managed` (cleanable); a `git worktree add` under the root
  is not. Cleanup keeps one made in the last 10 minutes with no commit since, and counts
  a branch whose rebased or squash-merged copy landed as merged (`Status.BaseMerged`, a
  memoized `git merge-tree`; `docs/notes/cleanup-eligibility.md`). One recursive FSEvents
  stream (cgo, confined to one goroutine) over the worktree root, every project
  directory, and any worktree outside both is routed by path to debounced status,
  base, and reconcile jobs (`docs/notes/fsevents-watcher.md`); one that cannot start is tried
  again within a minute, and then everything it missed is read. The stream is for what
  others do. What the app does itself it does not wait to be told of: after a fetch, pull or
  push (`AfterOperation`, `operated.go`) and a deleted branch the store reads what that moved,
  which is the checkout, the refs, the base and only those other checkouts whose counts are no
  longer those of the refs, and a file the app wrote is announced (`FileWritten`) and its
  checkout's status read. A live worktree's tree
  edits also feed a files job that publishes the changed, non-ignored paths once per
  tree window (`WorktreeFilesChanged`, not in the snapshot;
  `docs/notes/gh-events-2-worktree-files.md`). Workers write disjoint
  per-path snapshot pointers. The backstop poll (a reconcile: worktrees, metadata and
  the stream's paths re-read; plus each worktree's status once it is older than its
  tier's interval, so an event that is late, dropped or never sent leaves nothing stale
  past one interval; `docs/notes/project-watcher-tests.md`,
  `docs/notes/project-rescan-idle-poll.md`) and the background fetch run on a live tier
  (a worktree with a live thread, or a detail asked for in the last 10 minutes: its
  project reconciled every 5 min, fetched every 2 min, and that worktree's status
  polled every 5 min) or a slower idle tier (15 min for each, and for every worktree
  that is not active, even beside a live one). A checkout that a page watches
  (`FollowCheckout`, `followed.go`) is on the live tier without being live, so it is not pulled;
  with more than 50 of them, or 10 projects, the interval grows with their number up to the
  idle one. A merged pull request moves the base on the remote only, so the daemon then asks
  for the project's next fetch sooner (`FetchSoon`, `fetch_asked.go`; `daemon/merged_fetch.go`):
  at once for a merge made here, and a minute after the last fetch for one seen on GitHub that
  a checkout has the base or the branch of. The fetch loop does it as its own, so it gives way,
  pulls and is turned off like any other. Threads' edit-tool results and turn ends refresh
  their worktree's status directly, through daemon glue on the thread events
  (`docs/notes/git-activity-tiers.md`). After a live project's fetch, checkouts on
  its default branch that are only behind their upstream and not busy are
  fast-forwarded through gitops (`projects.auto_pull`; busy is daemon glue over the
  thread and action snapshots and gitops; `docs/notes/auto-pull.md`). A project may be a plain folder (`Project.Git`
  false): one synthetic checkout, no git commands; the stream (or the poll) notices a
  later `git init` (`docs/notes/add-project-2-nogit.md`). It is one implementation
  (`*project.Git`: one snapshot, watcher and cache) behind interfaces by what a caller may
  do: `Registry` (register, inspect, rename, unregister, include patterns, refresh, the
  snapshot), `GitReader` (refs, worktree detail, comparisons, commits; changes nothing),
  `GitChanges` (create and remove a worktree, delete a branch, init) and `GitStatusReader`
  (`gitstatus.go`): a project's checkouts from the same
  snapshot, each by path with a state (loading, cached, current, stale, unavailable),
  whether its upstream is gone and when a cached or stale status was read, plus
  `GitStatusChanged` on its own bus topic when to read again, with the path if only one
  checkout may differ. Pages get it as the page operations `git.worktrees` and, for one
  checkout, `git.worktree`. `CheckoutReader` (`compare_sides.go`) is for who draws a
  comparison and asks for the list and each side of a file apart: every side has a revision
  (a page's `etag`), its blob or the stat of the file on disk, so a reader finds out that the two are not of one
  comparison. `CheckoutRevision` (`checkout_revision.go`) moves when a comparison may have
  another result, from the last `git status` output, the stat of the files it names and the
  refs, without a git process; `CheckoutChanged` says when to ask. `Uncommitted` is the files
  of that same output. The list and the sides share the Diff tab's commands,
  checks and caches (`compare.go`). Pages get them as `git.changes`, `git.compare`
  and `git.file`, whose provider shares one running comparison between equal requests
  (`internal/pageop/flight.go`). `Log` and `Commit` (`commit_log.go`) are the commits between
  the same two sides in pages, and one whole, from the Commits section's reads; pages get them
  as `git.log` and `git.commit`, and the pickers' `ListRefs` as `git.refs`. Listing the refs is a git
  process, so a watch of them asks `RefsRevision` first, which looks at them on disk. A caller that needs a
  method or two declares them itself; only ProjectService has all of them
  (`api.ProjectStore`). Git does not know what uses a worktree: `CheckHold` and `Cleanup`
  (`cleanup.go`) ask that before they or their caller remove one.
* `gh`: GitHub GraphQL (and a little REST) sent in-process over one keep-alive HTTP
  client with the token from `gh auth token` (github.com only; see
  `docs/notes/gh-http-transport.md`). Scoped to the viewer: their PRs (authored, review
  requested, reviewed, recently merged), tracked repositories' default-branch CI, and
  their PRs on watched branches. One fingerprint request per poll interval; details only
  for what changed (`docs/notes/gh-viewer-polling.md`). Each pull request has one record
  (`pr_record.go`) with the fields that every list shows of it. Everything GitHub says goes
  into it, from the poll, the fast poll of what is on screen, a read or the answer to a
  write, by one rule for which of two answers is the newer, since a read can overlap with a
  poll. The dashboards, the project and branch lists and the details take these fields from
  it, so they agree whichever request brought the news. Only a detail whose commits and checks
  are of an older head than the record's keeps that head, with what belongs to it, and counts
  as old until it is read again: a merge or a review is guarded by the commits somebody was
  shown. A record's `revision` grows with each change to these fields and goes out with them,
  so a client can tell which of two answers is the newer whatever order they arrive in; a
  detail that is behind has none (0), which is older than any. Beside its own commit a detail has
  the record as it is (`FullPullRequest.Now`), both taken under one lock: pages get the two
  apart, as the `summary` and the `commit` of `pr.detail` (`pageop/pr_detail.go`). A list owns which pull requests
  it holds, and is kept a second time as the last poll left it (`pr_lists.go`): that is what
  the next poll compares with for `PullRequestChanged`, and what SQLite has. What GitHub
  confirmed of a write goes one way (`pr_confirm.go`), whether or not its caller still waits:
  into the record, the detail and the lists, then the events go out, then the reply. Nothing
  that GitHub answered from before the write takes it back: each write stays with the record
  by its own `updatedAt`, and since GitHub's searches trail a write by a minute or so, the
  record says which of them the pull request belongs in, as far as it can tell, until they
  agree (`pr_merged_overlay.go`). Meanwhile the poll asks for it by its id, to hear when
  somebody moves it on GitHub. A pull request that was just opened is in no search either, so
  whatever first reads one of the viewer's puts it in those lists and in its branch's the same
  way (`pr_opened.go`): the answer to a revert, the one read that `PullRequestOpened` makes
  after a `gh pr create` by the app or (from the transcript's link, `daemon/opened_prs.go`)
  by an agent, or a poll that found it on its branch. A `git push` that the app did not make
  shows in the checkout, which is level with its upstream at a new commit; the daemon tells
  the store (`daemon/pushed_heads.go`), which polls only if it knows an open pull request with
  another head (`HeadPushed`). `PullRequestLanded` says once that a pull request was merged,
  here or elsewhere. The open ones with the same base that somebody looks at then stay in the
  fast poll until GitHub has worked out again whether they can be merged (`pr_base_moved.go`);
  the others wait for the next thing that moves them. When an answer is missing or unreadable, the write may have
  been made: the detail is read again and the lists are polled soon. Results cached in
  SQLite so startup is instant and offline is tolerable. A pull request that somebody reads
  by itself (`PullRequestSummary`, `pr_follow.go`) is followed for five minutes after each
  read: the poll's request names it by its id if no list or branch has it, the fast poll takes
  it while its checks run, and `PullRequestUpdated` tells when its record changed.
  A request names at most a hundred. When more are followed they take turns, those first that
  a poll asked for longest ago, so each is asked for once in as many polls as all of them
  fill, and what a poll said of one holds until its next turn. A turn counts once GitHub
  answered, also without the pull request. The fast poll shares its few places the same way.
  `PullRequestChecks` follows it too, and asks GitHub for the checks only when the record's
  counts or head are others than those of the checks it holds. Pages watch them as
  `pr.get` and `pr.checks`. Each check has an `id` that is the same in every read (a check
  run's node id, a commit status's context), with GitHub's numbers of the check run and of its
  Actions run, all from the queries that read the checks; rows of the same name are in the
  order of their ids. The check runs of a head are one record (`pr_check_rows.go`)
  that every read of them lands in, the detail's too, and each answers from: the latest
  request's rows, how complete they are and why not, never a late answer about an older head
  once the new head's are there. A request whose answer came late answers with the rows that
  won over it, never its own, so neither a read nor a watch shows them going back; a checks
  read whose commit a push replaced meanwhile asks once more, for the new head's. A change
  of the rows, also with the same counts, is told to
  `pr.checks` and `pr.detail` alike. A watch of `pr.detail` reads it again each minute, as the app's
  own pull request tab does, and one request to GitHub serves all who read it in that minute.

## 10. Plugins

See the [plugin roadmap](PLUGIN-ROADMAP.md) for the public SDK requirements and the Pull Requests Preview evaluation.

Plugins contribute surfaces (tabs) through packaged pages or executables. Executables
can also add commands, notifications, a share of every new thread's environment, and
Claude threads and terminals of their own. Design: `docs/sketches/plugins/` (`DECISIONS.md` wins); what was
built: `docs/notes/plugins-1-core.md` through `plugins-14-flag-guidance.md`.

* **[Surfaces are pages](notes/plugin-ui-contract.md).** Every surface is an HTML document of the
  package. A backend sends models, actions and requests through `Host.UpdatePage`.
* **One version.** The manifest's required `protocol` (`pluginsdk.ProtocolVersion`, 2) says
  which Code Foundry a plugin was made for, the executable's handshake and a frontend-only
  package alike. A manifest without it or with another number is read leniently, far enough
  for its name, version and surfaces, and never refused as broken JSON; its record leaves out
  a command, surface or wake with a word this protocol has no value for
  (`Supported`, `internal/store/plugin/manifest.go`). The plugin stays installed with its data, secrets,
  settings, trust, switch, tabs and saved session environment, in state `incompatible`, and
  nothing of it starts, nor does its session environment reach a spawn: Enable and Restart refuse with the reason,
  Settings, `plugin list`, the bell and its open tabs say "<name> <version> was made for an
  older Code Foundry and needs an update" (or a newer one: update Code Foundry), with Update
  where the registry has a version made for this one. A view it provided (file, diff, pull
  request) falls back to the app's own. A registry version for an older protocol is not
  offered; one for a newer protocol is held like one whose `minHostVersion` is too new
  (`internal/store/plugin/incompatible.go`). Threads a plugin owns still open and run.
* **Trust.** A plugin is trusted or it is not. The user agrees once, before it first
  runs, to a question that says what is added, where it comes from and whether it runs
  programs (`plugin.ConsentText`). From then on it may use the whole public API: the
  executable's host calls (`internal/store/plugin/host.go`, `hostMethods`) and the page
  operations (`pluginsdk/pageapi`) have no per-plugin grants, and no update, rescan
  or change of runtime asks again. Consent belongs to the plugin's source: a package from
  elsewhere under the same name starts without it, and without the old one's secrets and
  data. Checks that remain are correctness: arguments, limits, ownership of threads and
  terminals, a mounted page's identity, a write's native gesture and a command's own
  confirmation. Page-only operations stay scoped to the mounted view.
* **Frontend only.** Omit `exec` and set each panel's `entry` under `ui/`. The
  daemon holds the assets in memory and serves scoped views with live event
  subscriptions. Each surface independently chooses its scope. A global tab
  works without an open thread. macOS hosts each document in its own WebKit
  view, with optional local React and design system modules. The app opens
  linked tabs in response to user gestures (`docs/notes/frontend-plugins.md`,
  `docs/notes/plugin-view-sdk.md`).
* **[Bundled packages](notes/plugin-bundles.md).** The app provides an immutable
  frontend-only catalog. Installation, consent, running pages and
  removal use the plugin store. `plugin copy` links an editable source tree
  under a new identity that starts off. The first package,
  [Pull Requests Preview](notes/pull-requests-preview.md), supplies a
  dashboard and a review page using only the public SDK. It starts disabled, and so do
  File Viewer (`plugins/bundled/file-viewer`), a viewer for File tabs with one module for
  each kind of file, and Diff Viewer (`plugins/bundled/diff-viewer`), one page for the Diff tabs
  of a checkout and of a pull request. What the two have in common is in both packages.
  [PR thread actions](notes/preview-threads.md) open a guarded window dialog.
  The host chooses available destinations, collects user input and checks
  the live page again before dispatching a command.
* **[Default views](notes/plugin-view-defaults.md).** Surfaces can offer
  the pull requests dashboard, a specific PR view, the file viewer, the Diff tab or a pull
  request's Diff tab. User settings select
  the content independently. The host owns tab identity, links and fallback
  to the original pages. Every installation uses the same page bridge. A role is one entry
  of `hostkit.ViewRoles` (`pluginsdk/unstable/hostkit`): its name, scope, setting and title, whether one page is given
  another target, and which members of its location a page may set. The manifest validation,
  the settings schema and the plugin skill read it, and `cmd/viewrolegen` (in `make mockgen`)
  writes it to `src/api/viewRoles.ts`. The next role with a scope that exists is an entry and a
  `DefaultView` where the view is drawn. A scope that takes a target is an entry of
  `targetScopes` (`internal/store/plugin/target.go`) and of the mock's (`mock/pluginPages.ts`).
* **File surfaces** (`internal/store/plugin/file_surface.go`, `components/files/FileView.tsx`).
  The frontend sends `file:<absolute path>` and the daemon derives the project and checkout.
  These and the tab's thread are part of the instance, so a page's context never changes
  under one instance key. When a project or a worktree comes or goes around an open file, its
  `WatchSurface` stream goes on with the instance that the file has then. `FileView` decides
  per tab: editing, a thread's request, HTML pages, folders and what cannot be read stay with
  `FileTab`, and with no plugin chosen nothing is asked of the plugin store. The line is not in
  the daemon's view: the window adds `location` from the tab's params to the page's snapshot,
  with a `seq` that every open at a line writes, so the same line again is news and no document
  is made for it. Values that a surface's pages share (`cf:view:shared`) are in the plugin's
  preference file beside each target's own. When it is full, the values of the targets saved
  longest ago go.
* **Diff pages** (`components/diff/DiffView.tsx`, `PrDiffTab.tsx`, `DiffFrame.tsx`). A Diff
  tab's target is the checkout, `worktree:<path>`, and a tab that a thread framed puts its
  thread and title before the path, since it is another tab and so another instance. The sides,
  the file, the chosen paths and what to leave out are the page's `location`
  (`surfaces/pageLocation.ts`), made in the window from the tab's params as a File tab's line
  is, so no change of them reaches the plugin store or makes a document. `seq` is written by
  every open at a file (`layout.SeqParam`) and stays when the tab is opened without one. The app
  keeps the tab's name and the band with the thread's note, above the page.
* **What a page sets of its tab** (`cfView.setLocation`, `plugin/locationWrites.ts`). The window
  takes the members that the role's `Keeps` names, checks each value, and puts them in the params
  of the tab whose target the page names, never of another. The page hears of it as its next
  `location`. One write of a tab is on its way at a time, and those made meanwhile are merged.
  A refused one changes nothing and is an error of the page. `diff.show` changes the same params
  from outside: `open_surface` with `merge` puts what a page names over the open tab's params in
  the layout engine (`internal/layout/merge.go`), so a page never hears of what it left out.
* **One document for several files** (`components/files/pageDocuments.ts`, `NativePage.tsx`,
  `plugin/PluginPageBody.tsx`). A new document costs a process and some hundred milliseconds,
  so the File tabs of one pane, surface and package session are a group, and so are the tabs of
  each role with `Reuse` (`file`, `diff`, `pr-diff`, `pr`). A role gains it
  only in a breaking release: a page written for one target at a time would show the old one under
  the new tab's name. A page names its tab with `cfView.setTitle`, a `cf:view:title` message
  that the window takes only from the current target of a tab of the app. The warm page cache
  (`shell/pageCache.ts`) keeps the last page left of a group, and the one before it goes: its
  tab leaves the document, hidden, and the tab that comes up takes it. If none does in two
  seconds it closes. React state is never passed on. Each target has a `PluginPageBody` of its
  own, and what stays with a document (the targets it has had, its tab menu) is in its
  `DocumentMemory`. Every message of a page names its instance, and the window refuses one that
  names another than the current one, except for a value to keep, which it stores for the target
  it names. Each such value has a number, and a snapshot says the last one that the window
  heard, so of two documents that have had a target the later write stays. The window covers a
  document it took until that says it has drawn the new target. If it does not answer, fails or
  stops on that target, the tab opens a new one before it shows a failure. An uncaught error, or
  a switch to the original, ends a document's use for others. The daemon is told nothing: the
  old target's stream ends, and with it its reads, watches and file addresses. What the host
  promises and what a page must do is in the plugin skill's `reference/views.md`, and
  `pageClient.js` keeps the page's side.
* **Reads behind another tab.** The window runs no read for a page that is not in view, unless it
  may work in the background. It gives the read back (`cf:view:held`), the client in the page keeps
  it in its line, and sends it once the window says that the tab is in view (`cf:view:resume`). The
  wait has no time limit, the same read asked again joins the one that waits, and a page that is
  released drops them all. Actions fail. A watch runs on for `pageCachePolicy.subscribeMs`, then
  stops and starts again with the tab. Installed pages (`PluginPageBody.tsx`) and trusted HTML
  files (`artifactResources.ts`) do the same.
* **Page operations** (`pluginsdk/pageapi`). Every read, action and navigation a page may
  ask for is declared once: its name, what it needs, its argument and result types, the
  limits of an argument and one line of documentation. `cmd/pageapigen` (in `make mockgen`)
  writes the SDK's types, with the Go types' comments, the bridge's and the mock's lists, and
  each result for the mock, which answers with the declared fields alone. A read's work is one provider file in
  `internal/pageop`, which registers itself: it normalizes the arguments, reads, and names
  the changes that make a running feed read again. It returns the declared result type, or
  with `OneShotMessage` and `WatchedMessage` one of the app's protobuf messages, whose
  fields a test holds to the declared ones. The plugin store knows no operation. It decodes
  the arguments, puts the thread of the page's tab among them, checks the listener, shares
  one read among equal watches, keeps only the newest value for a slow one, and cancels the
  read when the last one leaves (`provider.go`, `resources.go`). A read or a watch may select
  fields (`select`). That is no part of what is read: the feed holds the whole value, and
  `selection.go` copies each selection out of it, once for all watches with the same one, which
  hear of it only when it changed. The 2 MiB limit of a page's read is about what is selected; the
  feed itself holds up to 16 MiB. A read for the command line (`data.read`, and a command that
  prints its read's JSON) has neither limit: it goes through no page's window and nothing holds
  it, so `thread list` prints every thread it lists however long their reports are
  (`Manager.ReadData`). `readResource`, `watchResource`, `prefetchResource` and, for
  all the watches of a page, `PageWatches` are the one way in, whoever asks. A watch that is
  `unavailable`, or whose changes cannot be followed, tries again each minute while somebody
  watches, and a provider that panics fails that call alone. An action has a provider too:
  the app's command of the same name (`plugin.ByCommand`) or code of its own
  (`plugin.Action`). `action.go` is the one way to either, for a plugin's page and a trusted
  HTML file: it checks the declared limits, asks the user what the command or the provider
  asks (a page's yes up front answers the command's question, never the provider's), runs the action with the arguments the user was asked about, and gives the page the
  declared result and nothing else. `plugintest.CheckProviders` refuses a read or an action
  without a provider and a provider without one. What the host itself
  checks before it opens or copies a link for a page it asks the app's GitHub service
  (`Options.GitHub`). A merge, an auto-merge or a review from a page names the commit its
  user saw: the action declares `headSha` as required, and the commands refuse a page's
  call without one (`checkHeadSHA`). A plugin's page and a trusted HTML file get the same result,
  and a bundled plugin has no operation of its own (`private_door_test.go`). A trusted HTML
  file's events about threads, projects and workspaces carry what the reads answer. A page
  is told a failure's sentence and its code (`PageErrorText`); the log has the whole error.
* **What a watch shows when a read fails.** The feed has the last good value and the error apart
  (`ResourceSnapshot`), and every watch is sent the two as one pair, whenever it joined and
  whatever it selects, so no client has to remember or to judge. `ErrorCode.KeepsValue`
  (`pluginsdk/pageapi/errors.go`) is the one place that says which codes leave the value: those
  without an answer (`unavailable`, `failed`). After any other, such as `not-found`, which is also
  what lost access gives, it is gone and stays gone through later failures until a read succeeds. A
  selection over the limit loses its own value alone. The value goes with the feed when the last
  watch leaves. A message without a value says whether there is none to show (`cleared`) or the daemon
  does not know, because it has only just started: in the second case, and while the window
  itself says that the daemon is away, a page, the window and `data watch` keep what they had.
  A watch that ended or was refused shows nothing.
* **The same data without a page** (`data.go`). A plugin's backend reads and watches those
  resources with the SDK's `Read` and `Watch` (`data/read`, `data/watch`, `data/next`), and
  anybody at the command line with `data read` and `data watch` (`DataService.Watch`). They join
  the pages' feeds, so one more watcher costs nothing. The host sends a plugin a value only when
  it asks for the next one: the values that a slow plugin has not taken never pile up, which
  would look like a plugin that has stopped reading. An owner has a number of watches at a time
  (`resourceOwner.limit`): a page 1000, a plugin's process 128, the command line 64 for each
  thread. One more is refused with `too-many`. What lasts only as long as a page (`WhileOpen`) or is about its tab is refused
  (`Operation.CheckCaller`). `data watch` connects again after a daemon restart, and a plugin
  starts its watches again in `Init`, as its process ends with the daemon. Nothing here returns a
  token or a password, and a file that holds one is refused (`preview.Floor`). A setting that is to
  hold one is marked in the schema (`settings.Field.Secret`): the reads say only whether it is set.
  Of what plugins add to the environment they give the names. A source that can change many times
  a second goes through `plugin.Paced`, which makes the feed read at most that often and once
  more after the last change. A provider may keep the agents of threads out at the command line
  (`plugin.ThreadGuard`), as the `ember` verbs do: what the user says to Ember is for the user and
  Ember's own thread. A page and a plugin's backend are never asked.
* **The user's own data** (`ember.*`, `memory.get`, `search.*`, `dictation.*`). The stores answer,
  never a window: Ember's board is kept up to date by its store, whatever the app shows, and only
  the frontend loads it lazily. What moves with every step of a thread or a search is put together
  to ten values a second at most (`calm`). The dictation store keeps the last session's phrases,
  up to 500, for who starts to watch in the middle; neither the sound nor its level is data.
* **Finding files** (`file.match`, `file.match.text`, `file.infer` and the like) uses the app's
  own index and ripgrep (`pageop.Finder`) with `fsx.Reader.Hidden` on each source. The index and
  the text search leave a refused file out before they rank and count, so not even a `more`
  tells of one. The reads are not called `file.find`: that name, and `file.search`, are the
  commands Go to File and Find in File, and a command and an operation that share a name are
  the same thing. A text search has 12 seconds of its own, and it ends with the read that asked.
* **What a view shows is public, whatever it is a view of.** Anyone can build one that is as good as
  the app's own. `internal/pageop/coverage_list_test.go` names each rpc, bus topic and read-only
  command with the resource that gives the same, or with why it has none: a secret, the state of
  the windows, plumbing, or that only one dialog of the app needs it and no view could want it
  (`noView`). That last one is the exception: a public read is a promise for all of 1.x, and what
  only the app asks for needs none (`docs/notes/unpublished-reads.md`). A new one fails the test until it is there. Whoever adds a
  resource also adds a call of it to `watched` (`TestEveryResourceIsWatched`, next).
* **Every action is checked against every resource** (`internal/daemon/daemontest`). `TestActions`
  starts the whole daemon on scratch homes and repositories with a stand-in `claude`, and runs one
  story of actions after the other as a page does. `TestPullRequestActions` (`internal/store/gh`)
  does the same with the fake GitHub. A page watches all that can be watched about what the
  actions work on. After each action, every value that the page has must be what a new read gives,
  also once the work after the reply is over. What came only after the promise would have resolved
  has to be listed as such.
  * *Who adds an action*, as a command or in `pluginsdk/pageapi`, adds an entry to a story in
    `actions.go`: its arguments, and the resources that it `Changes` by the time it replies and
    `Later`. `TestEveryActionIsListed` fails until it is there, and `TestActions` names each resource
    that is missing or too many. One that changes no public data goes under its reason in
    `list_test.go`, and one that cannot run there, as it needs a microphone or a plugin registry,
    beside the test that covers it.
  * *"The page shows an old …"* means that nothing told the page. Either the store does not publish
    the change, or does so after its reply, or the resource's provider does not listen for it
    (`plugin.On`). Mend it there. The comparison leaves out nothing but `fetchedAt`, the time of asking.
* **A page's watches** are shared at each step. In the page (`pageClient.js`, and `bridge.js` for
  a page in a frame) every `useResource` and `view.watch` for the same read, arguments and fields
  is a listener of one watch, with one value object. It ends a microtask after its last listener,
  so StrictMode and a list in another order keep it. The window (`components/plugin/pageWatches.ts`,
  for both kinds of page) has one stream for all watches of a page, and starts and ends them with
  `ChangePageWatches`: a stream is a WebSocket, and WebKit refuses a window more than about two
  hundred. In the daemon (`page_watches.go`) the watches of a page share one mailbox, which is emptied
  into one message. The window passes a message on as one, and the page puts all its values in
  place before it tells a listener, so a message is one commit of React. The daemon is the only
  one that projects a value: the page merges no selections, and nobody's mount or unmount has
  anything read or sent again. A page may have 1000 watches, checked at all three (`too-many`).
* **What one change is to a page comes in one message** (`page_group.go`, `ear.go`). A message
  never has a value that shows a change while another watch of the same page, which the change
  concerns too, still shows the state before it. So a thread that is archived goes from one
  `thread.list` to the other, a rename is in `thread.list` and `thread.get` at once, and
  `pr.get`, `pr.dashboard` and `pr.detail` have one state of a pull request, whichever of
  them was read first. Nobody has to compare revisions or merge two watches. A failure takes part
  like a value. The limit is `pageWait`, 250 ms: who is not ready by then follows alone.
  * *Marking.* The pool has one queue on the bus (`bus.Queue`), not a subscription for each
    watch. It gives the events in the order in which they were published, those of one
    `bus.Commit` together, and `hear` asks each watch's `Change` whom an event concerns. All that
    it concerns is marked as outdated, with the number of the change, before any of it is read,
    also what its pace lets wait. Events that were missed concern everybody who listens to their
    type.
  * *No state is seen before its event.* A read hears before it starts and again before its value
    is published. A store publishes in the same lock under which it shows the state, and where
    readers take no lock, `Commit` does both at once. So what a value shows has been marked. Store
    code that swaps a snapshot and publishes later breaks this, and a provider that subscribes to
    the bus by itself does too (`TestProvidersListenThroughThePool`).
  * *Waiting.* Two or more watches of a page that one change concerns are a group. It is told to
    the page once each has been read after the change. A second change that concerns one of them
    joins its group, which ends no later for it. A watch in no group is told at once, so a
    transcript, a log or a file is never held by what it has nothing to do with. Nobody waits for
    a watch that has shown nothing yet, whose read has been under way for longer than the limit,
    whose next read is not due before the limit, or whose read says that it waits for GitHub
    (`internal/slowread`, said by the one place that asks GitHub). How long the read before took
    does not count: a quick read after a slow one is waited for, so that the values of one change
    come together again at once, and one that is slow each time holds the others for the limit,
    never longer. The message that goes without them names them (`later`), so the page knows that
    it has half of a change.
  * *Pace.* `plugin.Paced` counts from one clock for all watches, so those that change together
    are also read together, and agreeing costs neither time nor reads.
  * *Several events of one action.* What a store knows at once it publishes in one `Commit`. An
    operation that goes on after its first event, as a push that moves refs and then counts them,
    is put in `bus.Begin`, and the page gets its changes together, within the same limit.
  * *Who joins* is put in the group of the changes of the last 250 ms that it shares with the
    page, so that its first value does not run ahead of the rest. With nothing outdated it waits
    for nothing.
  * *A new stream.* After a reconnect, or when its tab comes back, every watch starts again and
    the daemon knows nothing of what the page has. The window holds the values until each watch
    that the page had a value of has answered, for the same 250 ms (`pageWatches.ts`). A value
    that the new stream said is gone (`cleared`) stays gone when that stream breaks before the
    rest have answered: the failure that the page hears then says so too. What a stream brought
    and the page was not told yet goes on into the next one, however many begin before the rest
    answer. Those that have not answered when the window stops waiting are named `later`.
  * *What remains.* Settings and the user's themes are to be read some microseconds before their
    event, as their hooks run in between. A pull request is to be read from its record as soon as
    GitHub's answer is in there, and its events go out when the lists have it too, with no request
    in between. A page that happens to read just then may have the new "pr.get" beside the old
    "pr.dashboard" until the events come. Files and Git's own files change on the disk before
    anybody hears of it, so a read may be ahead of the file event by its delay.
  A plugin's backend and the command line have one stream for each watch. Each value there is
  sent at once, and two of them may differ for a moment.
* **After an action a page has what it changed** (`page_settle.go`). When the promise of a page's
  successful action resolves, its watches show what the action did. An author neither reads again
  nor keeps a copy.
  * *The daemon knows, the window waits.* Once the action has succeeded, the window asks
    `SettlePageWatches` for that page's stream, with the moment the action began. The daemon hears
    all that was published, notes which of the page's watches are outdated by a change since then,
    and waits until each was read after its mark and its group has let it go (`pageFeed.given`).
    A watch whose last change came before the action is none of the action's, so a slow read of
    it that was under way already does not hold the reply.
  * *An action says what it can change.* Each action and navigation in `pluginsdk/pageapi` declares
    the watchable reads it can change (`changes(...)`, `Operation.Changes`), and the window sends the
    action's name with the settle call. The daemon then waits only for the page's watches of those
    reads, so a watch that something else changed at the same moment does not hold the reply, and an
    action that declares none replies at once. A declaration is required by the constructor; the
    pageapi tests refuse a name that is not a watchable read, and daemontest fails an action whose
    story changes a watch it did not declare, naming what to add. A backend `request`, an element's
    `act` and a call without a name are unknown to the daemon and wait for every watch that changed. A change that comes later adds
    nothing, so a terminal that prints all the time costs one read of its own. A paced read starts
    at once.
  * *The order is a number, not luck.* The answer and the values take two connections. So the
    answer is the number of the message on the page's stream that has the last of those values,
    and the window gives the page the action's result after it has given it that message. Both go
    through one port, and the page's script lets two tasks pass before it resolves, in which React
    draws what a listener set. A message that was promised is sent even if a later change took its
    values back.
  * *Not in the reply of each action.* A page gets results in several ways, some of which end in the
    window. One call after all of them is one rule, and an action that succeeded can never be
    reported as failed or cancelled because of the wait. It costs one call on the loopback, and
    none when the page watches nothing.
  * *Limits.* `settleWait`, one second: a reply that comes before the value is the very thing this
    is against, so it is longer than `pageWait`, and shorter than what a user takes for a button
    that does nothing. Nobody waits for a read that waits for the network, or for a failed action.
    The window gives up by itself after 1.5 seconds, for a stream that broke.
  * *Who has it.* The page that asked. Other pages, the app's window, the command line and a
    plugin's backend do not: each watch of a backend is a stream of its own that it pulls by
    `data/next`, so the daemon cannot know which values its code has used.
* **Threads as data** (`internal/pageop/threads.go`, `thread_*.go`). "thread.list" and
  "thread.get" give one record, filled in one function from the snapshot that the app's own
  lists draw. A thread's record is written once for each change of it, whatever lists it is in
  (`Threads.row`), and a list is told of a change only when the thread is in it or comes into it.
  What was said is "thread.transcript": a page of items with their sizes bounded, never Claude
  Code's files. `thread.Store.Transcript` cuts it from the conversation in memory, or from the
  database for a thread that nobody has open, and starts nothing. What threads wait for is
  "thread.pending", of one or of all. These watches are paced (`plugin.Paced`): the first change
  is told at once, and those that follow in the same tenth of a second as one, so that a reply
  that streams costs at most 10 values a second.
* **A watch hears of all that its value shows**, also of what it joins from another store: a
  thread's name in a search's hit, a pull request's state in a subscription. A store publishes
  once it has the change, and also when it drops something by itself (an old notification, an
  old operation). What is shown of a thread that works changes seldom while its record changes
  all the time, so such a watch listens for the fact and not for the record (`onThreadFact`, `plugin.Tracked`),
  and a busy thread costs it no read. A look at a set interval is only for what has no event,
  such as a file that the user edits.
* **Prefetch** (`cfView.prefetch`). A page may ask ahead for a read that the host can keep
  right (`pageapi.Operation.Prefetch`): one that can be watched, whose changes make the daemon
  read again, or one declared `Fixed`, whose arguments name the value itself. The window has the
  limits, one set for all pages and the app's own pull request rows (`stores/prefetch.ts`): a
  dwell, how many at once and in a minute, and a pause after a failure. A prefetch is none of
  the page's calls (`pagePrefetches.ts`). The daemon (`prefetch.go`) keeps the read's feed
  for 30 seconds, and the next read or watch of the same takes its value, or joins the read
  under way. No value from before a change and no failure is taken. "pr.diff" without its
  `baseSha` is read but not kept: a head alone does not name a patch, as its base can move.
* **Files for pages** (`file.stat`, `file.read`, `file.url`). A page reads what the File tab reads, less
  keys and saved logins in the home folder and the config homes outside their checkouts and pages.
  `preview.PageFiles` is the one place that says so, and `fsx.Reader` the one way to a file
  for a page: it checks the path the system has for the open file, so no swap of a symlink
  between check and open gets past it. `fsx.ReadSlice` reads a part, which always fits the
  2 MiB limit. `git.file` and `git.compare` ask the same `Reader` about a checkout's paths
  (`Check`, `CheckOpen`), for a list in a form that shares what its folders have in common
  (`CheckEach`, `Floor.Sweep`) and always agrees with the rule. A watch costs one stat a second for each path, whoever watches, and a
  checkout's file events and the app's own writes (`project.FileWritten`) make it faster.
  Every read that gives a file's contents (`file.read`, `git.file`, `backdrop.read`) has them in
  one shape, `pageapi.FileContents`: `text` for text, else `contents` in base64, with `mime`,
  beside the same names for `size`, `etag` and `truncated`, so one function reads any of them.
* **Addresses of files** (`file.url`). `preview.PageLinks` gives a page an address
  `/page-files/<id>/<name>` on the API listener, outside the bearer check. The id is random
  and for one page and one path. Each request opens the file through `fsx.Reader`. It sends
  CORS headers for any origin, since pages have the origin `null` like every sandboxed
  document: the id is what keeps others out. `/media/`, the File tab's own route, sends none.
  What a page reads or watches ends with it. An action that has begun does not
  (`docs/notes/r2-page-actions.md`): it runs to its end though the page is hidden, closed or
  replaced, and the window tells the user how it ended (`stores/leftAction.ts`). A question that is
  still open is taken back with its page.
  An operation declared `WhileOpen` is told how long its page lives (`plugin.OpenPage`): for a
  plugin's page that is its surface, for a trusted HTML file the stream the window keeps while
  it shows the file (`PageService.HoldArtifact`).
* **[Live resources](notes/plugin-resources.md).** Every page can read or watch
  typed snapshots, also one of a plugin with a backend (`page_open.go`). The daemon
  shares matching queries across pages and stops work when the
  last subscription ends. The GitHub store owns caching and polling.
* **[Page actions](notes/plugin-page-actions.md).** An interactive page
  invokes page operations from a gesture. The native view says which input a
  message came just after, and `pageGesture.ts` how long it counts. The app handles confirmations
  in the originating window. Approval is single-use and bound to the
  live page, revision and normalized arguments.
* **[Page requests](notes/plugin-backend-requests.md).** An executable can
  publish named requests alongside its actions. The host routes JSON
  input to the current surface and returns the result to the caller.
  The backend publishes shared changes through the usual model updates.
* **[Navigation](notes/plugin-navigation.md).** Item and pull request
  tabs store a validated target in the existing per-space scope key. The
  same target works from another surface, an app intent or the CLI.
  A thread link is optional. The host handles focus and tab reuse.
* **Package.** A folder `$CONFIG/plugins/<name>` with a `plugin.json` (name, version,
  protocol, surfaces) and either web assets or an executable. `plugin dev`
  links a folder there (`--watch` reloads pages or rebuilds the executable).
  Registry installs unpack a release tarball there. A
  plugin found on disk is disabled until the user enables it once. Two fields ask the host
  to set something up: `sessionEnv` (new threads wait for its first environment) and
  `background` (hidden tabs keep their watches). No plugin gets the daemon's endpoint or
  token: what it does goes through the host. An optional `minHostVersion` names the
  oldest Code Foundry a version runs on (`update.AtLeast`: a dev build runs anything, a
  tip counts as its base version); an older one neither installs, offers as an update
  (`Plugin.HeldUpdate`) nor starts it (`minhost.go`,
  `docs/notes/plugin-min-host-version.md`). It is read before the rest of the manifest, so a
  word that only a newer Code Foundry knows is not called a mistake (`foreignManifest`).
  Names have one rule (`hostkit.ValidName`), and `hostkit.ReservedNames` keeps for the host
  its verbs, the roots of its facts and those it may get.
* **Store** (`internal/store/plugin`): discovery and the `plugins` table, one actor per
  enabled plugin (start with cwd = package folder and a minimal env, `initialize`
  within 5 s, ping every 30 s, backoff 1 s to 60 s, failed after 5 crashes in 10 min,
  dev plugins never fail), logs (`logs/plugins/<name>.log` plus a 1,000-line tail), the
  Keychain secrets (`security`, service `code-foundry-plugin`), and the dev watch
  (`devwatch.go`, `docs/notes/plugin-dev-watch.md`): a goroutine per watched dev plugin
  polls its folder every 500 ms (stat, hash only on a size or mtime change, act when two
  scans agree; no FSEvents, which is the project store's), runs `$SHELL -lc <build>` with
  the plugin's minimal env and logs it as source `build`, then `Restart`s; `DevSettle`
  runs first in `GetSurface` and `Act`, so a read after an edit sees the rebuild or the
  build's failure. Plugin → host methods
  are a registry (`hostMethods`) each feature file fills from `init`. Before any of them runs,
  `handle` and `notify` check the params against the type that `internal/pluginproto` declares
  (`pluginproto.CheckParams`): a member it does not have, such as a name of an earlier protocol, is
  refused as invalid params, a notification dropped with a line in the plugin's log, and never
  read as left out. The store never
  imports the thread or gh stores: the daemon adapts them (`plugin_hooks.go`,
  `pluginfacts.go`).
* **Protocol.** Newline-delimited JSON-RPC 2.0 over the plugin's stdio, proxy-only (no
  token). Host → plugin: `initialize`, `initialized`, `ping`, `shutdown`,
  `command/invoke`, `surface/open|visibility|close|act|request`. Plugin → host:
  `log`, `host/invoke` (a command's question fails it; `confirm: ask` hands it to the
  GUI, `confirm: yes` answers it), `secret/*`, `view/update|toast`,
  `context/set`, `data/read|watch|next|unwatch`, `session/setEnvironment`,
  `thread/create|send|archive|list`, `terminal/create|close|list`, `wake/fire`,
  `notification/post|withdraw`. A `surface/act` and a `surface/request`
  carry the acting tab's context (its thread when the tab is linked to one).
* **Commands.** Manifest commands are `plugin.<name>.<command>` in the one registry
  (`Registry.ReplacePrefix` on enable and restart), so the palette, CLI and agents get
  them; each surface adds `plugin.<name>.show.<surface>`, whose availability is the
  surface's. A plugin that is disabled, does not load or was made for another Code Foundry
  has none in the registry (so the palette and keybindings do not offer them); the registry
  asks the plugin store about such a name (`command.Absences`), and Invoke, and
  `CommandService.Missing` for the CLI and a page's bridge, which resolve names against the
  list, answer with what the plugin needs ("Hello is disabled: enable it in Settings →
  Plugins") as `ErrUnavailable`, not as an unknown command. `when` clauses compile to predicates the daemon evaluates over host facts
  (thread, project, workspace, the thread's pull request and its checks, fetched
  lazily) and the plugins' own `context/set` facts. The logic is three-valued: a check that
  is missing from a list that was cut off, could not be read again, or is of the commit
  before a push is unknown, never absent, while one that is in it counts. A failed read is
  tried again at growing intervals while a client asks, and `AvailabilityChanged` tells the
  clients when to. A command's `menus` offers it in a thread's or a pull request's menu:
  `plugin.menu` (the plugin store's `Menu`) evaluates each such command's `when` for the
  item clicked, not the window's selection, and answers by plugin; a false one is left out,
  an unknown one is listed as not available yet. A `pr` context arg and the `pr.checks`
  facts read the context's pull request (`UiContext.active_pull_request`, `--context-pr`),
  else the thread's first.
* **Surfaces.** An instance per scope value (`<plugin>/<surface>/<global | thread:id |
  project:id | worktree:path | item:id | pr:owner/repo#n>`), opened on the first watcher, closed
  10 minutes after the last (`idle`), or at once when its thread or project goes
  (`context-gone`, on the daemon's thread and project events) or its `when` stops
  holding (`unavailable`). What a backend publishes is a `pluginsdk.Page`, validated by the daemon, versioned and
  coalesced per watcher. `PluginService.WatchSurface`,
  `GetSurface` and `Act` serve it; an act names an action of the current version. `ShotSurface` returns a PNG the app's host draws (§4
  WatchShots), which the CLI writes; with no app open it fails and never starts one.
* **Watches, environment.** A backend follows the app only by watching declared
  operations (`pluginsdk.Watch`), the same reads a page has; raw EventService sources never
  reach a plugin. `session/setEnvironment` contributes env, PATH entries and `--add-dir`s to new threads
  through the thread store's spawn extras (§6): to every one, or to exactly those that its scope
  lists. `notification/post` and `/withdraw`
  reach the notification store under source = the plugin's
  name (`plugin_notifications.go`); a command action must name one of the plugin's own
  manifest commands, and `notification.act` runs it as `plugin.<name>.<command>`. A
  notification attached to `wake/fire` is raised only when no subscribed thread got the
  wake, a time-sensitive one always. Disabling or removing a plugin withdraws its
  notifications (`docs/notes/notifications-2-plugins.md`).
* **Skills.** A manifest's `skills` names a folder of Claude Code skills (at most 10, named
  `/<plugin>` or `/<plugin>-<folder>`, `pluginskills.SkillName`). While the plugin is enabled and
  runs on this Code Foundry, the store copies each one the user has not turned off into the
  skills folder every thread loads (`paths.Paths.Claude`'s `.claude/skills`, beside the
  daemon's own), each staged and renamed in, marked as the plugin's (`internal/pluginskills`),
  after every enable, disable, restart, update, reload, uninstall and switch
  (`internal/store/plugin/skills.go`). Claude Code picks a change up in running sessions. The
  daemon's start-time install carries the marked folders over. The off switches are a small
  file (`paths.Paths.PluginSkills`), not a table; an uninstall forgets them. A broken skill is
  an issue of the plugin, never a failure.
* **Own threads and terminals** (`docs/notes/plugins-6-thread-terminal.md`). A plugin's thread is an ordinary thread
  owned by `plugin:<name>` (`threads.owner`) with a cwd and env/add-dirs of its own
  (checked like a session environment, applied on every spawn in place of the plugin's
  session environment): hidden from filtered lists (`thread list --plugin`), the sidebar,
  attention and the dock, still running, stopping and costing like any. Its terminal is
  labelled `kind=plugin` (`internal/termlabel`). The plugin opens both in tabs with
  `thread.open` and `terminal.open`, from its backend or straight from a page (page
  navigations that take only the `id`); disabling or removing the plugin archives the threads and closes
  the terminals.
* **SDK** (`pluginsdk/`, a nested module, stdlib only, Go 1.24, `replace`d into the
  main module): the manifest's types and validation, `Serve` and `Host`;
  `pluginsdk/pageapi` (the operations), `pluginsdk/plugintest` (a fake host) and the command
  `pluginsdk/cmd/pluginpack`. What the app and the SDK share and no author does is in
  `pluginsdk/unstable`, outside the promise (§15): `hostkit` (the JSON-RPC `Conn`, the method
  names, the messages only a host sees, the rules both sides check) and `pack` (tarballs, and
  the public files of a package). What only the app uses is in the app: `internal/pluginproto`
  has every method with its types. Releases are tagged `pluginsdk/vX.Y.Z`; plugin
  repositories `go get` the tag on the commit the daemon was built from, else that commit
  (`skills.SDKPin`).
* **GUI**: plugin surfaces are a generic tab kind (`plugin.<name>.<surface>`), linked to a
  thread when thread-scoped and placed by the daemon's rules, as wide as their pane (at
  least 480 px, the whole grid in full screen), available exactly when their show command
  is (which opens the tab from the window through a ShowView `panel.<kind>`). The page
  fills the tab in a dedicated macOS WebKit view. The app owns the surrounding controls and the
  Details view, which has the page's title, summary and actions when the document has failed or
  no native view exists (`components/plugin/PluginPageBody.tsx`). Each surface uses one
  `WatchSurface` while mounted, including a retained frontend document so revocation
  or replacement still takes effect. The host presents `plugin.enable` for consent.
  `shot.html`
  (`src/shot`) draws one surface alone in the published theme and reports its height when
  ready, for `plugin surface --shot` (`docs/notes/plugin-surface-shot-page.md`); the Wails
  host loads it in a window it orders in off every display for each shot, snapshots the
  webview and publishes the PNG (`gui/shot.go`, `docs/notes/plugin-surface-shot-host.md`).
* **Skill.** `code-foundry-plugin` (`internal/skills`) teaches an agent the loop:
  `plugin new` (`internal/pluginscaffold`: the embedded `plugins/examples/minimal`
  renamed, its module made and the SDK fetched with `go get` at this daemon's
  pin), `plugin dev`, `plugin logs`, `plugin surface` / `plugin
  act`, plugintest, release tarballs (`make release`, one script for `release.yml` on
  the runner the user names and for a release by hand when they have none), the
  registry pull request. Its CLI and host
  command references are rendered from the registry at start; reserved names, event
  sources and host facts are filled in from the code.
* **Registry**: `alexwaumann/code-foundry-plugins` serves `index.json` built from
  `plugins/<name>.json` entries (release tarball URLs per macOS architecture with
  SHA-256, and the manifest's `protocol`), validated by its CI. A GitHub release has the hashes in
  its `checksums.txt`; one without it is refused. No registry is
  configured by default: `plugins.registries` is empty until the user adds one.

**Skills marketplace** (not Code Foundry plugins: Claude Code plugins and standalone
skills; `docs/notes/skills-1-registry.md`). `internal/store/skill` serves Settings →
Skills. Its registries are the marketplaces Claude Code has (`claude plugin marketplace
list --json`; no setting of ours, never a clone of ours); each checkout is read by
`skill/marketplace`: the plugins `.claude-plugin/marketplace.json` lists (with
`plugin.json` and their skills) and every `SKILL.md` directory under
`enterprise|community/skills/**`, dated by one `git log --name-only` pass cached by
HEAD (a skill's version is its last commit's YYYYMMDD). `Search` ranks name hits first
and caps the page. Installed is Claude Code's plugin list plus the skill directories in
`~/.claude/skills` and `<home>/skills/disabled`, joined with `skill_installs` (no row:
a local skill); update offers are derived (plugin: the checkout's `plugin.json` version
semver-newer than the installed copy's, else the index's; skill: a newer commit). The
`claude` calls sit behind `skill.Claude` (fake in `skilltest`), with
`advanced.claude_path` read live. The daemon reads the checkouts at start (no network)
and on the plugin registry's hourly tick runs `claude plugin marketplace update` per
marketplace (deepening Claude Code's shallow clone once) and re-reads; each read
publishes `skill.Changed{Epoch}`. The lifecycle (`docs/notes/skills-2-lifecycle.md`) is
the store's too: a plugin is `claude plugin install|enable|disable|update|uninstall
<name>@<marketplace> --json`, a skill is a directory it copies (staged beside, then
renamed), moves to and from `<home>/skills/disabled` and records; a setup script runs
only in a visible `kind=setup` terminal, shown as a tab (`skill.setup`), whose exit 0 the
daemon records. The `skill.*` commands drive it. `SkillService`
(`docs/notes/skills-3-api.md`) only reads (`Search`, `Installed`, `Registries`; the
EventService skill source carries the epoch); the GUI's `stores/skill.ts` re-reads
on a new epoch while the page is open and runs the `skill.*` commands for every action.

## 11. Conventions

* Features add files, not edits. Registries over switch statements. Messages owned by the
  emitter.
* Pure functions with table tests for anything with branches: stream status, layout,
  command availability, snapshot serialization.
* A store's fake lives in `<store>/<store>test` (every store but ember, memory, search and
  usertheme has one).
* Go 1.26 (required by the libghostty-vt bindings). `context.Context` first, errors wrapped with `%w`, no panics outside `main`.
* Logging: `log/slog`, JSON to `$CONFIG/logs/daemon.log`, text to stderr in dev.
* Frontend never imports generated protobuf types outside `src/api/`; it maps to view
  models at the boundary.

## 12. Non-goals for v1

* Cross-platform. macOS only.
* Keeping PTYs alive across daemon restarts (a shell's tab comes back as a fresh shell in its
  last folder instead; §14).
* Remote daemons. The protocol allows it; nothing implements it.
* A custom terminal renderer. xterm.js is the renderer until measured otherwise.

## 13. Pages

[Reply visuals](notes/reply-visuals.md) (`view.visual --html -`) are immutable HTML
fragments stored directly in the thread. The shell builds passive DOM from a strict
allowlist. Tabs and disclosures are local to that rendering. No file, grant, native
view or bridge is involved.

A file-backed Page (`view.inline`) appears as a link. Open loads it in the pane's
dedicated viewer. `view.open.page` opens a separate tab. On macOS these surfaces use a
[dedicated WebKit view](notes/native-html-tabs.md). [Plugin documents](notes/direct-plugin-webkit.md)
load directly with a private SDK channel. Files and conversation pages keep their
sandboxed frame inside the dedicated view. A failed dedicated view can be retried
without giving its content to the shell.

* **The pages listener** (`internal/daemon/pages.go`): a third loopback listener, its port
  kept in `pages.port` and tried again on the next start, and a page grant's id derived from a
  secret kept in `pages.key`, so a page keeps its origin across restarts. It serves only what a page loads
  without a credential: each grant's files on the grant's own host,
  `http://<grant>.localhost:<pages port>/` (`internal/preview`: a grant from
  `FilesystemService.PreviewFile`, bound to one directory tree or one file, is the URL's
  credential; `/` is its directory, so a build's root-absolute `/assets/…` loads its own files,
  `docs/notes/page-preview-serving.md`; only for a client that asks, `PreviewFileRequest.grant_host`),
  the same at `/preview/<grant>/` on a loopback name (what an older GUI is given),
  and `/cf/`. Nothing behind the token is served there, and the API listener's CORS refuses
  every origin on the pages port, so a page holding a leaked token still cannot call the API.
  The app's App Transport Security lets the webview load plain HTTP from `*.localhost` (the
  `localhost` exception in `gui/build/darwin/Info.*.plist`).
* **`/cf/v1/bridge.js`** (`internal/bridge`) gives a page `window.cf`: read and watch the app's
  data, invoke its actions, run the registry verbs its thread may run, read the theme,
  `cf.storage` and `cf.fetch`.
  A page reads no terminal's command lines: the read verbs leave them out for it
  (`internal/command/command_lines.go`).
  Every call is a `postMessage` to the GUI (`lib/bridge.ts`, `stores/bridgeHost.ts`), which
  answers only its own frame and invokes the command with its own token
  (`docs/notes/bridge-2-gui.md`).
  `cf.read` and `cf.watch` give a trusted page the reads that `pluginsdk/pageapi` declares, as
  `cfView` does. Both kinds of page go through `ArtifactResources` (`files/artifactResources.ts`)
  to `PageService.ReadArtifactResource` and `WatchArtifactResources`. `files/framedResources.ts`
  gives each document in a frame one of its own, which ends with it, so a page that is not on
  screen holds no stream. A self-contained page names the edition of its file that the user
  sees, and a new edition ends what the old one had. A page in a frame names its path alone
  (`page.ArtifactDocument`), since the frame loads the file again after an edit: only the end of
  its trust ends its reads and watches. Its actions (`cf.invoke`) are approved for the path, and
  the host checks the click it came from as it takes the message, since the frame cannot be
  asked later. The limit of watches is each view's, so a page open twice does not run out.
* **One client contract.** `cf.read`, `cf.watch`, `cf.invoke` and `cf.fetch` take the same
  arguments and give the same results in an HTML page as `cfView`'s in a plugin's or a
  self-contained page: `{ok: true, data, message?}` or `{ok: false, code, error, data?}` with
  the codes of `pluginsdk/pageapi/errors.go`, never a rejection for what can happen while the page
  runs. A fetch with an answer is `ok`, whatever its status, which is `data.status`: so `ok` says
  one thing, and a page tells no answer from a 404. Everything else that a page waits for gives the
  same result: `act`, the dialogs, `dictate`, `credentials`, and what keeps a value (`remember`,
  `rememberDraft`, `rememberShared`, `cf.storage`'s writes), so a value that is too large is told to the
  page (`too-large`). The three `remember` calls change the members they name; null removes one. `cf.run`, an HTML page's alone, gives the same
  shape: `data` is the verb's `--json`, `message` its text. What the two clients share is
  `internal/bridge/calls.js`, which the daemon serves in front of `bridge.js` and the app puts in
  front of `pageClient.js` (`plugin/pageCalls.ts`): the limits, the checks of names and
  arguments, the failures, watch keys and fetch answers. `plugin/pageClients.test.ts` runs one
  table of cases against both.
* **Pages written for an earlier contract.** What a call gives cannot be told from the call, so
  the contract's number is in the script's address: a page loads `/cf/v1/bridge.js`, and a
  self-contained one starts with `<!-- cf:artifact v1 -->`. One that loads `/cf/bridge.js` gets the
  same script behind `window.__cfOutdated` (and one with the marker without a number a
  `data-outdated` client): it shows itself as before, with its theme and storage. Once it asks
  the app for something (a read, watch, run, action or fetch, or a removed member such as
  `cf.on`), the frame shows a notice above it (`files/PageUpdate.tsx`, `lib/outdatedPage.ts`)
  with Ask Claude, which puts a request to update the file in its thread's composer (a new
  thread's without one), and a dismiss. Until the user dismisses it, its actions and every verb
  that is not read-only are refused `unavailable`, since they may mean something else by now;
  reads, watches and fetches run. In such a page `cf.run` and `cf.fetch` reject when they fail, before
  and after the dismissal, as they did then (`cf.fetch` also on an HTTP error status, which was its
  `ok: false`): a result with `ok: false` would read as success there. Dismissing is `page.update.dismiss`, kept with the page's
  trust record by path (`store/page`, `update_dismissed`), so it lasts and does not come back for
  that file. Only a trusted page gets the notice. `page.check` reports the old address and every
  removed call with what to write instead, and the address of a contract that this app does not
  have (`/cf/v2/bridge.js`), which serves nothing (`command.OtherContract`, `bridge.Loads`).
  No new self-contained page is taken: a page created since then is an ordinary one, whatever its
  first line says (`page.Store.TakesSelfContained`, the `ordinary` of its trust record), and
  `view.inline`, `view.open.page` and `page.check` say what to write instead. Those that were there
  before, and one that the user trusts by hand, open and work. A plugin page carries the
  plugin protocol version instead, which the plugin store checks.
* **The page library** (`internal/pagelib`, `docs/notes/page-library.md`): React as ES
  modules, `@cf/ui` (the app's `components/ui`), `@cf/icons` (lucide's icons, each under
  its plain name only: `pagelib/icons.ts`, written with the plugin skill's `icons.md`), the TSX loader
  `/cf/v1/jsx.js` and the Tailwind browser runtime with the app's theme, so a page needs no
  build step. `dist/` is built from the GUI's sources by `make pagelib` (which `make gen`
  runs) and committed; `make check` rebuilds it and fails on a diff. Plugin pages also get
  `@cf/view`: their client, `Code` and `Markdown`, which draw files as the app does, and `Diff` with the
  hooks that keep a comparison live.
  `sdk.d.ts` (`scripts/pluginTypes.ts`) declares these three modules and nothing else: what they
  reach inside the app is written into them, a prop marked `@internal` (a test id) is left out, and
  the script fails when a type has one all the same. What the SDK needs of the client and a page should
  not use is behind a symbol (`cf.sdk`), so it is neither in the types nor on `cfView`.
  `Code` and `Diff` run the app's highlighter (`@pierre/diffs`) on the page's own thread a few
  milliseconds at a time, as a page has no worker, with colours that are the theme's custom
  properties. They and each language are chunks that load with the first file that needs them.
  A document in `cf-markdown` has the File tab's styles, taken from its stylesheets, and
  `lib/highlight`'s colours, in slices too. `ui.css` names the app's code font, without its
  icons (`scripts/page-fonts.sh`), so a page draws code alike on a Mac that lacks it.
* **The version in a page's addresses.** Everything a page loads is under `/cf/v1/`. v1 means the
  bridge's contract 1 and React 19, Radix 1, lucide 1, sonner 2 and Tailwind 4 (`pagelib.Contains`,
  which a test holds to `package.json`). A new major version of one of them can break a page that is
  already written, so it gets `/cf/v2/`, and v1 is served beside it. Pages from before there was a
  version name `/cf/jsx.js`, `/cf/theme.css` and so on. Those addresses serve v1 for good, with no
  notice in the page: a script or stylesheet as the same bytes, a module as one line that
  re-exports the one under `/cf/v1/`, so that a page which mixes both still has one React
  (`pagelib.Routes`). `view.inline` names them. Only the bridge's old address means something else
  (above).
* **The theme**: the GUI publishes its active theme and resolved slots with
  `UiService.PublishTheme`; the pages listener serves them as `/cf/v1/theme.css` and
  `/cf/v1/theme.json` (`internal/theme`, `docs/notes/theme-css-route.md`). A page can rely on the
  names in `theme.PageTokens`, which `docs/THEMES.md` lists; the others are served and internal.
  It lists the classes of `ui.css` that stay, too (`internal/pagelib/promised_classes_test.go`).
* **What a frame cannot do**: the frame has no window to open, no dialog and no download, and
  a site loaded in it cannot sign in. The daemon writes `internal/preview/frame.js` into every
  HTML document a frame navigates to: a clicked link to another site, `window.open` and a GET
  form go to the browser (`view.open.url`); a link or form whose target would open a window
  loads the page's own file in the frame; `alert`, `confirm`, `prompt`, downloads, a POST form,
  `window.open` with nothing to load and a script's `location` to another site are reported in
  the page's error badge, a frame inside the page's through the page
  (`docs/notes/page-frame-links.md`, `docs/notes/page-preview-serving.md`). A frame that went to another site anyway is covered with
  Reload, and the bridge follows a page to its own other files (`docs/notes/leftovers-pages.md`). A page saves a file with `file.export`
  instead, into its thread's checkout, after the user allows it (`docs/notes/page-save.md`).
  A page unloaded behind another tab or space, or in a card scrolled far away, loads afresh
  when shown again, where the reader left it: frame.js reports the document's scroll and puts
  back the one the app's ping hands it; the GUI keeps it per tab or card in memory
  (`docs/notes/pages-tab-polish.md`).
* **Who owns a page** (`internal/store/page`, `docs/notes/page-ownership-daemon.md`,
  `page-storage-per-file.md`): every thread that showed a page file (`view.inline`,
  `view.open.page`) or whose Claude wrote it (Write, Edit, MultiEdit) owns it, one row each,
  keyed by its resolved path, and so does the thread whose pages directory holds it. The first
  owner (that thread, else the one that first showed or wrote it) is the page's default.
  `PreviewFile` answers the owners. A thread's card acts for its thread; a File tab for its own
  thread when that owns the page, else for the first owner. A trusted page with no owner gets
  the bridge without a thread. A removed thread's claims go with its row; a page is no thread's
  once none is left. EventService's `page` source names the pages whose owner or trust changed
  (and a removed thread), so every open frame follows the daemon's answer now.
* **Whether a page is trusted** (`trust.go`, `authorize.go`): the one question there is. A page
  an agent created is trusted from the start, any other once the user says so on it; an edit
  changes nothing, and only the user ends it. A trusted page has the whole page API at once:
  `cf.*`, and `cfView` with the operations declared in `pluginsdk/pageapi` for a
  self-contained one. It runs a command as a plugin does: from a click, with no question but the
  command's own (`Command.Confirm`), which the host's dialog asks with the page named, unless
  the page said yes on the call. Only a
  caller that does not say who it is is asked before every command that is not read-only
  (`internal/command/unnamed_ask.go`). An untrusted page has nothing, whichever thread owns or
  shows it: the GUI gives it an opaque frame and a bridge that refuses every call
  (`usePageThread.ts` `pageBridge`), and the daemon refuses what names it
  (`UiContext.page_path`, `PageService`). Ending the trust cancels its running operations and streams; an edit
  ends all but an action that has begun, which answers with its message and no data. Trust kept by older versions (an
  owner row without a record, an answer in `page_consent`) is read where it is and never
  rewritten; a refusal among it still wins.
* **Page storage**: WebKit keeps a cross-site frame's localStorage for the session only, so
  `cf.storage` goes through the GUI to `PageService.PageStorage/SetPageStorage`, one JSON file
  per page file (at most 256 KiB) whichever thread the page acts for, handed back to a page as it
  loads; the daemon allows it for a trusted page. What a page stores in `pagehide` arrives once its
  frame or native view is gone, so whoever showed it hears its writes, and nothing else, for two
  seconds more (`files/lastWrites.ts`), and the host lets a native page say them before it closes
  the view (`leavePage` in `gui/pageview_darwin.m`; `docs/notes/html-pages.md`). Each thread's own file of before was carried
  into its pages once (migration 0068; `docs/notes/bridge-fix-storage.md`,
  `page-storage-per-file.md`).
* **Proxy fetch**: `cf.fetch` is `PageService.ProxyFetch` (`internal/proxyfetch`): the daemon
  makes the request for a trusted page, so a page reaches an API that does not allow the pages origin. No
  cookies, Origin or Code Foundry token; never to loopback, link-local or the daemon's own
  ports (`docs/notes/bridge-fetch.md`).
  `cfView.fetch` is the same client for a plugin page (`PluginService.ProxyFetch`, checked
  against the mounted document) and a trusted self-contained page (the same `PageService.ProxyFetch`,
  with its document id). Those two may also use WebKit's own network; untrusted HTML has
  neither `cfView` nor this.
* **Page checks** (`page.check`, `PageService.CheckPage`; `docs/notes/page-self-check.md`):
  the app's host renders the page once in its hidden shot window (a `ShotRequest` with a
  `page`, `internal/shot`), in a card's frame acting for its thread, and the frame reports what
  it saw (script, loader and resource errors from frame.js, the bridge's refusals from the
  host and from bridge.js itself, its height) with an optional PNG. Nothing that needs a click
  runs, nothing is asked, and its cf.storage writes are not saved.
* `ThreadService.ShowHtml` and `ShowTheme` put a page or a theme card in the conversation
  (`docs/notes/inline-html.md`, `docs/notes/theme-model-flow.md`); the `code-foundry-pages`
  skill teaches the model to write pages for the bridge and the library.

## 14. Layout: spaces, panes and tabs

The window shell's state lives in the daemon, so the CLI and a thread's model can read and
change the layout a key press changes (`docs/notes/shell-model.md` is the specification,
`docs/notes/shell-build.md` the summary of the build and its step notes). The daemon is the
only writer; the GUI renders the published layout, sends commands, and keeps to itself only
what depends on the drawn frame (rails, full screen, tab fitting, drag targets, the keyboard).

* **The model** (`internal/layout`, pure, no I/O): a `State` of spaces in order, the current
  space and the default one (a thread with no record lives there); a `Space` is a name, a
  tree of `Node`s (a pane with its tabs, active tab and whether the user collapsed it, or a split with a direction, kids and
  sizes that sum to 1), its focused pane, its MRU of tabs and its composer drafts; a `Tab` is
  a kind, an optional thread link, params, a title and whether it is a preview; each thread has
  a record (its space, its remembered tabs, its quick terminal's open state and height, its
  last tab per kind, whether it is snoozed).
  Every change is an op (`{"op": "move_tab", ...}`, a registry of structs by JSON name):
  `Apply` runs it on a copy, normalises, checks the normal form, and returns the state it was
  given on any error. The ops: the tree (`add_tab`, `split_pane`, `move_tab`, `move_pane`,
  `merge_pane`, `swap_pane`, `close_tab`, `close_pane`, `set_sizes`, `focus_tab`,
  `focus_pane`, `set_tab_params`, `rename_tab`), spaces (`new_space`, `rename_space`,
  `remove_space`, `reorder_spaces`, `switch_space`), placement and threads (`open_surface`,
  `open_thread`, `close_thread`, `move_thread`, `archive_thread`, `snooze_thread`, `keep_tab`,
  `set_snoozed`), drafts
  (`new_thread`, `start_draft`, `label_draft`, `clear_draft`, `discard_draft`, `open_draft`)
  and terminals (`set_quick`, `replace_terminal`, `drop_terminal`). `testdata/ops/*.json` pins
  each op case by case; the GUI's geometry, drag preview and the mock daemon run the same
  files (`docs/notes/shell-1-layout-model.md`).
* **Identity** (`identity.go`, a table, not a switch): each kind says what makes two tabs the
  same (a diff per thread and checkout, plus one per asker and title; a file per path; a pull
  request per slug and number; a terminal per terminal; one composer per space, a draft per
  id; one Pull Requests and one Projects tab per space), whether it links to a thread, and
  its default size. Opening a tab whose identity is open uses the open one. `kinds.json` and
  `identity.json` hold the GUI's port to it (`docs/notes/shell-gaps-c-identity.md`).
* **Placement** (`place.go`): a linked surface opened by a key, a menu, the palette or a model
  goes, in order, to the open tab; with smart placement on, a pane holding a tab of its kind
  for this thread, then (not a terminal) one holding a tab of its kind for any thread or none
  (`kindHost`, which an unlinked tab gets too; `docs/notes/placement-by-kind.md`); a pane
  holding this thread's linked tabs; a pane beside
  the thread's holding linked tabs (right, left, below, above); any pane holding them; a new
  pane right of the thread's at the kind's size when the conversation keeps 480 px; else the
  thread's own pane. A closed thread's surface and an unlinked tab go to the focused pane
  when no kind rule placed them. A joined pane is never resized. Placement measures in the pane area the
  window reports (`SetViewport`; the newest report of a visible window, else 1180 × 820).
  `Result.rule` says which rule placed it (`docs/notes/shell-2-placement.md`).
* **A thread's tabs**: `close_thread` closes its linked tabs in its space and remembers where
  each was; `open_thread` puts them back into their old panes when the thread is back in its
  old pane, else places them fresh beside it. Moving a thread takes its linked tabs;
  removing a space closes each of its threads as `close_thread` does, so their linked tabs
  join their sets and their terminals keep running; archiving closes them everywhere and
  ends its terminals; snoozing closes the thread as `close_thread` does, its terminals
  running on, and remembers where its tab was (`ThreadState.SnoozedTab`), so the snooze
  ending puts the tab back there with its set (`docs/notes/snooze-without-teardown.md`). An archived thread lives in no space: `open_thread` with `archived` opens it
  in the current space, and with a pane and an index or an edge it opens at a drop's place
  in one op. **Preview tabs** (`preview.go`): `open_thread` with `preview` opens an archived or
  snoozed thread's tab as its space's one preview, which the next preview replaces (in its
  slot when it is in the same pane) and is never recorded for reopening; a move, a surface of
  its thread opened or `keep_tab` keeps it. A snoozed thread (`ThreadState.Snoozed`, set by
  `snooze_thread`) opens without its set; `set_snoozed` off brings the set back beside an open
  tab, or puts back the tab the snooze closed (`docs/notes/preview-tabs-1-daemon.md`). **Smart swap**
  (`swap.go`, setting `layout.smart_swap`): when a thread tab gains the focus, every pane
  whose active tab is another thread's linked surface of a kind this thread also has open in
  that pane switches to it. **Smart placement** (`place.go` `threadHost`, setting
  `layout.smart_placement`): a thread's own tab or a composer opened with no pane chosen goes
  to the focused pane only when it holds a thread or composer tab, else to the nearest pane
  that does (`rank`'s centre distance), else to the focused pane (`hostPane`); the same
  setting turns the kind rules of placement off. **Threads open as** (`modes.go`, setting
  `layout.threads_open_as`, `Options.Mode`): under `panes` a pane that shows a thread holds
  only that thread's tab (or a composer), `open_thread` replaces the target thread pane's
  thread (the old one closes as `close_thread` closes it) unless a place asks for a new pane,
  and placement keeps other tabs out of thread panes; `single` allows one thread pane per space.
  Under both, every op ends with `conform`, which is also the conversion (the `conform` op,
  applied by the daemon when the setting changes and by the store at load), and smart swap is
  forced on (`docs/notes/threads-open-as-1-rules.md`). In the GUI such a pane draws one header
  row in place of its strip and the thread's header (`components/shell/ThreadPaneHeader.tsx`,
  `shell/threadsOpenAs.ts`), and the settings page asks before a switch that closes tabs
  (`docs/notes/threads-open-as-2-gui.md`). Panes is the default of a new home; a home from
  before keeps Tabs, written once into its settings file at the first start after the change,
  with one notice in the bell (`internal/store/settings/defaultchange.go`,
  `internal/daemon/default_change.go`, `docs/notes/threads-open-as-3-default.md`).
* **Focus from a thread**: `Options.KeepFocus` runs any op and puts back the user's current
  space, focused tabs and MRU, so a model's tab waits behind the user's focused tab. The
  commands use it for every call not made by the user in person (§7).
* **The store** (`internal/store/layout`): one mutex, `core.Apply` on the current state, then
  write, swap the snapshot, publish; an op that changes nothing is no commit. SQLite tables
  `layout_spaces` (a JSON document per space), `layout_threads` (one per thread) and
  `layout_meta` (`rev`, `current_space`, `default_space`, `legacy_import`). A structural
  commit is written before it is published; a focus-only one is published at once and written
  within a second, by the next structural commit or at `Close`. Rows that do not decode are
  repaired at load and logged once. Rows a newer build wrote (a newer version, a tab kind or
  node type this build does not know) are left as they are: the store shows what it
  understands and writes nothing (`Snapshot.Newer`, `Layout.newer`; the window says so in a
  line under the grid). The rev survives restarts; the event source's epoch tells
  a client to take the snapshot again. `layouttest` is the fake with the real ops
  (`docs/notes/shell-3-layout-store.md`).
* **The event source and the service**: EventService's `layout` source sends the snapshot,
  then a delta per commit (whole changed spaces and thread records, always the order and the
  current and default space) with the rev and the client id that applied it. The bus event
  also carries the op and its result for the daemon's own glue; clients never see them.
  `LayoutService` (§4) converts each `LayoutOp` case through a registry of converters
  (`internal/api/layout_ops*.go`); its errors map one to one (not found, invalid argument,
  already exists, failed precondition).
* **The glue** (`internal/daemon/layout.go`), so the store never imports the thread or
  terminal stores: a new thread joins its creator's space or the current one (a plugin's
  stays in the default space); an unarchived one joins the current space unless its tab is
  open (opened while archived, it lives there); archive and removal reach the layout
  through the thread store's `ShellsGoing` hook, before the shells go; a thread newly
  snoozed (its `Updated`) gets `snooze_thread`; a commit's closed
  terminal tabs end their terminals (shells and action runs, never a plugin's), while tabs
  closed with their thread keep running; a removed terminal closes its tab; a reset
  terminal's tab follows the shell that `replaces` it; a restore of terminals an older
  build's snooze ended starts a fresh shell for each restored terminal tab; a
  thread unarchived, woken, renamed or pinned keeps its preview tab, and the layout is told when
  a thread wakes, or is snoozed without its mark (`set_snoozed`, also at start); a sweep at start and every minute drops what
  the layout holds of terminals that are gone; and
  when the bus dropped a layout or thread event for it, the glue catches up from the stores'
  snapshots (`docs/notes/shell-6-lifecycle.md`, `docs/notes/shell-review-fixes-daemon.md`).
  No terminal survives a daemon restart, but a shell's tab does (`layout_restore.go`): the
  glue keeps each held shell's and quick shell's last folder and foreground command in
  `terminal_restore` (`internal/termsave`, written a second after they change), and at start
  a held shell that is gone and has a row is not swept: its tab (or open quick terminal)
  waits and gets a fresh login shell in that folder, at once when it is in the current space
  (a quick terminal: when its thread is shown there), else when first shown;
  `replace_terminal`'s and `set_quick`'s Go-only `ran` field gives it the "Run again" line
  (`docs/notes/terminal-restore.md`).
* **The first-load import** (`internal/layout/legacy.go`, `legacy_panel.go`,
  `internal/daemon/layout_import.go`): once per home, the first window sends the classic
  window's stored side panel and bottom panel values; the daemon runs a Go port of the old
  store's migrations (pinned to 57 captured cases), and each live thread's side panel tabs
  and terminals become its remembered set, its oldest running shell its quick terminal
  (labelled `slot=quick`). No thread is opened and no terminal ends: the first space stays
  empty and shows the composer. Only terminals alive at import time come over; one a daemon
  restart ended before the import is not carried over. `legacy_import` in `layout_meta` makes it
  run once (`docs/notes/shell-18-legacy-import.md`, `docs/notes/shell-20-cutover.md`).
* **The mock daemon** (`gui/frontend/mock/layout.ts`, `layoutVerbs.ts`) ports the tree,
  space and draft ops and runs them against the same JSON cases; placement rules 2 to 6,
  restore and smart swap are tested in Go only, and the mock simplifies them.

## 15. The public contract

What plugins, pages and scripts are written against: `pluginsdk/pageapi` (operations, records,
values), `pluginsdk` (the Go backend's protocol and the manifest), the page SDK, the bridge of
HTML pages, and the CLI (verbs, flags, `--json`). A name in it cannot be changed later without
breaking somebody, so it has rules, and the same thing is called the same everywhere: who has
learned one part can guess the next.

`cmd/contractlint` holds the declarations to them, in `make go-lint`: it loads the operations,
the command registry and the plugin protocol, and prints `file:line: what is wrong; what to write
instead (rule)`. The protocol it reads from `pluginproto.Methods()`, which gives each method's
direction and its params and result types (a test there keeps every `Method*` constant of
`hostkit` in it), and the manifest from `pluginsdk.Manifest`, as what the plugin's author writes. What the plugin writes, the params of its calls and its answers to the host, is held to the
rules of arguments; what the host writes, to those of results; a type written both ways is a
record, held to the rules of results. A field's doc is its `doc` tag, else its Go comment. A rule
is an entry in `rules.go`, a word one in `words.go`. It refuses every declaration that breaks a
rule; there is no list of exceptions. A rule that is wrong for a name is changed, in `rules.go` or
its word table, with the reason beside it, so that the next name like it is judged the same way.

**The Go module's promise.** A plugin's Go code names what `pluginsdk`, `pluginsdk/plugintest` and
`pluginsdk/pageapi` export, so from v1.0.0 on a version of the module builds what an earlier one of
the same major version built. One major version is for one protocol: v1 for protocol 2, v2 for 3
(`TestModuleVersion`). `pluginsdk/api/*.txt` lists what is promised, each name with its declaration
and, for the first two, what its doc begins with; `TestAPI` fails when a package and its file differ, so
a new name is seen in the diff, and when a name has no doc, a type of `pluginsdk/unstable` shows, or
a variable could be set by whoever imports it. `make sdk-api` writes the files after an addition
and refuses to take a line out; `make sdk-api BREAKING=1` does, which before v1.0.0 is a decision and
after it needs the next major version.

* What only the app uses goes in `internal/`; what the app and the SDK both need and no author
  does goes in `pluginsdk/unstable`, which any release may change. No plugin imports it.
* An operation of `pageapi` that is removed would break the build of a plugin that names it. So an
  operation the app cannot serve any more keeps its declaration, marked Deprecated, and fails with
  `unavailable` until the next major version. The package also has what the app reads the
  declarations with (`Operation`, `Field`); each such name says that it is outside the promise, and
  the file lists them apart, by name only.

* **Values** are lower case with hyphens and without their type's name (`needs-auth`), so that they
  read the same in a page, a flag and a `when`. One idea has one word: `queued` or `pending`,
  `running`, `done`, `failed`, `cancelled`; a thread wants `attention`; a pull request is a `pr`. What GitHub says keeps
  GitHub's word (`timed-out`, `completed`), because people know it from there (`gitHubs`).
  A report is `finished` (and so is what waits for one, `thread.subscribe --until`): its thread is
  idle, the work in it is finished (`kept`).
  `internal/publicvalue` is where a value gets its word and is read back, for pages, flags, wakes
  and `when` facts alike. Protobuf messages, stores, the database and recorded wakes keep the names
  they have, so nothing stored is rewritten; a wake in a transcript from before the words were
  short is read in both spellings. A word that GitHub or Claude Code added since is left out, and
  the rest of the read is still given.
* **What is not set is left out**, never `unspecified`, `""` or `0`: nobody then has to know which
  value means none. A `0`, `false` or `""` that means something stays. A list is always there, `[]`
  when it is empty, so that nobody has to check before going through it. A text that can be `""`,
  as of what somebody wrote, says so in its doc, and `publicrecord.RefuseUnset` has the tests of a
  whole daemon refuse any other.
* **JSON is given as JSON** (`report.data`), not as a text that the page parses. Only what can be cut
  is text, as a tool's `input` and `result`: half a JSON value is none.
* **A name says what its value is**, and what only the app's own window needs is in no record: a
  thread's id is `createdByThreadId`, a plugin's name is `plugin`, and there is no `owner` whose text
  says which kind of owner it is.
* **An id is never another thing's later**, also after a restart: a page keeps one for longer than
  the app runs. One that counts from 1 has something of its run in it (`operation.Journal`).
* **A closed set of values is a type** with `Values()`, not a text whose doc lists them, which no
  page's compiler reads. Two types with the same values are one type, unless those are only the
  states of something that runs.
* **An argument is named for what it names** (`project`, `thread`, `repo`), since it may take more
  than an id. A result has the id (`projectId`); a thing's own is `id`, and so is the argument for
  the one thing that an operation is about. `repo` is always `owner/name`; nothing is a slug.
* **Yes/no names** have no `is` or `has` where a noun or an adjective says it: `draft`, `resolved`,
  `bot`, and in `when` `thread.pr`, as `thread` and `project` say there is one.
* **How far a thing is, is its `state`** (a search, a subagent, a tool call, a notification, a step
  of a setup), and there is one of it. A `status` is only what stands beside a state or what
  somebody says (`name-status`, with the types in `words.go`): what a thread does while its `state`
  says whether its process runs, what its report says, what Git says of a file, what GitHub calls so.
  Something that is not as it should be and still goes on is a `warning`, never `warn`, in a log's
  level as in a card's.
* **Times** end in `At`, or in `Until` if something lasts to then (`snoozedUntil`). A bare `at` is
  only what something is set for (a follow-up, a timer); when it came to be is `createdAt`, and
  anything else has its verb (`archivedAt`, `name-at`). What ran has `startedAt` and `endedAt`,
  whatever it was. A time is RFC 3339 in any offset, and readers compare
  instants: Ember writes the user's.
* **Bytes** are `contents` (base64) with `mime`; text is `text`. Numbers are numbers, never text. A
  token that is only compared is `etag`; `revision` is a number that counts. What a plugin's page
  declares itself (its model, a request's reply) is that JSON as it is (`json.RawMessage`), and so
  is what `data.read` and `data.watch` print, the value of the resource the call names
  (`command.ResourceValue`).
* **A setting's value is the JSON its type says** (`pageapi.SettingData`): a number, a boolean, a text,
  or an array of texts for a `list`, wherever one is given (value, default, option, the value
  another setting depends on). Inside the app it travels as text (`internal/settingvalue` has every
  form of it). On a command line a list is one argument with commas between its items, `""` for the
  empty one, and in `cf.run` an array. The words of the settings follow the rule of values too; their
  keys do not, since they are the names in the user's file.
* **What was fetched** says how fresh it is in the same fields everywhere: `fetchedAt`, `refreshing`
  and `error`.
* **A list that can be cut short** is `{items, more, total?}`, with `next` where it has pages, which
  the next call takes as `after`, so one function can go through any of them. A list that is read
  both ways, as a conversation is from its end back and from an item on, has `before` and `after`
  in place of `more` and `next`: each is there when there are more at its end, and the call takes
  it under the same name. One blob that was cut by its size says
  `truncated`, as everything does that is not whole (`name-truncated`): an item of a conversation,
  a line.
* **There is one way to read on** (`paging`), and what an answer gives is what the next call takes.
  A list goes on with a text, `next` as `after`: a cursor that nobody computes, since a number would
  skip or repeat an entry once the list changed. Where the order can change between two pages
  (`skill.search`, `file.infer`), the cursor also knows the last entry, and the call is refused as
  `changed` when that one is at another place. One text or file goes on with a number, `next` as
  `offset`, and with the `etag` where it could be another one by then (`pr.diff`, `file.read`).
  Output that is read from its end back (`action.run.output`, `terminal.text`) says `before` while
  there is something earlier. All of these are left out where nothing follows, so that a loop
  ends. What to go on from later, when something new has come, is another thing and has another
  name: `mark` (`thread.read`, `file.read`), which is there at the end too. A list without `next`
  has no pages: it says `more`, and who wants more gives a larger `limit` or asks for less.
* **A result that is one list has it in `items`** (`list-named`), also a list that is always whole:
  who can go through one of them can go through each, and it stays so when one is cut short
  later. It is an object, never a bare list (`list-bare`), since an array can gain nothing, not even
  that there is more of it. What is about the list stands beside `items` (`unseen` of
  `notification.list`, `pluginsDir` of `plugin.list`). A result with several lists names each for what
  is in it (`theme.list`, `ember.followup.list`), and so does a record that has a list among its facts
  (`servers` of `thread.mcp`, whose first fact is whether Claude has told them; `entries` of
  `memory.get`, beside its limits). A field that is a list, always whole, is an array, and the
  lint refuses one whose doc ends it at some number ("at most 20").
* **A yes/no flag that is given is a value.** `--open=false` closes, however often it is said; only
  a call without the flag toggles, where a verb toggles at all. So one yes/no is one flag, never two
  for its two sides (`flag-pair`): with `--close` beside `--open`, nobody can guess what
  `--open=false` does.
* **A yes/no is named for its yes** (`flag-negative`): `--on=false`, `--clone=false` and
  `--requested=false`, not `--off`, `--no-clone` or `--withdraw`. `--no-project` beside `--project`
  is another matter: it chooses none, where the other names one.
* **A filter means one thing in every list** (`filter`). A yes/no asks what its name asks: `pinned`,
  `snoozed` and `sidebar` give with true only those that are, with false only the others, and without
  it both. What a list leaves out by itself is no yes/no, since true reads as "these too" and as "only
  these", and a wrong guess was a wrong answer and no error: `archived`, `resident` and the like take
  `include` or `only` (`pageapi.Inclusion`). `all` leaves nothing out. Several of something are a
  list (`labels`), on a command line a flag that is given more than once or with commas between. An
  empty list is `""` where one is set, and no word stands for it (`empty-word`).
* **The thing acted on comes first**, then what is done to it: `space rename <space> <name>`
  (`thing-first`). A thread's verbs take theirs as `--id`, since it is mostly the caller's own.
* **What a verb starts, another verb ends** (`thread.snooze`, `thread.unsnooze`), and one alone: no
  flag of the first does it too.
* **A thing has one shape, wherever it comes from.** A commit is a `Commit` from git and from GitHub
  (`sha`, `subject`, `author` with `name`, `email` and `login`, `authoredAt`, `committedAt`), and what
  only a checkout knows is beside it (`CheckoutCommit`). GitHub keeps its words for values (above),
  not for the names of fields that git has too: its `headline` is the `subject`, so that one component
  shows either. Somebody whose account was deleted is left out, wherever a person can be.
  What a thread waits for is a `WaitTarget`, in subscriptions and in snoozes: its `kind`, and the
  parts that say which one it is (`repo` and `number`, `plugin` and `event`), never one text whose
  form depends on the kind.
* **A type is named for what it is** (`PullRequest`), not for the call that gives it, because the next
  call gives it too.
* **One read has one name.** What a page reads as `theme.get` the CLI reads as `theme get`, and no two
  reads give the same record (`read-twin`): the threads of a plugin are `thread.list` with its name,
  not a verb of their own. A read of one thing is `<thing>.get` and one of many `<thing>.list`;
  `show` takes somebody somewhere (`pr.show`, `diff.show`), so nothing that only reads is called that
  (`read-show`). A name that is a part of another's family is under it (`thread.snooze.events`, beside
  `thread.snooze`). Two reads of the same subject with different records are two things and keep two
  names: `thread.transcript` is what a page draws, `thread.read` a log that an agent reads.
* **Same name, same thing.** A command and a page operation that share a name take the same arguments
  (`headSha` is `--head-sha`), with the same defaults, and give the same JSON. A flag that makes sense
  at a command line alone (`--follow`) says so with `CLIOnly`. What only the app sets is no part of
  the contract and is marked `Internal` (§7): a flag whose doc says that the app sets it is refused
  (`command-internal`). Every command declares what `--json`
  prints (`Command.JSON`, checked on each `Invoke` in a test). That is never a protobuf message:
  those change with the app's insides. A command's text and its `--json` come from one answer, so
  the two never disagree: a command with a read of its name (or that lists what a read lists)
  asks that read once and builds its text from the read's value (`readOnce` in
  `internal/command/same_read.go`), or makes both of one answer of the app with the read's own
  converter in `internal/publicrecord` (`thread.get`, `thread.search`, `ember.board`). What the
  text would show and the read lacks is either added to the read, when a page would want it too,
  or left out of the text. A command that makes or changes a thing prints it as the change answered it
  when that answer is the record (a thread, a project, a workspace: `publicrecord`), else as the
  read of it has it, read through the same operations (`changed` over `readOperation`). A change
  that is made never fails because that read did: the command then succeeds with its text, no
  JSON and a warning naming the read, so that a caller does not make the change again. A command
  that gives a record a read has (a thread, a transcript item) builds it with
  `internal/publicrecord`, which the reads use too. Both are written by `publicrecord.Encode`: a
  list is never null and a time is spelled as protojson does, in the offset it was given: a record
  of the app's own is in UTC, Ember's in the user's zone, and a read and its command agree. The
  one exception is `events --json`, the daemon's internal events as they are: diagnostic output
  without a promise, and its help says so.
* **A failed call with `--json` prints one object**, `{"error", "code", "data"?}`, on stdout: the
  message, why it failed in the codes of `pluginsdk/pageapi/errors.go`, as a page gets them, and
  what the command declares, if it has that all the same (which threads of several were archived,
  what `page.check` found, what an action printed). Stdout has what the command declares if and only
  if the exit code is 0. `cli.finish` (`cmd/code-foundry/failure.go`) prints every failure, so a
  verb cannot have a form of its own; the daemon says with `CommandFailed.code` why a command's own
  failure was one.
* **Exit codes say what a script has to know**; the rest is the `code`:

  | Exit code | Meaning |
  |---|---|
  | 0 | done |
  | 1 | failed, not found, refused, declined |
  | 2 | the call itself is wrong: the same one fails again |
  | 3 | the command asks first and nobody was there to answer: nothing was done (`confirmation-required`) |
  | 124 | timed out, as `timeout(1)` says it |
  | 125 | a verb that ends with a program's exit code (`action.run --wait`, `action.wait`) failed itself |

  In the verbs of the last row every other code is the program's, also 2, 3 and 124
  (`programExits`). What a plugin's command returns as its `ExitCode` is passed on too; its author is
  told to leave the codes above to the CLI. `code-foundry daemon` exits 75 when another one
  has the lock.
* **One client.** A page reads, watches, invokes and fetches the same way in a plugin (`cfView`) and
  in an HTML page (`window.cf`), with one result: `{ok: true, data, message?}` or
  `{ok: false, code, error, data?}` (a failed read or watch keeps its last value), the codes
  declared in `pluginsdk/pageapi/errors.go` (§13). An HTML page also has `cf.run` for the verbs
  that are no operation: it answers `invalid` for one that is, and names the call
  (`runsAsOperation`), so that a name has one set of arguments in a page. A plugin backend gets no daemon token: what it needs is a public
  operation or a host call.
* **A version says what it was written for.** A plugin's manifest has `protocol: 2`
  (`pluginsdk.ProtocolVersion`, §10), an HTML page loads its files from `/cf/v1/` (an
  older self-contained one starts with `<!-- cf:artifact v1 -->`, §13). What was written for another version fails in the open: the
  plugin is kept, not started, and says it needs an update; the page is shown and says so once it
  asks the app for something. Nothing old is read as if it were new, and there are no aliases
  for old names. The one exception is what a page loads: the addresses without a version serve v1,
  which is what they always meant, since pages are files on the user's disk that live for years.

The checker sees what is declared. Three things it cannot: the values that a `when` fact or a wake's
payload gets at runtime, a default that is only in an operation's doc if it is no number, and
whether what is given back (`next`, `etag`) is used as its name says.
