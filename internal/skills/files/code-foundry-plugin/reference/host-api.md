# The host API (`*pluginsdk.Host`)

{{cf.provenance}}

Every handler gets `h *pluginsdk.Host`. Each method is one protocol call, open to every
enabled plugin. It takes a context and the call's params struct, and returns the call's result
struct. Pass the handler's `ctx` (it ends when the call it serves ends) or your own with a
timeout. `SetContext` and `Toast` are notifications: their error only says the message could
not be sent (a refusal shows in the plugin's log).

## Identity and logging

- `h.Name()`, `h.Dir()` (package folder, also the working directory), `h.DataDir()` (own
  state folder, 0700, kept across updates: caches, non-secret settings; never build the
  path yourself), `h.Dev()`
  (linked from a folder by `plugin install`), `h.HostVersion()`.
- `h.Log()` is a `*slog.Logger` writing to the plugin's log (`code-foundry plugin logs
  <name>`) and, at its level, the daemon's. Log keys, ids and counts; never a secret's
  value. Integers print as written (`run=39128319017`). stderr lines land in the same
  log.
- **Running the user's tools.** The plugin's PATH is the daemon's, which may lack
  Homebrew's or a version manager's tools. Run project tools through the login shell, as
  project actions do: `exec.Command(os.Getenv("SHELL"), "-lc", cmd)` (fall back to
  `/bin/zsh`), with `Dir` set to the worktree. `gh` and `git` are
  usually on PATH; resolve them the same way if not.

## Invoke: run a Code Foundry command

```go
res, err := h.Invoke(ctx, pluginsdk.InvokeParams{
	Command: "thread.send",
	Args:    map[string]string{"text": "The deploy failed: …"},
	Context: pluginsdk.UiContext{ThreadID: threadID},
})
```

- Any command works but the host's `plugin.<verb>` management ones. The list of commands and their positional args:
  `reference/host-commands.md` (thread and view ones: `host-commands-thread-view.md`); every
  flag of one: `code-foundry help <command>`.
- `Args` are the command's arg names (its flags) as strings; booleans "true"/"false".
  `Context` (`UiContext{ThreadID, ProjectID, WorktreePath, TerminalID, WorkspaceID}`)
  is what "the active thread" etc. means to the command: pass the thread the user is
  looking at (from `req.Context` or `SurfaceOpen.Context`).
- The result: `res.Message` (what the CLI would print), `res.JSON` (what `--json` prints:
  decode it), `res.ExitCode`. The host logs each call as `plugin:<name>`.
- A command that asks the user first (destructive ones; shown with `--yes`) fails with
  -32003 `CodeConfirmationRequired`. `Confirm` says what becomes of the question:
  `pluginsdk.ConfirmAsk` hands it to the GUI, which shows the command's own confirm
  dialog; the call answers at once, with `res.Asked` set (`Windows` is how many app windows are
  open), and fails as without `Confirm` when no window is open. Learn the outcome by watching what the command
  changes (`reads.md`): a "no" changes nothing. A command with a dialog of its own in the app
  (`pr.merge`'s merge dialog, where the user sees what they merge and may change the method) asks
  there instead, filled in with your arguments, and the call waits for the user: it answers with
  the command's result as if it ran, or fails with `data.code` `"declined"` when they closed the
  dialog (`protocol.md`). The dialog closes when your plugin stops.
  `pluginsdk.ConfirmYes` answers it, as the CLI's `--yes` does, and the command runs at once.
- **When to say yes**: the user took a clear step for exactly this already, such as your
  button that says "Merge now", or told the plugin not to ask. Otherwise use `ConfirmAsk`, so
  the app's dialog says what is about to happen. The same yes goes on a notification's
  button (`Confirm: pluginsdk.ConfirmYes`). It answers the command's own question and no
  other: a second one, about uncommitted work that a removal would delete, fails with -32003
  and its `data.args` (`force`), and an error that the target changed stays one. The host
  logs each question it skipped with the plugin's name.
- Other failures keep their code: -32004 not found, -32602 invalid args, -32002 not
  available here. `pluginsdk.ErrorCode(err)` reads it.
- `pluginsdk.Ask(ctx, h, pageapi.DialogShowArgs{Title: "Publish v2.1?", Text: "Markdown", Buttons: []pageapi.DialogButton{{ID: "publish", Label: "Publish"}}})`
  asks the user a question of the plugin's own in the app's dialog (`dialog.show`), with the options of
  `questions.md` (one to three buttons; the app adds Cancel, and the last is the main one). It returns a
  `pageapi.QuestionResult`: `Status` `resolved` with `Data.Button`, or `cancelled` with `Reason` (`escape`, …)
  when the user closed it. What kept it from the user is an error with a code (`pageapi.CodeOf`), never
  cancelled. It waits as long as the user takes, for a window too, so give it a context you cancel when the
  answer no longer matters: that takes the question back, as stopping the plugin does, and Ask returns the
  context's error. One question at a time: a second fails (`too-many`) while the first is open. Cancelled means
  no: do not ask again. A question within a minute of a close fails (`unavailable`), unless the user has run
  one of your commands since. A button grants nothing: what you run after it asks what it asks.
- `picker.show` has the user pick one of your rows in the palette (`questions.md`), but only from a command
  the user runs: call it with that command's `req.Context`, before it returns. `res.JSON` is a
  `pageapi.PickerResult`: `{"status":"resolved","data":{"item":"main"}}`, or `{"status":"cancelled","reason":"escape"}`.
  Outside such a command it fails (-32002, `gesture`), as it does at once with no window or with the palette or
  a dialog open. The command's end closes the pick.

Useful commands: `thread.send` (a message into a thread: `"Send failure to Claude"`; with a
context thread and another `thread` it is that thread's message and needs `reply`:
`wanted` or `none`),
`pr.get` (a pull request with the checks of one commit, `--json` the shape of the read "pr.get":
`pullRequest`, and `commit` with `sha`, `current` and `checks: {state, total, passed, failed,
pending, skipped, items: [{id, checkRunId?, workflowRunId?, name, workflow, status, conclusion,
app, provider, url, startedAt, endedAt}], more, mayAppearUntil?}`, beside `fetchedAt` and `error`;
`mayAppearUntil`: there are none, but
the pull request changed so recently that GitHub may still list some, so ask again then before you
take it for one without checks; `more: true` when that commit has more checks than
are listed, so read "all passed" from the counts, never from `items`. `id` is the same check in
every read and watch (a check run's GitHub node id, a commit status's
name): key rows by it, and a job run again comes as a new `id`. `checkRunId` is the number
GitHub's REST API takes for the check run (of GitHub Actions, the job: its log), that of the Actions run (its re-runs); both are left out for a commit status), `thread.list`, `project.list`. A plugin that only needs
GitHub can also run `gh` itself (with the user's login).

**`pr.get` and how fresh GitHub data is.** The daemon polls GitHub every
`github.poll_interval_seconds` (60 s) while an app window is visible, at most every 5
minutes while every window is hidden, and every 15 minutes with no app open (a CLI-only
or isolated daemon). Each poll covers the pull requests in the viewer's scope: their open
pull requests, those asking for or with their review, those merged in the last week, and the
viewer's pull requests on branches the app or a `pr.*` fact looked at in the last 10 minutes;
"pr.list" has them. To follow one pull request, whoever's it is, watch "pr.get"
(`reads.md`); no timer is needed. The `pr.get` command reads the cached pull
request detail and fetches it again when it is older than about 30 s or the poll saw the
pull request move, so it is fresh when called, and with `--fresh` asks GitHub now (`when` clauses read `pr.checks.*` from a
cache of their own: `manifest.md`). A thread's pull request:
`pr.get` with the thread's context answers "the thread has no pull request" when there is
none (a new thread's branch is linked by the next poll). A thread's `branch` ("thread.list")
is the one Code Foundry made the thread's worktree on, empty in an existing checkout; the
branch checked out now is in "worktree.list".

## Notify: the bell

```go
res, err := h.Notify(ctx, pluginsdk.Notification{
	Key: "deploy-prod", Level: pluginsdk.NotifyError, Thread: id,
	Title: "Deploy to prod failed", Body: "Step migrate exited 1.",
	Actions: []pluginsdk.NotificationAction{
		pluginsdk.CommandAction("Open run", "open-run", map[string]string{"run": "42", "thread": id}),
		pluginsdk.OpenAction("Logs", runURL),
	},
})
_, err = h.WithdrawNotification(ctx, pluginsdk.NotificationWithdraw{Key: "deploy-prod"}) // what it reported is over
```

- A notification goes in the bell in the app's top bar: one list, the same in every space.
  `Title` is one short line (at most 120 characters), `Body` optional (1000), `Level`
  `NotifyInfo` (default), `NotifyWarning` or `NotifyError`; there is no success.
  `TimeSensitive`, apart from the level, sorts it first, tints it and counts it in the Dock
  badge: only for what cannot wait. `Thread` names the thread it is about (it must
  exist). `ShowAt` keeps it back until then; the host holds the timer.
- **Keys.** One notification per plugin and `Key`; no plugin reaches another's. The same
  key with the same content is dropped (no card, no toast: re-post on every poll freely);
  changed content updates the card in place without a new toast; a key the user dismissed
  stays dismissed until its content changes. No key: the host derives one from title,
  body and thread. `res.Outcome` says what happened (`posted`, `updated`, `unchanged`,
  `scheduled`), `res.Status` where it stands (`shown`, `dismissed`, `resolved`, …).
- **Lifetime**: until the user dismisses it, presses an action that resolves it, or the
  plugin withdraws it by key (withdrawing a key with nothing active is not an error).
  Disabling or uninstalling the plugin withdraws them all; a restart or update keeps them.
- **Actions**: at most three buttons, the first the primary. `CommandAction` runs one of
  this plugin's manifest commands with args it declares, as the palette does (its
  `confirm` asks first, unless the action has `Confirm: ConfirmYes`; it gets no thread or project, so the args say what it is about);
  `SendAction` sends text to a thread; `StartAction` starts a thread with a prompt;
  `OpenAction` opens a URL. Command, send and start resolve the notification, open does
  not; `Resolves` overrides. Dismiss, Snooze and the thread's link are the host's, on
  every card: never add them.
- **Open the panel on an item**: the button runs the plugin's own command, which selects
  the item in its view state and invokes `plugin.<name>.show.<surface>` with `focus: "true"` in the
  context of the thread. The example's `notify.go` does it.
- **The host raises the arrival toast**, with the buttons, when a notification arrives:
  never toast for a notification.
- **About a thread**: set `Thread`, a key of your own per
  thread and condition (`"tests:" + id`), `NotifyWarning` or `NotifyError`. Post it while
  the condition holds (re-posting the same content is free) and withdraw the key when it
  ends. A one-off event (a run failed) names what happened in its content (`"Run 42
  failed"`), so the next one is a new card. Never post again what the user dismissed: the
  key rule keeps it dismissed until the content changes, so do not work around it with a
  new key.
- **An event a thread may wait on is reported once**, with the notification attached to
  the wake fire (`wakes.md`, "Report an event once"), never a fire plus a `Notify`.
- Refusals: a command or arg the manifest does not declare, a bad
  level, title or URL -32602; an unknown thread -32004; over 10 posts a second -32005; 100
  active per plugin -32002.

## SetContext: facts for when clauses

```go
_ = h.SetContext(ctx, pluginsdk.ContextParams{Key: "failing", Value: true, Thread: id}) // gh-actions.failing on that thread
_ = h.SetContext(ctx, pluginsdk.ContextParams{Key: "signed-in", Value: true})           // global
_ = h.SetContext(ctx, pluginsdk.ContextParams{Key: "failing", Thread: id})              // no value: remove
```

- Readable in every `when` clause as `<plugin>.<key>`: the thread's value, else the
  project's (`Project`), else the global one. Commands and surfaces re-evaluate at once.
- Key: segments `[A-Za-z_][A-Za-z0-9_-]*`, up to 64 characters, with or without the
  `<plugin>.` prefix. Value: null (removes), a boolean, a string (1 KB), a number, or a
  list of those (100). For a thread or a project, not both. At most 1000 per plugin.
- A notification: a refusal only shows in the plugin's log. Facts belong to the process:
  after a restart there are none, so set them again in Init.

## SetEnvironment: what new Claude threads and shells get

```go
res, err := h.SetEnvironment(ctx, pluginsdk.Environment{
	Env:         map[string]string{"ACME_API": "https://api.acme.dev"},
	PathPrepend: []string{"~/.acme/bin"},
	AddDirs:     []string{"~/acme/shared-docs"},
	Scope:       &pluginsdk.EnvironmentScope{Projects: []string{projectID}},
})
for _, issue := range res.Issues { h.Log().Warn("environment", "issue", issue) }
```

- Pushed, not asked for: push in Init and again whenever it changes; the last push is
  kept across restarts. An empty `Environment{}` withdraws it. New threads get the new
  one. A running thread keeps what it started with: its header shows "Plugin environment
  changed · Restart to apply" (only when what it would get really differs: pushing the
  same values again changes nothing), and the user restarts Claude for it
  (`thread restart`, the same conversation). New shells in scope (terminal tabs, quick terminals) get the
  `Env` and `PathPrepend` too (not `AddDirs`); running shells keep theirs. Do not push on
  a timer: every real change asks the user to restart their threads.
