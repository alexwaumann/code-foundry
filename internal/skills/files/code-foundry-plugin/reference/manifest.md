# plugin.json

{{cf.provenance}}

The manifest sits at the root of the plugin's folder (the package directory). The host
reads it before running anything: for the question it asks before the first run, the
command list, and the
commands and surfaces that stay listed while the plugin is down. `pluginsdk.Manifest` is
its Go type; `pluginsdk.LoadManifest(data)` parses and validates it as the host does
(the example's `TestManifest` runs it). Unknown fields are warnings, never errors: they
show in `code-foundry plugin list`'s NOTE column.

To customize a plugin that ships with the app, use `code-foundry plugin new my-NAME --from NAME`.
It writes the full package to `~/code-foundry-plugin-my-NAME` and links it disabled.
`my-NAME` is the copy's id; give an existing parent folder after it for another place than your home.
Edit the copy, then let the user turn it on with `plugin enable my-NAME`.
The copy has independent settings and data. App upgrades leave your files alone.

```json
{
  "name": "gh-actions",
  "displayName": "GitHub Actions",
  "version": "0.1.0",
  "description": "Runs, jobs and failed-step logs for the selected thread's pull request.",
  "protocol": 2,
  "exec": ["bin/gh-actions"],
  "commands": [
    {
      "name": "rerun-failed",
      "title": "Rerun Failed Jobs",
      "description": "Rerun the failed jobs of the thread's pull request's latest run.",
      "when": "\"github-actions\" in pr.checks.provider",
      "timeoutSeconds": 60,
      "menus": ["thread"],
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
| `name` | Required. The one rule for every name in the protocol: lower-case letters and digits, a letter first, single hyphens between, at most 64 characters (`gh-actions`, not `1password` or `gh--x`). Not one that Code Foundry keeps for its own commands and facts: {{cf.reservedNames}}. It is the folder name under `~/.code-foundry/plugins`, the command prefix `plugin.<name>.` and the registry entry's name. |
| `displayName` | Up to 60 characters; shown in lists, as the palette group of its commands and as the source of its notifications. Default: `name`. |
| `version` | Required. Strict semantic version without a leading `v`: `0.1.0`, `1.0.0-rc.1`. The release tag is `v<version>`. |
| `description` | Up to 300 characters; shown in Settings and the registry. |
| `protocol` | Required: `2`, the version of Code Foundry's plugin API the package was made for (`pluginsdk.ProtocolVersion`). Another number, or none, does not run (below, "A plugin made for an older Code Foundry"). |
| `minHostVersion` | Optional. The oldest Code Foundry this version runs on, strict semver without a `v`: `"0.31.0"`. Set it when the version uses something a Code Foundry release added (a host command, a page operation, an SDK call). An older Code Foundry does not install it, does not offer it as an update (the plugin's row says what it needs) and does not start it. A development build of Code Foundry runs anything; a tip build (`v0.31.0-tip.4`) counts as the release it is built towards (`0.31.0`). Absent: any. `code-foundry version` prints the running one. |
| `exec` | Omit for frontend-only packages and set `entry` on every surface. Otherwise give the argv the host starts. A path like `bin/gh-actions` must stay inside the package. A bare word like `python3` is looked up on PATH. |
| `sessionEnv` | `true` makes a new thread wait up to 2 s, while the plugin starts, for its first `Host.SetEnvironment`, and keeps its last one across a restart. Without it the call works, for threads that start after it. |
| `background` | `true` lets a frontend-only tab keep its watches and reads while hidden. A limited number of tabs can; hidden tabs cannot invoke actions; the user can pause a plugin, and memory pressure can discard its document. Reconcile from current snapshots on resume. Use a Go backend for independent jobs or reliable scheduling. |
| `commands` | Up to 100 (below). |
| `surfaces` | Up to 20 (below). |
| `wakes` | Up to 50 wake sources (`wakes.md`). |
| `skills` | A folder of the package (`"skills"`) of Claude Code skills that every thread loads while the plugin is enabled (below, "Skills for agents"). |

## What a plugin may do

Everything in the public API. The user is asked once, before the plugin first runs: what
it is, where it comes from, that it can read their files and whether it runs programs as them. After that no call is
refused for want of a permission, and no update, edit or switch between a frontend-only
and an executable package asks again. Turning the plugin off, or installing another
plugin over its name, ends that.

What still applies to every plugin: the confirmation of a command that has one (it
may say yes to that itself: `host-api.md`, "When to say yes"), the native
gesture a page needs to write, argument checks, rate limits, and ownership (a plugin
drives the threads and terminals it made; another plugin's saved key needs the user's
yes, `host-api.md`).

An executable runs any host command in `reference/host-commands.md` and
`reference/host-commands-thread-view.md` with `Host.Invoke`. Only the `plugin.<verb>`
management commands are refused. A plugin's pages, and an executable for its own data,
follow the app through the page operations, which they read and watch (`reads.md`, `pages.md`, `navigation.md`).
`operations.md` lists every one with its arguments.

A plugin gets no token for the daemon and no other way in: what it needs is one of these.

## A plugin made for an older Code Foundry

A Code Foundry runs only packages made for its `protocol`. One whose plugin.json has another
number, or none, stays installed with its data, secrets, settings, trust, switch, tabs and
threads, and is not started: Settings, `plugin list` and its tabs say "<name> needs an update"
(or, for a newer protocol, that it needs a newer Code Foundry), with Update where the registry
has a version that runs. Its threads keep working; a file, diff or pull request view it
provides falls back to the app's own. `plugin enable` and `plugin restart` refuse it and say
why, and `plugin install <folder>` refuses to load it. Its commands, run from
its bell cards, the CLI or a page, say "<name> <version> needs an update to run here: update it
in Settings → Plugins" (to you, as its author, what to change in plugin.json). The rest of the
manifest is read only as far as its name, version and display name, so fields that no longer
exist do no harm: a command, surface or wake with a word that this Code Foundry does not have
(a scope of a newer protocol) is not listed. What it gave new threads (`session/setEnvironment`)
is kept for the version that runs and reaches no thread until then.

To move such a plugin to this Code Foundry:

1. Set `"protocol": 2` and take out `uiVersion` and `permissions`. Where `permissions` had
   `sessionEnv` or `capabilities: ["background.active"]`, set `"sessionEnv": true` or
   `"background": true`. Each surface needs an HTML `entry` (`pages.md`).
2. Take the SDK of this build (`go get github.com/alexwaumann/code-foundry/pluginsdk@{{cf.sdkPin}}`)
   and fix what no longer compiles: `go doc` names what each type has now. Events are gone:
   watch the resource instead (`pluginsdk.Watch`, `reads.md`); a flag on a thread is a
   notification about it (`Host.Notify` with `Thread`, `host-api.md`); the action of a
   `SurfaceAct` is in `Name`; `PluginThread` and `PluginTerminal` have `ID`.
3. A program that used `CODE_FOUNDRY_ENDPOINT` and `CODE_FOUNDRY_TOKEN` calls `Host.Invoke`,
   `Read` or `Watch` instead.
4. Bump `version`, run `go test ./...` and `plugin install <folder> --enable`, and release it (`publishing.md`).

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
| `when` | A clause (below) deciding where the command is available; elsewhere running it is refused with why: code `not-applicable`, or `unavailable` while the clause waits on what is not known yet. Default: always. |
| `confirm` | Makes it ask first: the host asks this question, the dialog's title ("Cancel run {run}?"), and runs it only on yes; the CLI needs `--yes`. A button or a call of the plugin can say yes to it (`host-api.md`, "When to say yes"). `{arg}` placeholders take the arg's value after defaults (a bool `true`/`false`); an arg neither given nor defaulted shows `(none)`. The text is rendered before the plugin runs, so it cannot name what the plugin would pick ("the newest run"): word it to read well with `(none)`, or leave the placeholder out. |
| `timeoutSeconds` | How long one run may take: default 30, at most 600. |
| `menus` | Optional: also offer it in these menus, under Plugins ▸ and the display name: `thread` (a thread's ⋯, its tab's and its sidebar row's right-click menus) or `pr` (a pull request's ⋯). Each needs an arg with the matching context (`thread`, `pr`), which takes the thread or pull request clicked, and `when` is read for that item: a menu leaves the command out where the clause is false, and shows it where it is not known yet (it says why when picked). |
| `args` | Below. |
| `rows` | Optional: offer the command again with some of its arguments given, each time in a palette row of its own. Below. |

Rows (`pluginsdk.CommandRow`). One command with an argument is better than two commands that
differ in a word, and each row can still have its own key:

```json
{
  "name": "runs", "title": "Show Runs",
  "args": [{ "name": "state", "type": "enum", "enum": ["running", "failed"], "positional": true }],
  "rows": [{ "args": { "state": "failed" }, "title": "Show Failed Runs" }]
}
```

| Field | Rules |
|---|---|
| `args` | Required: what the row gives, by name, as strings (`"true"`, `"failed"`), each a value that the arg takes. |
| `title` | Required, up to 80 characters. |
| `description` | When the command's does not fit the row. |

The manifest gives no keys. The user sets one in Settings → Keybindings, or with
`code-foundry settings set "keybindings.plugin.ci.runs failed" cmd+alt+r`: the key's name is
the call as the CLI takes it, first the words of the positional args, then the flags. A command
that has rows is asked for its required args only, not for its optional enums.

Args (`pluginsdk.ArgSpec`); values reach the handler as strings in `req.Args`
(`req.Arg("name")`), defaults applied; an arg neither given nor defaulted is absent.

| Field | Rules |
|---|---|
| `name` | Required, a name as above; also the CLI flag (`--until-seen`). Reserved: {{cf.reservedArgs}}, and all that start with `context-`. |
| `type` | `string` (default), `bool` ("true"/"false"), `int`, `enum`, `path`. The host validates before the plugin sees it. |
| `enum` | The values of an `enum` arg (required for one, refused for others). |
| `default` | A default value (in `enum` for an enum). Not with `required`. |
| `required` | The command refuses to run without it. |
| `positional` | Also takes a bare word on the CLI, in declaration order: `plugin gh-actions cancel 123`. One word each: quote text with spaces (`plugin notes add "buy milk"`). |
| `context` | `thread`, `project`, `worktree`, `terminal` (string and path args only) or `pr` (string only): defaults to the caller's active one (the GUI's selection, `--context-thread` on the CLI, or `$CODE_FOUNDRY_THREAD` in a thread). A thread or terminal id given as a unique suffix (`c820`) is resolved to the full id, also in `req.Context`. A `pr` arg is a pull request as `owner/name#123` (a pull request URL is taken too and becomes that form); it defaults to the pull request tab in focus (`--context-pr owner/name#123` on the CLI), else the active thread's first pull request. |
| `description` | The flag's help. |

The command also gets the caller's context in `req.Context` (`ThreadID`, `ProjectID`,
`WorktreePath`, `TerminalID`, `WorkspaceID`), whatever its args. Only a context
arg resolves id suffixes: a command that reads `req.Context.ThreadID` without declaring a
`context: thread` arg gets `--context-thread` exactly as typed, so declare the arg when a
command acts on a thread. A result's
`Message` is what the CLI prints and the GUI toasts; `JSON` is `--json`'s output;
`ExitCode` the CLI's exit code: not 0 is a failure, and `--json` then prints
`{"error": Message, "code": "failed", "data": JSON}`. Use 1, or 4 to 123: 2, 3, 124 and 125
are the CLI's own. Return an error to fail: its message is the CLI's
error, printed as it is (`code-foundry plugin.<name>.<command>: <message>`, exit 1), and
the GUI's error toast. `pluginsdk.NewError(pluginsdk.CodeInvalidParams, ...)` marks it a
bad argument (Connect `InvalidArgument` for API callers, `FailedPrecondition` for any
other error), `"code": "invalid"` with `--json`; the CLI still exits 1. Exit 2 is only for the
CLI's own usage errors (an unknown flag, a missing required arg), and 124 for no answer in time. While the plugin is not running its commands fail
the same way, with what to do: "plugin <name> is failed (…); run `code-foundry plugin
restart <name>`", or "<name> is disabled: enable it in Settings → Plugins". A page gets the
code `unavailable` for these.

## Surfaces

A surface is an HTML page of the package, loaded while its tab shows it (`pages.md`). With
an executable, the plugin sends the page its model. One **instance** exists per scope value; the host opens it
when someone first looks (`surface/open` → `Plugin.Surfaces[<id>]`) and closes it
(`Surface.Close(reason)`) 10 minutes after the last viewer left (`idle`), or at once when
its thread is archived or removed or its project removed (`context-gone`) or its `when`
stops holding (`unavailable`; it opens afresh when the clause holds again). What a
Surface holds goes with it: keep state the user would miss (the selected run, a filter)
in the plugin, keyed by thread, project or pull request, and restore it on the next open.
The context carries ids and one path: `WorktreePath`, the folder the thread works in.

| Field | Rules |
|---|---|
| `id` | Required, a name as above, unique. |
| `provides` | Optional on a surface without `when`: offers to draw a view of the app, such as the File or Diff tabs. `views.md` lists them with the `scope` of each. The user chooses each in Settings → Plugins. |
| `files` | Optional with `provides: "file"`: globs on a file's name, such as `["*.csv", "*.tsv"]`, for the files it draws. The app draws the others as if it were not chosen. See [views.md](views.md#a-viewer-for-some-files). |
| `gallery` | Optional with `provides: "file"`: `true` draws the app's Gallery tabs too, as a grid of images. See [views.md](views.md#a-gallery). |
| `preferenceVersion` | Optional unsigned integer. Bump it when this surface's saved preferences need a reset. See `pages.md`. |
| `entry` | Required. The page's HTML file, like `ui/index.html`, also with an executable. See `pages.md`. |
| `title` | Required, up to 80 characters: the tab's title and `Show <title>` in the palette. |
| `icon` | A lucide icon name from the list below; any other name draws a plain circle. |
| `scope` | What one instance is for (below). Choose per surface. Use `global` to open independently, `thread` (the default) to link to a thread. A plugin can provide either, both or several of each. |
| `when` | A clause; the surface is offered only where it holds (and its scope's context exists). |

| Scope | One instance per | Context the plugin gets (`SurfaceOpen.Context`) | Debug it with |
|---|---|---|---|
| `global` | Code Foundry | nothing | `plugin check <name> <id>` |
| `thread` | thread | the thread, its project, worktree, workspace | `--thread <id>` (default: yours) |
| `project` | project | the project | `--project <id>` |
| `workspace` | workspace | the workspace (`workspaceId`) | `--workspace <id>` |
| `worktree` | worktree, and for a Diff tab (with `provides: "diff"`) tab | the worktree; for a Diff tab its project and the tab's thread too | `--context-worktree <path>`, or `--worktree /absolute/path` as a Diff tab |
| `pr` | pull request, and with `provides` thread | `repo` and `number`, and with `provides` the tab's thread | `--repo owner/name --number 42` or a linked `--thread` |
| `item` | plugin item | `item` | `--item build-7` |
| `file` | file and thread (with `provides: "file"`) | `path`, the project and worktree that hold it, the tab's thread | `--file /absolute/path` |

Use the same flags with `plugin check` and `plugin act`. The global
`--context-thread` also works for a thread. Use
`plugin open` to address the tab directly. See `navigation.md` for
examples of opening related tabs from a page.

**One instance, many viewers.** A `pr` instance serves every viewer of
that pull request, unless the surface draws one of the app's views ([views](views.md)). The instance ID is `<plugin>/<surface>/<scope id>`
(for example `reviews/detail/pr:octo/app#12` or `minimal/status/thread:s-1f2e3d4c5b6a`).
`SurfaceOpen.Facts` carries the facts the surface's `when` clause reads. Which pull request it
is, is in the context (`Repo`, `Number`).
A thread link can place a PR or item beside a conversation. Use a thread
surface for data or actions that need a specific thread. In an
action, get the acting tab's context from `act.Context`.

