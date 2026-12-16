# The plugin protocol

{{cf.provenance}}

`pluginsdk.Serve` implements all of this; read it to know what the host does and when.
The method names are constants in `pluginsdk` (`MethodSurfaceOpen`, …) and every params
and result type is a Go type there (`go doc github.com/alexwaumann/code-foundry/pluginsdk`).

## Wire

- JSON-RPC 2.0, one JSON object per line (UTF-8, `\n`-terminated, no Content-Length
  headers), host → plugin on the plugin's stdin, plugin → host on its stdout.
- stdout carries the protocol only. Logs go to stderr (every line lands in the plugin's
  log) or through the `log` notification (`h.Log()`). `Serve` points `os.Stdout` at stderr,
  so a stray `fmt.Println` is logged instead of breaking the stream.
- A line may be up to 4 MiB; a longer one is skipped. Each side queues at most 4 MiB for
  the other: a plugin that stops reading its stdin is restarted.
- Both sides send requests and notifications. The SDK runs each incoming request on its
  own goroutine (handlers run concurrently) and the notifications in order on one
  goroutine (`OnEvent`, visibility, close: return quickly). A panicking handler answers
  -32603 and the plugin keeps running.

## The process

- Started from `exec` with the **package folder as working directory** and a minimal
  environment: `PATH`, `HOME`, `USER`, `LOGNAME`, `SHELL`, `TMPDIR`, `LANG`, `LC_*`, `TZ`,
  `SSH_AUTH_SOCK`, plus `CODE_FOUNDRY_PLUGIN` (its name), `CODE_FOUNDRY_PLUGIN_DIR` (the
  package folder) and `CODE_FOUNDRY_PLUGIN_DATA` (its own state folder,
  `<Code Foundry home>/plugin-data/<name>`, usually `~/.code-foundry/plugin-data/<name>`,
  0700, kept across updates; `h.DataDir()`). With
  `"permissions": {"api": true}` in the manifest also `CODE_FOUNDRY_ENDPOINT` and `CODE_FOUNDRY_TOKEN`. Never a thread id: the
  thread comes with each call's context.
- A tool the plugin runs (`gh`, `git`) is found on that PATH; it inherits the user's `gh`
  login through HOME. That PATH is the daemon's: when the app started the daemon it may
  lack Homebrew or a language version manager, so run the user's project tools (`go test`,
  `npm test`) through their login shell, `$SHELL -lc "<command>"`, as project actions do.

## Lifecycle

1. The host starts the process and sends `initialize` (request, 5 s):
   `{protocol: 1, host: {version, capabilities}, plugin: {name, dir, dataDir, granted, dev}, flags}`.
   The plugin answers `{protocol: 1, capabilities: [...]}`. `granted` has every permission
   set, for plugins that still read it. `Host.Name()`, `Dir()`,
   `DataDir()`, `Dev()`, `HostVersion()`, `HasCapability()` and `Flags()`
   (deprecated) read it.