- `Env`: names `[A-Za-z_][A-Za-z0-9_]*`, text values up to 8 KiB, at most 64. Reserved,
  in any case (`path` is `PATH` to a shell): `PATH`, `HOME`, `SHELL`, `USER`, `TMPDIR`,
  `CLAUDECODE`, `CLAUDE_CONFIG_DIR`, `CLAUDE_EFFORT` and anything starting
  `CODE_FOUNDRY_` or `CLAUDE_CODE_`; and the keys
  that load code into every process the thread starts: `NODE_OPTIONS`, `PYTHONPATH`,
  `PERL5OPT`, `RUBYOPT`, `BASH_ENV`, `ENV`, `ZDOTDIR`, `SSH_ASKPASS` and anything starting
  `DYLD_` or `LD_`. `ANTHROPIC_*` and `AWS_*` are allowed (an auth plugin sets them).
  The same rules apply to a plugin thread's and terminal's own `Env`.
- `PathPrepend` (prepended to PATH) and `AddDirs` (`--add-dir`, must exist): absolute or
  `~/` paths under the home directory, at most 16 each.
- `Scope`: left out, every thread gets it. A scope lists exactly the threads that do:
  `Projects` (project ids) those of these projects (a thread with several projects counts if
  any is listed), and `NoProject` those without a project. One that lists nothing reaches no
  thread, and `res.Issues` says so.