Each surface gets a `plugin.<name>.show.<id>` shortcut wherever the
selection supplies its scope and satisfies its `when` clause. The PR
shortcut uses the first linked PR. That target stays fixed when
the selection changes. Items need an explicit ID. A second call for the
same target finds the existing tab within the space. Pass `--focus`
only when the user asks to see it. A surface that is one of the app's
own views (a bundled built-in) has none, and `plugin.open` refuses it:
the app's command for that view opens it. A copy of it has both.

## Skills for agents

`"skills": "skills"` names a folder of the package. Each folder in it with a `SKILL.md` is one
Claude Code skill. While the plugin is enabled, the host copies each one into the skills that
every thread loads, running threads too, and takes it away on disable or uninstall. The user
can turn each one off in Settings → Plugins or with `code-foundry skill enable <skill>
--plugin <plugin> --enabled=false`. The consent question says how many skills the plugin adds. Skills alone
are no plugin: the package still has an `exec` or a page.

- **Name.** The host names each skill after the plugin, so two plugins never collide. A
  folder named like the plugin is `/<plugin>`; any other is `/<plugin>-<folder>`. It
  rewrites the `name` in the copied `SKILL.md` to match. The name follows Claude Code's
  rules: at most 64 characters, lower-case letters, digits and single hyphens, and neither
  `claude` nor `anthropic` in it.
