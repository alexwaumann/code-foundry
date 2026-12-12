# plugin.json

{{cf.provenance}}

The manifest sits at the root of the plugin's folder (the package directory). The host
reads it before running anything: for the consent text, the command list, and the
commands and surfaces that stay listed while the plugin is down. `pluginsdk.Manifest` is
its Go type; `pluginsdk.LoadManifest(data)` parses and validates it as the host does
(the example's `TestManifest` runs it). Unknown fields are warnings, never errors: they
show in `code-foundry plugin list`'s NOTE column.

```json
{
  "name": "gh-actions",
  "displayName": "GitHub Actions",
  "version": "0.1.0",
  "description": "Runs, jobs and failed-step logs for the selected thread's pull request.",
  "protocol": 1,
  "uiVersion": 2,
  "exec": ["bin/gh-actions"],
  "permissions": {
    "commands": ["thread.send", "pr.checks"],
    "events": ["gh"],
    "notifications": true
  },
  "commands": [
    {
      "name": "rerun-failed",
      "title": "Rerun Failed Jobs",
      "description": "Rerun the failed jobs of the thread's pull request's latest run.",
      "when": "\"github-actions\" in pr.checks.provider",
      "timeoutSeconds": 60,
      "args": [{ "name": "thread", "context": "thread", "description": "The thread (default: the active one)" }]
    },
    {
      "name": "cancel",
      "title": "Cancel Run",
      "confirm": "Cancel run {run}?",
      "args": [{ "name": "run", "required": true, "positional": true, "description": "Run id" }]
    }
  ],
  "surfaces": [
    {
      "id": "runs",
      "entry": "ui/index.html",
      "title": "Actions",
      "icon": "workflow",
      "scope": "pr",
      "when": "\"github-actions\" in pr.checks.provider"
    }
  ]
}
```

## Top level

| Field | Rules |
|---|---|
| `name` | Required. `[a-z0-9][a-z0-9-]{0,63}`; with commands or surfaces also a command segment: a letter first, no double or trailing hyphen (`gh-actions`, not `1password` or `gh--x`). Not one of the host's verbs: {{cf.reservedNames}}. It is the folder name under `~/.code-foundry/plugins`, the command prefix `plugin.<name>.` and the registry entry's name. |
| `displayName` | Up to 60 characters; shown in lists, as the palette group of its commands and as the source of its notifications. Default: `name`. |
| `version` | Required. Strict semantic version without a leading `v`: `0.1.0`, `1.0.0-rc.1`. The release tag is `v<version>`. |
| `description` | Up to 300 characters; shown in the consent dialog and the registry. |
| `protocol` | Required. Keep it at `1`. |
| `uiVersion` | Declare `2` for new surfaces. Omit for backend-only packages. Missing or `1` on a UI plugin enters the deprecated compatibility path. Follow the migration guide in `pages.md`. |
| `minHostVersion` | Optional. The oldest Code Foundry this version runs on, strict semver without a `v`: `"0.31.0"`. Set it when the version uses something a Code Foundry release added (a host command, a view node, an SDK call). An older Code Foundry does not install it, does not offer it as an update (the plugin's row says what it needs) and does not start it. A development build of Code Foundry runs anything; a tip build (`v0.31.0-tip.4`) counts as the release it is built towards (`0.31.0`). Absent: any. `code-foundry version` prints the running one. |
| `exec` | Omit for frontend-only packages and set `entry` on every surface. Otherwise give the argv the host starts. A path like `bin/gh-actions` must stay inside the package. A bare word like `python3` is looked up on PATH. |
| `permissions` | What the plugin may do through the host (below). `{}` asks for nothing; the user still consents once to running the plugin at all. |
| `commands` | Up to 100 (below). |
| `surfaces` | Up to 20 (below). |
| `wakes` | Up to 50 wake sources (`wakes.md`). |

## Permissions

The keys are fixed (the registry entry repeats the block exactly); a missing key reads
false or empty. The user sees them in words before the plugin first runs, and again
whenever a new version asks for more (the plugin is disabled until they agree).

| Key | Type | Grants |
|---|---|---|
| `commands` | names or globs | Frontend-only packages use exact names from `pages.md`. Executables can use `Host.Invoke` and view command buttons for these host commands. Globs over dotted names: `*` within a segment, `**` across (`"thread.send"`, `"view.open.*"`, `"action.**"`). `plugin.<verb>` management commands are refused whatever the globs. The list: `reference/host-commands.md` and `reference/host-commands-thread-view.md`. |
| `events` | sources | `Host.Subscribe` to these event sources: {{cf.eventSources}}. |
| `threadStatus` | bool | `Host.SetFlag` (deprecated: `removals.md`), which the host shows as a notification naming the thread. A new plugin asks for `notifications`. |
| `notifications` | bool | `Host.Notify`, `WithdrawNotification`, `FireWakeNotify`: notifications in the bell, whose buttons run the plugin's commands, send to or start a thread, or open a link (`host-api.md`). |
| `sessionEnv` | bool | `Host.SetEnvironment`: env, PATH entries and `--add-dir`s for new Claude threads. |
| `secrets` | bool | `Host.Secrets()` and form secret inputs with `store`: the plugin's own Keychain namespace. |
| `threads` | bool | Plugin-owned Claude threads (`CreateThread`, `thread` node; `owned.md`). |
| `terminals` | bool | Plugin-owned terminals (`CreateTerminal`, `terminal` node). |
| `api` | bool | The daemon's endpoint and token in `CODE_FOUNDRY_ENDPOINT` / `CODE_FOUNDRY_TOKEN`: full control of Code Foundry, other plugins included (the API cannot tell a plugin from the user). Avoid; the consent text warns the user. |

Task terminals use exact entries in `permissions.commands` for both frontend-only
and executable plugins. Request "companion.open" to create or reuse a user shell.
The optional "companion.focus", "companion.status" and "companion.detach" grants
are independent. Command globs do not confer these grants. See `pages.md` for
the task key and lifecycle. Use `Host.Companion` in Go.

## Commands

Each becomes `plugin.<name>.<command>`: a palette entry under the display name, and
`code-foundry plugin <name> <command>` on the CLI, a dotted name with spaces
(`run.rerun-failed` is `code-foundry plugin ci run rerun-failed`; the dotted form
`plugin.ci.run.rerun-failed` works too). The plugin handles it in
`Plugin.Commands["run.rerun-failed"]`.

| Field | Rules |
|---|---|
| `name` | Required. Dotted kebab-case segments: `greet`, `run.rerun-failed`. `show` and `show.*` are reserved (each surface gets `plugin.<name>.show.<surface>`). |
| `title` | Required, up to 80 characters, Title Case ("Rerun Failed Jobs"). The palette entry. |
| `description` | One or two sentences; the CLI's help and the palette's detail. |
| `when` | A clause (below) deciding where the command is available; elsewhere it is unavailable, and running it says why. Default: always. |
| `confirm` | Makes it ask first: the host shows this text and runs it only on yes; the CLI needs `--yes`. The plugin never confirms for the user. `{arg}` placeholders take the arg's value after defaults (a bool `true`/`false`); an arg neither given nor defaulted shows `(none)`. The text is rendered before the plugin runs, so it cannot name what the plugin would pick ("the newest run"): word it to read well with `(none)`, or leave the placeholder out. |
| `timeoutSeconds` | How long one run may take: default 30, at most 600. |
| `args` | Below. |

Args (`pluginsdk.ArgSpec`); values reach the handler as strings in `req.Args`
(`req.Arg("name")`), defaults applied; an arg neither given nor defaulted is absent.

| Field | Rules |
|---|---|
| `name` | Required, kebab case; also the CLI flag (`--until-seen`). Reserved: {{cf.reservedArgs}}. |
| `type` | `string` (default), `bool` ("true"/"false"), `int`, `enum`, `path`. The host validates before the plugin sees it. |
| `enum` | The values of an `enum` arg (required for one, refused for others). |
| `default` | A default value (in `enum` for an enum). Not with `required`. |
| `required` | The command refuses to run without it. |
| `positional` | Also takes a bare word on the CLI, in declaration order: `plugin gh-actions cancel 123`. One word each: quote text with spaces (`plugin notes add "buy milk"`). |
| `context` | `thread`, `project`, `worktree` or `terminal` (string and path args only): defaults to the caller's active one (the GUI's selection, `--context-thread` on the CLI, or `$CODE_FOUNDRY_THREAD` in a thread). A thread or terminal id given as a unique suffix (`c820`) is resolved to the full id, also in `req.Context`. A view's command button fills it from the panel's context, so its `args` can leave it out. |
| `description` | The flag's help. |

The command also gets the caller's context in `req.Context` (`ThreadID`, `ProjectID`,
`WorktreePath`, `TerminalID`, `WorkspaceID`, `View`), whatever its args. Only a context
arg resolves id suffixes: a command that reads `req.Context.ThreadID` without declaring a
`context: thread` arg gets `--context-thread` exactly as typed, so declare the arg when a
command acts on a thread. A result's
`Message` is what the CLI prints and the GUI toasts; `JSON` is `--json`'s output;
`ExitCode` the CLI's exit status. Return an error to fail: its message is the CLI's
error, printed as it is (`code-foundry plugin.<name>.<command>: <message>`, exit 1), and
the GUI's error toast. `pluginsdk.NewError(pluginsdk.CodeInvalidParams, ...)` marks it a
bad argument (Connect `InvalidArgument` for API callers, `FailedPrecondition` for any
other error); the CLI still exits 1. Exit 2 is only for the CLI's own usage errors (an
unknown flag, a missing required arg). While the plugin is not running its commands fail
the same way, with what to do: "plugin <name> is failed (…); run `code-foundry plugin
restart <name>`".

## Surfaces

A frontend-only surface loads its packaged page while mounted. See `pages.md`.
An executable surface can send host components, a custom page or both
(`reference/primitives.md`). One **instance** exists per scope value; the host opens it
when someone first looks (`surface/open` → `Plugin.Surfaces[<id>]`) and closes it
(`Surface.Close(reason)`) 10 minutes after the last viewer left (`idle`), or at once when
its thread is archived or removed or its project removed (`context_gone`) or its `when`
stops holding (`unavailable`; it opens afresh when the clause holds again). What a
Surface holds goes with it: keep state the user would miss (the selected run, a filter)
in the plugin, keyed by thread, project or pull request, and restore it on the next open.
The context carries ids and one path: `WorktreePath`, the folder the thread works in.

| Field | Rules |
|---|---|
| `id` | Required, kebab case, unique. |
| `preferenceVersion` | Optional unsigned integer. Bump it when this surface's saved preferences need a reset. See `pages.md`. |
| `entry` | A panel HTML path like `ui/index.html`. Required for every UI 2 surface, including those backed by an executable. See `pages.md`. |
| `title` | Required, up to 80 characters: the tab's title and `Show <title>` in the palette. |
| `icon` | A lucide icon name from the list below; any other name draws a plain circle. |
| `scope` | What one instance is for (below). Choose per surface. Use `global` to open independently, `thread` (the default) to link to a thread. A plugin can provide either, both or several of each. |
| `placement` | `["panel"]` (default): a tab in a pane of the window (the name is the old side panel's). UI 2 accepts panel placement only. |
| `when` | A clause; the surface is offered only where it holds (and its scope's context exists). |

| Scope | One instance per | Context the plugin gets (`SurfaceOpen.Context`) | Debug it with |
|---|---|---|---|
| `global` | Code Foundry | nothing | `plugin surface <name> <id>` |
| `thread` | thread | the thread, its project, worktree, workspace | `--thread <id>` (default: yours) |
| `project` | project | the project | `--project <id>` |
| `worktree` | worktree | the worktree | `--context-worktree <path>` |
| `pr` | pull request (`owner/repo#n`) | the opening thread's context, and `Facts["pr"] = {"repo","number","url"}` | `--thread <id>` of a thread with a pull request |