- What breaks a rule is dropped with an issue in `res.Issues`; the rest applies
  (`res.Applied`). Plugins apply in name order: a variable an earlier plugin sets is
  dropped from a later one, with an issue. `code-foundry plugin list <name>` shows the
  result (variable names, never their values).
- A new thread waits up to 2 s for a plugin that is still starting, if its manifest says
  `"sessionEnv": true`, so push early in Init.

## Store a credential in Keychain

Use the native editor instead of a password input in the page.
Use a stable key of 1–128 ASCII letters, digits, dots, underscores or
hyphens. All views of the same plugin share it. Key names are visible in
Settings and logs. Never put a value in the key, page model or request.

```html
<button id="configure" disabled>Save credential</button>
<p id="notice" role="status"></p>
<script type="module">
  const button = document.querySelector("#configure")
  const notice = document.querySelector("#notice")
  const credentials = window.cfView?.credentials
  if (credentials) {
    const show = result => {
      if (result.ok) {
        button.textContent = result.data.saved ? "Replace credential" : "Save credential"
        notice.textContent = result.data.saved ? "Saved in Keychain" : ""
      } else if (result.code !== "declined" && result.code !== "cancelled") {
        notice.textContent = result.error
      }
      button.disabled = false
    }
    let started = false
    const start = () => {
      if (started) return
      started = true
      credentials.status("tracker-token").then(show)
    }
    if (cfView.getSnapshot()) start()
    else cfView.subscribe(start)
    button.onclick = () => {
      button.disabled = true
      credentials.configure("tracker-token").then(show)
    }
  } else {
    notice.textContent = "Only an installed plugin's page has the credential editor."
  }
</script>
```