2. `initialized` (notification): the plugin is running. `Plugin.Init` runs now, on its own
   goroutine: subscribe, push the session environment, set context facts. An error from
   Init ends `Serve`, which the host counts as a crash. Until Init returns, `Serve` holds
   back everything else the host sends but `ping` and `shutdown`: the wake replay,
   `wake/armed`, events, terminal exits, commands, surface opens and acts wait and then
   reach their handlers, the notifications in the order they came. So Init must not wait
   for one of them (a command, an event, a terminal's exit). A plugin speaking the
   protocol without the SDK should do the same.
3. Commands, surfaces, acts and events arrive while it runs. `ping` every 30 s (5 s to
   answer); two missed pings and the host restarts it.
4. `shutdown` (request, 2 s; `Plugin.Shutdown` gets 1.5 s), then the plugin exits. If it
   does not: stdin closed, then SIGTERM to its process group, then SIGKILL, 2 s apart.

**Crashes.** The process exiting while it should run (Init failing included), not
answering `initialize` in 5 s, two missed pings, or a full stdin queue is a crash. The
host restarts it after 1, 2, 4, … up to 60 s; 5 crashes within 10 minutes and it is
**failed** until `code-foundry plugin restart <name>` (10 minutes of running forgives
the count). A dev plugin (`plugin dev`) restarts within 2 s and never fails. A protocol
the host does not speak or a missing or non-executable `exec[0]` fails at once (a dev
plugin keeps retrying: you are about to build it). While it is down its commands stay
listed and fail with the reason; its surfaces say so.

**Rebuilds.** With `plugin dev --watch`, each successful build is a `shutdown` and a
start: a new process, `initialize` again, and `surface/open` again for every surface
someone has open (it shows the last view as updating meanwhile). Keep nothing in memory
that must outlive a rebuild; `CODE_FOUNDRY_PLUGIN_DATA` does. A failed build changes
nothing: the old process keeps running.

## Host → plugin

| Method | Kind (timeout) | Params → result | SDK |
|---|---|---|---|
| `initialize` | request (5 s) | `InitializeParams` → `InitializeResult` | Serve |
| `initialized` | notification | `{}` | `Plugin.Init` |
| `ping` | request (5 s) | `{}` → `{}` | Serve |
| `shutdown` | request (2 s) | `{}` → `{}` | `Plugin.Shutdown` |
| `command/invoke` | request (the command's `timeoutSeconds`) | `CommandRequest{command, args, context}` → `CommandResult{message, json, exitCode}` | `Plugin.Commands[command]` |
| `surface/open` | request (5 s) | `SurfaceOpen{instance, surface, context, facts}` → `{}` | `Plugin.Surfaces[surface]` |
| `surface/visibility` | notification | `{instance, visible}`: viewers went from none to some (also right after open) or back | `Surface.Visibility` |
| `surface/close` | notification | `{instance, reason}`: `idle` (no viewer for 10 minutes), `context_gone` (thread archived or removed, project removed), `unavailable` (the `when` stopped holding) | `Surface.Close(reason)`; the SDK adds `shutdown` and `reopened` |
| `surface/act` | request (10 s) | `SurfaceAct{instance, context, version, kind, action, key, data, field, value, values}` → `{}` | `Surface.Act` |
| `events/event` | notification | `Event{subscription, snapshot, event}` | `Plugin.OnEvent` |
| `terminal/exited` | notification | `{terminalId, exitCode}`: one of its terminals' process exited | `Plugin.OnTerminalExit` |
| `secret/changed` | notification | `{key, deleted: true}`: the user deleted one of its secrets | `Plugin.OnSecretChanged` |
| `wake/subscribed` | notification | `{subscription, source, args, context, repeat, rearm}`: a thread subscribed to a wake source; every live one again after each `initialized`, with `rearm: true` | `Plugin.OnWakeSubscribed` |
| `wake/armed` | notification | `{count}`: once after each `initialized`'s replay (also when `count` is 0), before any new subscription; a remembered subscription not replayed ended while the plugin was down | `Plugin.OnWakeArmed` |
| `wake/unsubscribed` | notification | `{subscription, source}`: it went (unsubscribed, a one-shot fired, its thread archived) | `Plugin.OnWakeUnsubscribed` |

After `surface/open` the plugin sends the instance's view with `view/update` within 10 s
(else the host shows "not responding"); a view sent before it answers the open counts, so
render inside the factory. A surface that fetches renders a "Loading" view there (a
`progress` node) and the data from a goroutine; viewers, and `plugin surface`, see the
first view first. An error from the factory or from `Act` is shown to the user
(the CLI's `plugin act` prints it and exits 1).

## Plugin → host

| Method | Kind | Params → result | SDK |
|---|---|---|---|
| `log` | notification | `{level: debug\|info\|warn\|error, msg, attrs}` | `h.Log()` (slog) |
| `host/invoke` | request | `{command, args, context, confirm: never\|ask\|yes}` → `CommandResult` | `Invoke`, `InvokeAsk`, `InvokeYes` |
| `secret/get` / `set` / `delete` / `list` | request | `{key}` → `{value, found}`; `{key, value}`; `{key}`; → `{secrets: [{key, updatedAt}]}` | `h.Secrets()` |
| `surface/companion` | request | `{instance, op, task}` → `{state, retained}` | `h.Companion(ctx, instance, op, task)` |
| `view/update` | request (or notification) | `{instance, view}` → `{version}` | `UpdateView` |
| `view/append` | request (or notification) | `{instance, key, text \| lines}` → `{version}` | `AppendLog`, `AppendLogLines` |
| `view/toast` | notification | `{instance?, level: success\|info\|attention\|error, text, description?}`: text is the title; success and description need capability `view.toast.description` (an older host shows success as info, drops description) | `Toast`, `ToastIn`, `ToastWith` |
| `context/set` | notification | `{key, value, threadId? \| projectId?}` | `SetContext` |
| `thread/setFlag` (deprecated: a notification naming the thread; `removals.md`) | request | `{threadId, level, reason, untilSeen}` → `{changed}` | `SetFlag` |
| `events/subscribe` | request | `{sources}` → `{subscription}` | `Subscribe` |
| `events/unsubscribe` | request | `{subscription}` → `{}` | `Unsubscribe` |
| `data/read` | request | `{resource, args, select}` → `{data}` (capability `data`, as the next three; `reads.md`) | `Read` |
| `data/watch` / `unwatch` | request | `{resource, args, select}` → `{watch}`; `{watch}` → `{}` | `Watch` |
| `data/next` | request | `{watch}` → `{data}` or `{error, code, data?}` (`data` is then the last good value, still to be shown): answered once the watch has a value it has not given yet, with the newest. Ask again after each | `Watch` |
| `session/setEnvironment` | request | `{env, pathPrepend, addDirs, scope}` → `{applied, issues}` | `SetEnvironment` |
| `thread/create` | request | `{title, cwd, projectId, addDirs, env, model, effort, permissionMode, prompt}` → `{threadId}` | `CreateThread` |
| `thread/send` / `archive` / `list` | request | `{threadId, text}`; `{threadId}`; `{}` → `{threads: [PluginThread]}` | `SendThread`, `ArchiveThread`, `Threads` |
| `terminal/create` | request | `{argv, cwd, env, title}` → `{terminalId}` | `CreateTerminal` |
| `terminal/close` / `list` | request | `{terminalId}`; `{}` → `{terminals: [PluginTerminal]}` | `CloseTerminal`, `Terminals` |
| `terminal/read` | request | `{terminalId, maxBytes, scrollback}` → `{text, truncated, lines}`: its screen as plain text, with `scrollback` the scrollback and the screen (capability `terminal.scrollback`); no trailing newline, `lines` counted (screen reads too since pluginsdk v0.2.1) | `ReadTerminal`, `ReadTerminalWith` |
| `wake/fire` | request | `{source, match, title, payload, notification?}` → `{delivered, notification?}`: an attached notification is raised only when no thread got the wake, unless time-sensitive (its outcome is `routed` when not raised) | `FireWake`, `FireWakeNotify` |
| `notification/post` | request | `{key?, level?, timeSensitive?, title, body?, threadId?, showAt?, actions?}` → `{id, key, outcome, status}` (capability `notifications`) | `Notify` |
| `notification/withdraw` | request | `{key}` → `{withdrawn}` | `WithdrawNotification` |

What each does and its limits: `host-api.md`, `events.md`, `wakes.md`, `owned.md`. A method this host does not
serve answers -32601.

## Errors

| Code | `pluginsdk` constant | Meaning |
|---|---|---|
| -32700, -32600 | `CodeParseError`, `CodeInvalidRequest` | malformed line or message |
| -32601 | `CodeMethodNotFound` | unknown method, or one this host does not serve |
| -32602 | `CodeInvalidParams` | bad params; a refused view (the message names each problem); from a command: a bad argument (Connect `InvalidArgument`; the CLI prints it and exits 1) |
| -32603 | `CodeInternal` | any other error, a panic |
| -32001 | `CodePermissionDenied` | the call is never open to a plugin (a `plugin.<verb>` management command) |
| -32002 | `CodeUnavailable` | not available in that context (the message says why), an archived thread |
| -32003 | `CodeConfirmationRequired` | the command asks the user first (`data.message`); use `InvokeAsk`, or `InvokeYes` (`host-api.md`). With `data.args`, only those arguments answer it |
| -32004 | `CodeNotFound` | no such command, surface, instance or thread |
| -32005 | `CodeRateLimited` | too fast (flags, toasts) |

The error of a `data/read` or `data/watch` has the resource's own `code` in its data (`reads.md`).

A handler returns `pluginsdk.NewError(code, format, ...)` to choose the code; any other
error is -32603 with its message. A wrapped error keeps the code of the `*pluginsdk.Error`
inside and sends the whole text: `fmt.Errorf("sending the log: %w", err)` around a refused
`Invoke` reaches the user as "sending the log: …" with the refusal's own code. `pluginsdk.ErrorCode(err)` reads a returned error's
code; `pluginsdk.ErrClosed` means the host went away (Serve is ending).

## Capabilities

`initialize` lists what the host supports, so a plugin can work with older and newer
hosts: `invoke`, `invoke.ask`, `invoke.yes`, `secrets`, `log`, `surfaces`, `surface.companion.v1`, `view.v1`, `view.page.v1` (inline), `view.page.packaged.v1` (surface entry, see `pages.md`), `view.append`,
`view.node.<kind>` for each node kind it renders, `view.tabs`, `view.fieldset`,
`view.optionsSource`, `view.duration`, `view.hint`, `view.input.multiline`,
`view.input.number`, `view.input.live`, `view.select.search`, `view.input.date`, `view.log.ansi`, `context`, `events`, `flags`, `sessionEnv`,
`threads`, `terminals`, `act.context`, `wakes`, `view.toast.description`, `data`. Check `h.HasCapability("view.node.thread")` before
relying on something newer than protocol 1's first release.

## Without the SDK

Any language works: the handshake as the host sends it, then one command.

```
→ {"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocol":1,"host":{"version":"v0.20.0","capabilities":["invoke","log"]},"plugin":{"name":"echo","dir":"/Users/a/.code-foundry/plugins/echo","dataDir":"/Users/a/.code-foundry/plugin-data/echo","granted":{}}}}
← {"jsonrpc":"2.0","id":1,"result":{"protocol":1,"capabilities":["ping"]}}
→ {"jsonrpc":"2.0","method":"initialized","params":{}}
→ {"jsonrpc":"2.0","id":2,"method":"command/invoke","params":{"command":"say","args":{"text":"hi"},"context":{"threadId":"s-1f2e3d4c5b6a"}}}
← {"jsonrpc":"2.0","method":"log","params":{"level":"info","msg":"said","attrs":{"n":1}}}
← {"jsonrpc":"2.0","id":2,"result":{"message":"hi"}}
→ {"jsonrpc":"2.0","id":3,"method":"shutdown","params":{}}
← {"jsonrpc":"2.0","id":3,"result":{}}
```