`plugin surface` and `plugin act` take `--thread <id>` (a unique suffix works) or
`--project <id>`; the global `--context-thread` works too.

**One instance, many viewers.** A `pr` instance serves every thread on that pull request,
but its `SurfaceOpen.Context` is the first opener's thread (the same holds for a `project`
or `global` surface shown beside different threads). So an event that acts on "this
thread" (send a failure to Claude) must read the thread from `act.Context`, the acting
tab's, never from the open. A **command button** works too: the host runs it with the
viewing tab's context, so the command's `context: thread` arg is the thread the user is
looking at.
Command args travel inside the view (its 256 KB budget; an event's `data` is capped at
1 KB): pass an id the command can look up (a run id, a job id), not the text itself.

The instance id is `<plugin>/<surface>/<scope id>` (`gh-actions/runs/pr:octo/app#12`,
`minimal/status/thread:s-1f2e3d4c5b6a`). `SurfaceOpen.Facts` also carries the value of
every fact the surface's `when` clause reads. Each surface gets a command
`plugin.<name>.show.<id>` (`code-foundry plugin <name> show <id>`), available exactly where
the surface is. A thread or pr surface opens as a tab linked to the thread, placed beside it
by the app's rules; a second call finds that tab. It leaves the user's focus where it is:
pass `--focus` only when the user asked to be taken there. Other scopes go to the windows.