- **Limits.** At most 10 skills. A `description` of at most 500 characters. At most 100
  files and 1 MiB per skill, 4 folders deep, no links. A skill that breaks a rule is left
  out and named in the plugin's issues (`plugin list`, Settings). The plugin still runs.
- **Updates.** An update, `plugin restart` or a dev reload copies the new text. An off
  switch survives updates; an uninstall forgets it.

A good companion skill is short. Its `description` says when to use it, in the words an
agent meets the task with. Its body names the plugin's commands
(`code-foundry plugin <plugin> <command>`, with their flags) and the wakes to subscribe to
instead of polling (`code-foundry thread subscribe --plugin <plugin>/<wake>`, `wakes.md`).
It says what each answer means, and what to do when the plugin is disabled. Do not repeat
what `code-foundry plugin list --json` and `code-foundry help` print: point to them.

```markdown
---
description: Read and rerun GitHub Actions for this thread's pull request. Use when checks fail.
---
- `code-foundry plugin gh-actions rerun-failed` reruns the failed jobs.
- Wait for the run: `code-foundry thread subscribe --plugin gh-actions/run-finished`.
  Do not poll.
```

## Icons

A surface's `icon` is any lucide icon by its kebab name (`refresh-cw`); any other name draws a
plain circle. Find one with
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
  `project.repo =~ /^acme\//`. Comparisons do not chain.