Call `configure` from a click or key press, before slow awaits. Both take options as their last argument, `{ signal }`,
as `read` does. They answer as every call does and never reject. Status also includes any connected origin. A Go backend
can use `h.Secrets().Get(ctx, "tracker-token")`. Users manage saved keys
under Settings → Plugins → Secrets.

For a JSON API using a bearer token, give `configure` the service's `origin`, directly in
a click handler. The user enters a new token in a native sheet naming the
exact HTTPS service. Never put the token in HTML, JS, storage or a URL.
Only use services the user trusts with this token. The host sends it to
any requested path on the approved origin. A `configure` without `origin` or a backend
replacement drops that approval.

```js
const origin = "https://api.example.com"
const c = window.cfView.credentials
async function refresh() {
  const r = await c.fetch("tracker-token", origin + "/v1/issues")
  if (!r.ok) return showError(r.error)
  if (r.data.status !== 200) return showError(r.data.statusText)
  renderIssues(r.data.json())
}
button.onclick = async () => {
  const r = await c.configure("tracker-token", { origin })
  if (r.ok) await refresh()
  else if (r.code !== "declined" && r.code !== "cancelled") showError(r.error)
}
```

After the first snapshot, check `result.data.origin` from a successful
`status` before refreshing an existing connection. Use lowercase ASCII
hosts without a trailing slash. GET only, JSON up to 512 KiB, 12 seconds,
no redirects, headers or cookies from the page. The answer is that of `cfView.fetch`:
`{ status, statusText, url, headers, text(), json() }`, for every HTTP status. Its `headers` are only
those that are safe to show, under lower-case names: what the body is and how long it is good for
(`content-type`, `etag`, `last-modified`, `cache-control`, …), `link` for the next page,
`retry-after` and the rate limit's. The app leaves out every other one, and one that holds the
token, so a header that is missing may have been in the answer. `credentials.fetch` takes
options last, `{ signal }`. Verified SDK artifacts use the same methods. For a request
without a saved token, use `cfView.fetch` (`network.md`).