## Icons

Header and surface icons, glyphs, buttons and notices take any lucide icon by its kebab name
(`refresh-cw`); any other name draws a plain circle. Check one with `ui.KnownIcon(name)`, or
`grep -o "[a-z0-9-]*git[a-z0-9-]*" reference/icons.md` for names with a word in them.

## When clauses

```
expr    := or ;  or := and ("||" and)* ;  and := unary ("&&" unary)*
unary   := "!" unary | "(" expr ")" | operand [op operand]
op      := "==" | "!=" | "=~" | "in"
operand := fact | "str" | 'str' | number | true | false | null | [literal, ...] | /re2/
fact    := segment ("." segment)*        segment := [A-Za-z_][A-Za-z0-9_-]*
```

- A bare operand is true unless it is null, false, "", 0 or [].
- `==` / `!=` compare like kinds; with a list on either side, `==` holds if any element
  matches, `!=` if none does. `=~` takes a regular expression on the right:
  `project.slug =~ /^acme\//`. Comparisons do not chain.
- `x in y`: any element of x equals any element of y (a scalar is a one-element list):
  `"github-actions" in pr.checks.provider`, `project.slug in ["acme/api", "acme/web"]`.
- Facts about pull request checks are fetched lazily, the first time a clause reads them
  for a thread: until they arrive the clause is "not known yet" (unavailable: `plugin
  surface` fails with `not known yet (…waits on a pull request's checks)`, `plugin list`
  shows the surface as `unknown`); retry a few seconds later. Once known they are fetched
  again when the GitHub poll sees the pull request's head or checks move (at the latest
  every 10 minutes), and availability is re-announced when they changed. A new thread's branch is matched to its pull
  request by the next GitHub poll (up to a minute with the app open). `unknown && false`
  is false, `unknown || true` is true.