- `x in y`: any element of x equals any element of y (a scalar is a one-element list):
  `"github-actions" in pr.checks.provider`, `project.repo in ["acme/api", "acme/web"]`.
- Facts about pull request checks are fetched lazily, the first time a clause reads them
  for a thread: until they arrive the clause is "not known yet" (unavailable: `plugin
  check` fails with `not known yet (…waits on a pull request's checks)`, `plugin list`
  shows the surface as `unknown`); retry a few seconds later. Once known they are fetched
  again when the GitHub poll sees the pull request's head or checks move (at the latest
  every 10 minutes), and availability is re-announced when they changed. A new thread's branch is matched to its pull
  request by the next GitHub poll (up to a minute with the app open). `unknown && false`
  is false, `unknown || true` is true.
- A check that is missing from an incomplete list is unknown, not absent. So `"deploy" in
  pr.checks.name` holds as soon as deploy is seen, but `!("deploy" in pr.checks.name)` and
  `!(pr.checks.conclusion in ["failure", "cancelled"])` hold only when every check of the
  current commit was read. The list is incomplete, and the reason in the parentheses says so,
  when:
  - the commit has more checks than the daemon lists ("not known (… only 400 could be
    listed)"): retrying does not help, so test for a check that is there instead;
  - GitHub could not be read, or counts more checks than were read ("not known yet (… could
    not be read: …)"): the checks read before still count if there are any. It is tried
    again after 15 s, then at growing intervals up to 10 minutes;
  - a push was seen and the checks of the new commit are not read yet: those of the commit
    before still count, for a few seconds.

  A clause that becomes unknown leaves an open surface open and a closed one closed.