## Secrets

```go
token, ok, err := h.Secrets().Get(ctx, "token")
err = h.Secrets().Set(ctx, "token", value)
err = h.Secrets().Delete(ctx, "token")
list, err := h.Secrets().List(ctx) // names and set times, never values
```

- The values live in the user's login Keychain (service `code-foundry-plugin`, or
  `code-foundry-plugin-<hash>` for a `CODE_FOUNDRY_HOME` other than `~/.code-foundry`;
  account `<plugin>/<key>`), namespaced to the plugin by the host. Keys
  `[A-Za-z0-9._-]{1,128}` (anything else, `/` included, is invalid params); values
  non-empty UTF-8 up to 1800 bytes. Private Get reads only this plugin's indexed keys.
- They belong to the plugin's source (its registry, release repository or dev folder):
  a package of the same name from elsewhere starts without them (`plugin install` /
  `plugin install <folder> --enable --force` deletes them, data dir and the user's yes included). Linking the plugin
  from another folder (a second checkout) is such a change.
- Values travel host → plugin only. Never put one in a page's model, a log, a toast, a command
  arg, argv or an environment variable you push (the host shows pushed variables by name
  only, but threads see them). The host cannot stop a plugin from leaking its own
  secret; it only never does so itself.
- This is isolation between well-behaved plugins, not a sandbox: a plugin runs as the
  user, and the items trust `/usr/bin/security`, so any of the user's processes can read
  them.
- A page has the user type one in the native credential editor above.
- The user sees and deletes them with `code-foundry plugin secrets list|delete <name>`
  (and in Settings); a thread, a page and a plugin cannot. Disabling the plugin keeps them; `uninstall --purge` deletes them.

When somebody else saves or deletes one, a running plugin gets `secret/changed` `{key}`, with
`deleted: true` when it is gone (`Plugin.OnSecretChanged`; not for its own `Set` and
`Delete`). Drop what you made from the old value (a client, a cached token). After a save,
read the new one; after a deletion, bring back the form or notice that asks for it. A plugin
that was not running learns nothing, so still read a secret when you need it and handle "not
found" rather than caching that it exists. Test it with plugintest's
`h.SetSecret(key, value)` and `h.DeleteSecret(key)`.

## Toasts

```go
_ = h.Toast(ctx, pluginsdk.ToastParams{Level: pluginsdk.ToastInfo, Text: "Rerun started"})
```

shows a short message in the app's toaster (bottom right), in every window, `Text` as its
title. With `Instance` only whoever has that instance on screen sees it, in the toaster too
and not inside the surface. The plugin's name is not on a toast, so the text has to say what
it is about.
Levels: `ToastSuccess`, `ToastInfo`, `ToastWarning`, `ToastError`;
each tints the card. For a message that should stay with the surface, put it in the model.

`Description` goes under the title. Keep the text short, it is the title
("Note saved", "Build #42 queued again"); the detail goes in the description ("On build
#41"). Text up to 200 characters, description up to 500, at most one toast a second per
plugin (more are dropped). A command's `Message` is toasted anyway when it runs from the
GUI: do not toast it twice.

Use success sparingly: feedback for an act belongs where it happened (the view after it
shows the change). A success toast is for when that place is gone (the act closed it, or
the result lands elsewhere: "Sent to the thread") or for background work that finished.

## Elsewhere

`h.UpdatePage`: `pages.md`. From a goroutine that outlives its handler, give it a context of its own
(`context.Background()`: the call gives up after 10 seconds by itself).
`pluginsdk.Read`, `pluginsdk.Watch` (the app's data): `reads.md`.
`h.FireWake`: `wakes.md`. `h.CreateThread`, `h.CreateTerminal`: `owned.md`.