- A clause that does not parse is a plugin issue (NOTE column) and its command or surface
  is never available.

Host facts (this build): {{cf.facts}}.

| Fact | Value |
|---|---|
| `view` | the view the user is in |
| `thread`, `thread.id`, `thread.branch` | a known thread is active; its id and branch |
| `thread.state`, `thread.status` | its process (`starting`, `connected`, `closing`, `disconnected`) and its status (`busy`, `idle`, `needs attention`, `error`) |
| `thread.hasPr`, `thread.pr.url` (list), `thread.pr.number`, `thread.pr.repo` | the thread's pull requests: its branch's first, then ones Claude linked |
| `project`, `project.id`, `.name`, `.slug` (`owner/repo`), `.git` | the context's project, else the thread's |
| `workspace`, `workspace.id` | the context's workspace, else the thread's |
| `pr.checks` (any), `pr.checks.provider`, `.app`, `.name`, `.workflow`, `.url`, `.conclusion` (lists) | the checks of the thread's first pull request. `provider` is the GitHub App's slug (`github-actions`), `github-actions` for an Actions URL, else `status` (a commit status: Jenkins and other external CI); `pluginsdk.CheckProvider` computes it the same way |
| `<plugin>.<key>` | what a plugin set with `Host.SetContext` (`reference/host-api.md`): the thread's value, else the project's, else the global one |

Examples: `thread.hasPr`, `project.slug == "acme/api"`, `!thread || thread.status == "idle"`,
`gh-actions.failing` (a fact the plugin sets per thread), `"status" in pr.checks.provider
&& pr.checks.url =~ /jenkins\.acme\.com/`.

Check availability from the CLI: `code-foundry commands --context-thread <id>` (the
AVAILABLE column: yes or no), `code-foundry plugin list --context-thread <id>`
(`runs(on)`), and running the command, which says why it is unavailable ("its condition
does not hold here: …", "not known yet …").