- A check that still runs has no conclusion, so `.conclusion` has nothing of it: "none
  failed" does not say that all have ended.
- A clause that does not parse, or that compares a state, a status or a conclusion with a word
  it never has (`"needs attention"`), is a plugin issue (NOTE column) and its command or surface
  is never available.

Host facts (this build): {{cf.facts}}.

| Fact | Value |
|---|---|
| `thread`, `thread.id`, `thread.branch` | a known thread is active; its id and branch |
| `thread.state`, `thread.status` | its process (`starting`, `connected`, `closing`, `disconnected`) and its status (`busy`, `idle`, `attention`, `error`) |
| `thread.pr`, `thread.pr.url`, `thread.pr.number`, `thread.pr.repo` | the thread has a pull request; its first one: its branch's, else one that Claude linked |
| `thread.pr.urls` (list) | all of the thread's pull requests, the first one first |
| `project`, `project.id`, `.name`, `.repo` (`owner/name`), `.git` | the context's project, else the thread's |
| `workspace`, `workspace.id` | the context's workspace, else the thread's |
| `pr.checks` (any), `pr.checks.provider`, `.app`, `.name`, `.workflow`, `.url`, `.conclusion` (lists) | the checks of the context's pull request (the pull request tab in focus or clicked, `--context-pr`), else of the thread's first pull request. `provider` is the GitHub App's slug (`github-actions`), `github-actions` for an Actions URL, else `status` (a commit status: Jenkins and other external CI); the `pr.checks` operation has it as `provider` too. `.conclusion` is `success`, `failure`, `neutral`, `cancelled`, `timed-out`, `action-required`, `skipped`, `stale` or `startup-failure` |
| `<plugin>.<key>` | what a plugin set with `Host.SetContext` (`reference/host-api.md`): the thread's value, else the project's, else the global one |

Examples: `thread.pr`, `project.repo == "acme/api"`, `!thread || thread.status == "idle"`,
`gh-actions.failing` (a fact the plugin sets per thread), `"status" in pr.checks.provider
&& pr.checks.url =~ /jenkins\.acme\.com/`.

What a menu offers an item, as the GUI asks for it: `code-foundry command list --menu thread
--thread <id>` or `--menu pr --repo owner/name --number 123` (`--json`: by plugin, each command
with its arg and, while it cannot run yet, why).

Check availability from the CLI: `code-foundry commands --context-thread <id>` (the
AVAILABLE column: yes or no), `code-foundry plugin list --context-thread <id>`
(`runs(on)`), and running the command, which says why it is unavailable ("its condition
does not hold here: …", "not known yet …", "not known …").
