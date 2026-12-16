# Testing a plugin

{{cf.provenance}}

Two layers: unit tests against a fake host (`pluginsdk/plugintest`, fast, in `go test`),
then the real daemon (`plugin dev`, `plugin surface`, `plugin act`, `plugin logs`).

## plugintest

`plugintest.Start(t, plugin(), opts)` runs the plugin's `pluginsdk.Plugin` over in-memory
pipes, does the handshake, **waits for `Init` to return** (up to 5 s), records everything
the plugin asks of the host, and shuts the plugin down when the test ends. So what Init
sets up (subscriptions, the environment, state loaded from the data dir) is in place when
Start returns; a plugin whose Init blocks sets `NoInitWait` (commands, events and wake
notifications wait for Init then, as with the real host). As on the real host, no call
needs a permission.

```go
h := plugintest.Start(t, plugin(), plugintest.Options{
	Name:    "ci",                                     // default "test"
	Invoke: func(ctx context.Context, p pluginsdk.InvokeParams) (pluginsdk.CommandResult, error) {
		// answers the plugin's host/invoke calls; nil answers "unknown command"
		return pluginsdk.CommandResult{Message: "sent"}, nil
	},
	Capabilities: []string{"surfaces", "view.tabs"}, // what h.HasCapability sees; nil = the real host's (plugintest.HostCapabilities)
	Secrets:      map[string]string{"token": "t0k"},  // stored before Init runs
	DataDir:      dir,                                // default t.TempDir(); h.DataDir() returns it
	Data:         []plugintest.Data{plugintest.DataOf(pageapi.PRBranch, args, value)}, // what pluginsdk.Read and Watch get
	// live at start, as after a restart: sent with Rearm after initialized, then wake/armed
	WakeSubscriptions: []pluginsdk.WakeSubscription{{Subscription: "sub-1", Source: "tick"}},
})
```

Drive it like the host:

| Call | Does |
|---|---|
| `h.Command(ctx, "greet", args, uctx)` | `command/invoke`: returns the plugin's `CommandResult` or error |
| `h.OpenSurface(ctx, instance, "status", uctx)` | `surface/open` + `visibility true` |
| `h.OpenSurfaceWith(ctx, pluginsdk.SurfaceOpen{Instance, Surface, Context, Facts})` | the same with facts: a `pr` surface's `Facts["pr"]` (`json.RawMessage(`{"repo":"octo/app","number":12,"url":"…"}`)`) and the facts its `when` reads |
| `h.Act(ctx, pluginsdk.SurfaceAct{Instance, Kind, Action, Key, Data, Value, Values})` | `surface/act` (Version 0 = the latest); a tab or master-detail row's act is shaped from the latest view as the host does (kind, node, `Value` the key, no `Values`; the wrong kind is refused), others go as given |
| `h.Search(ctx, instance, field, query)`, `h.Results(instance, field, query)`, `h.Pick(ctx, instance, field, values...)` | a picker: send the `search` act as the host does (2+ characters, the form's values); the results the latest view shows for that query (false: "Searching…"); a select's `change` act with values it shows (a disabled one is refused) |
| `h.PickDate(ctx, instance, key, "2026-11-14")` | a date field's `change` act as the host sends it on a pick ("" is Clear): the field's event, `Field`, `Value` the day, `Values` its form's; refuses a field without a change event, a non-ISO day or one outside min..max (for a submit, put the day in `Values`) |
| `h.PickItem(ctx, instance, key)` | picks a menu item (a row's, the header's or a button's, in a submenu too) from the latest view as the GUI does: a `click` with its event and data; refuses a disabled item, a submenu, and a command, URL or copy item (the host's) |
| `h.Check(ctx, inst, row, true)`, `h.Move(ctx, inst, row, after)`, `h.AddRow(ctx, inst, list, text)`, `h.EditRow(ctx, inst, row, text)` | a list's interactive rows, shaped from the latest view as the host does; refused when the list or row lacks it or the value is one the host never sends |
| `h.Sort(ctx, inst, column, dir)`, `h.TableRows(inst, table)` | a table header's `sort` act as the host sends it (`dir` "" asks for what a click would: the sorted column's other direction, else its first); the table's row keys in the latest view, in order |
| `h.Visibility(instance, false)`, `h.CloseSurface(instance)`, `h.CloseSurfaceFor(instance, pluginsdk.CloseContextGone)` | visibility and close notifications (`CloseSurface` says `idle`) |
| `h.Event(pluginsdk.Event{Subscription: "sub-1", Event: json.RawMessage(...)})` | an `events/event` |
| `h.Ping(ctx)`, `h.Shutdown(ctx)` | ping; shutdown and what `Serve` returned |
| `h.SetSecret(key, value)` | a secret as if the user had stored it (a form with `store`) |
| `h.SetData(plugintest.DataOf(pageapi.PRBranch, args, value))`, `h.SetData(plugintest.DataError(pageapi.PRBranch, args, pageapi.Unavailable, "offline"))` | what a resource answers from now on, for the arguments that the plugin gives: its watches hear it if what they select changed, and after `Unavailable` or `Failed` still have the value from before (`Kept`). Anything else is `not-found`. Refuses a wrong path as the host does |
| `h.SubscribeWake("tick", args, uctx)`, `h.SubscribeWakeWith(pluginsdk.WakeSubscription{…})`, `h.UnsubscribeWake(id)` | `wake/subscribed` (`SubscribeWake` repeats; `SubscribeWakeWith` with `Repeat: false` is a one-shot the fake removes after its first fire, sending `wake/unsubscribed`; an existing id is a restart's re-arm) and `wake/unsubscribed` |
| `h.PressAction(ctx, key, 0)`, `h.DismissNotification(key)` | the user on a notification: a command action runs the plugin's command with its args and no context (send, start and open are recorded: `h.PressedActions()`), then resolves it if the action does; dismissing keeps a re-post of the same content dismissed |

And read what the plugin did: `h.View(instance)` (the last view's JSON), `h.Version(instance)`,
`h.Appends()`, `h.Toasts()`, `h.Logs()`, `h.Flags()`, `h.Contexts()`, `h.Environments()`,
`h.Subscriptions()`, `h.DataWatches()` (those it has now: a closed surface has none left),
`h.Invocations()` (allowed or not), `h.Secret(key)`, and the
wake fires: `h.WakeFires()` (each `WakeFire`) with `h.WakeDelivered()` (how many of the fake's
subscriptions each reached, by the host's match rule). `Options.Wakes` (the manifest's
`Wakes`) makes the fake refuse an undeclared source or match arg, as the host does.
Notifications: `h.Notifications()` (every post, `Fire` set for one attached to a wake
fire, with its `NotifyResult`), `h.Notification(key)` (as the bell has it, and its
status), `h.ActiveNotifications()`, `h.NotificationWithdrawals()`. The fake applies the
key rules and routes a fire's notification as the host does: subscribe a thread
(`SubscribeWake`) to simulate a fire a thread gets, fire with none for one nobody gets.
`Options.Commands` (the manifest's) refuses a command action the manifest does not declare.

`h.WaitFor(5*time.Second, func(h *plugintest.Host) bool { … })` waits for something done
asynchronously (a goroutine, a notification). It checks the condition at once, after
every call the plugin makes to the host, and every 20 ms, so the condition may read the
plugin's own state too (behind its mutex). On timeout it fails the test with the
plugin's last log lines: a view `UpdateView` refused inside a goroutine shows up there
(the previous view stays, so a test waiting for "loaded" just times out). Calls that are
requests (`UpdateView`, `SetFlag`, `Invoke`, secrets) are recorded before the plugin's
handler returns, so after `h.Act` or `h.Command` returns their effects are visible
without waiting; notifications (`Log`, `Toast`, `SetContext`) and anything from another
goroutine need `WaitFor`.

## Patterns

The example (`example/main_test.go`) has the three tests every plugin should have.

**The manifest matches the code.**

```go
func TestManifest(t *testing.T) {
	data, _ := os.ReadFile("plugin.json")
	m, warnings, err := pluginsdk.LoadManifest(data) // the host's validation
	if err != nil || len(warnings) > 0 {
		t.Fatalf("plugin.json: %v %v", err, warnings)
	}
	if m.Version != version { // the Go constant a view or log shows: a bump cannot miss one
		t.Errorf("plugin.json says %s, main.go %s", m.Version, version)
	}
	p := plugin()
	for _, c := range m.Commands {
		if p.Commands[c.Name] == nil {
			t.Errorf("command %s is declared but not served", c.Name)
		}
	}
	// … the same for surfaces, and the counts both ways
}
```

**Commands, table-driven**, including the errors:

```go
for _, tt := range []struct{ args map[string]string; want, err string }{
	{map[string]string{"name": "Ada"}, "Hello, Ada!", ""},
	{map[string]string{}, "", "a name is required"},
} {
	res, err := h.Command(ctx, "hello", tt.args, pluginsdk.UiContext{ThreadID: "s-1"})
	…
}
```

**Every view valid, every act handled.** Decode the view and run `Validate` (the host's
checks, so a view that passes here is accepted), then act and check the next view:

```go
const inst = "ci/runs/thread:s-1" // <plugin>/<surface>/<scope>: any string works here
if err := h.OpenSurface(ctx, inst, "runs", pluginsdk.UiContext{ThreadID: "s-1"}); err != nil {
	t.Fatal(err)
}
view := func() ui.View {
	raw, _ := h.View(inst)
	var v ui.View
	if err := json.Unmarshal(raw, &v); err != nil { t.Fatal(err) }
	if err := v.Validate(); err != nil { t.Fatalf("invalid view: %v", err) }
	return v
}
if err := h.Act(ctx, pluginsdk.SurfaceAct{Instance: inst, Key: "log"}); err != nil { // a tab: the host's shape
	t.Fatal(err)
}
if v := view(); v.Tabs.Active != "log" { t.Errorf("active tab %s", v.Tabs.Active) }
```

A form submit with a stored secret arrives as `{"key": "token", "stored": true}` in
`act.Values` (read it with `act.Stored("token")`); in a test, `h.SetSecret("token", "t0k")`
plus `Values: map[string]any{"token": map[string]any{"key": "token", "stored": true}}` is
what the host would send.

**Restarts**: state that must survive a restart lives in `h.DataDir()` (and secrets).
Start one host with a `DataDir`, act, shut it down, start a second with the same
`DataDir` (and `Secrets`), and check Init restored it.

**Host calls**: give `Options.Invoke` a fake answer (decode
`p.Args`, return `CommandResult{JSON: …}` shaped like the real command's `--json`), then
assert `h.Invocations()`. Test a failure too: answer an error and check the plugin
reports it sensibly.

**Events**: feed the JSON `code-foundry events --json --source <source>` printed (a
snapshot first, `Snapshot: true`), then `WaitFor` the effect (a flag, a view, a log
line). Wait on the last thing the plugin does, not an intermediate counter.

**Secrets**: assert no log line, toast or view contains a secret's value
(`strings.Contains(fmt.Sprint(h.Logs()), value)`).

**Time**: inject a clock (`now func() time.Time`) into the plugin's state rather than
sleeping; for pollers, make the interval a field the test shortens. That a poller stops
when its work is done is testable too: count the fake `Invoke` (or `gh`) calls, wait a few
intervals, and check the count did not grow.

**A plugin still on `SetFlag`** (deprecated, `removals.md`): the fake shows each flag as
a notification, as the host does (`h.Notification("flag:s-1")`, `h.SeeThread(id)` for the
user opening the thread); `Options.Flags` seeds the ones `h.Flags()` reports in Init.

**Wake sources**: subscribe with the args an agent would give, make the event happen
(or shorten the poll interval), and check `h.WakeFires()` for the source, match, title and
payload; subscribe the same id again (a restart's re-arm) and check nothing doubled;
unsubscribe and check the plugin stopped watching (no new fires after a few intervals).
For a restart, start with `Options.WakeSubscriptions` (and a data dir holding what the
plugin saved): the plugin re-arms those and, on `OnWakeArmed`, drops the saved ones that
were not replayed.
Check every message about an event ends with `pluginsdk.WakeHint(...)`.

## What plugintest does not do

It does not evaluate `when` clauses, ask a command's `confirm`, check that command
buttons name a command that exists, coalesce views, keep log buffers, or store secrets from forms. Those are the daemon's:
after `go test ./...` passes, run the plugin for real (the skill's loop, steps 5 and 6)
and check `code-foundry plugin list` (state, NOTE), `plugin logs <name>` (no refused
views or calls), `plugin surface` for each surface and `plugin act` for each event.
`plugin surface` prints the view the host accepted and the elements an act can name.

## Inspect a custom page without opening a window

Run these commands against a development install. The daemon opens the
surface in the requested context. It does not execute the HTML or simulate
a mouse click. Executable plugins still run their normal surface handlers.

```sh
code-foundry plugin surface pulse overview --model --json
code-foundry plugin surface pulse overview --read thread.list --json
code-foundry plugin surface pulse activity --thread "$thread" --model --json
```

Read `instance`, `version`, `kind`, `model` and `actions`. A standalone view
and a linked one can have different models and operations. `--model`
omits package files, inline HTML, storage and document handles. The model
contains whatever the plugin published, so treat it as application data.
For a native view, omit `--model` to see the host nodes and element keys.

- **Executable plugins** publish the model and action keys for inline and
  packaged pages. Use the same `plugin act --key` as for a button. For
  example, in Hello, select `run-list`, inspect `--model`, then use a
  Rerun key from `actions` and read the queued count again.
- **Backend requests** take JSON input and return `data` to the caller.
  For Minimal, inspect `requests` in the model and run
  `code-foundry plugin act minimal status --thread "$thread" --request set-count --args '{"count":0}' --json`.
  Add `--version` with the observed revision to reject stale form input.
  Verify both the previous count in the reply and the updated model.
  Use `plugintest.Host.RequestPage` in Go tests.
- **Frontend-only pages** report their initial context as `model`. Retrieve
  data with a name from `reads` or `events`. A read returns its result in
  `data`. A snapshot returns an array of all initial event payloads, possibly
  empty. A source can include other threads. No subscription stays open.
- Pass a name from `commands` to `plugin act --invoke`. The `arguments` map
  lists accepted field names for each operation with arguments. Supply typed
  JSON in `--args` (up to 8 KiB). The host derives the target thread.
  A command returns its own result. If `asked` is true, approval is still
  pending in the app. Do not report success or retry the command automatically.
  `--yes` answers the command's question, so nothing is pending.

For example, a test plugin that declares "thread.get" and "thread.pin" can
pin a scratch thread and verify the result. Inspect the current version
before acting.

```sh
version=$(code-foundry plugin surface board detail --thread "$thread" --model --json | jq -r .version)
code-foundry plugin act board detail --thread "$thread" --version "$version" --invoke thread.pin --args '{"pinned":true}' --json
code-foundry plugin surface board detail --thread "$thread" --read thread.get --json
```

The optional `--version` guards against changes to the inspected view in the
running daemon. Refresh the model after a restart, idle expiry or stale
version error. Data from events and reads can change without a view update.
Run `--shot`, `--design`, `--watch` and the one-shot inspections separately.

## When a page fails

Only the app runs a page, so open its tab (`code-foundry plugin open <name> <surface>`)
or take a `--shot`. The reason is then in three places, with the file and line where
WebKit gives them:

- the tab, under "Custom view failed";
- `code-foundry plugin surface <name> <surface>`, under the instance line, while the tab
  is open, as "the page failed in the app: …", or "page error in the app: …" for one the
  page survived. `--model --json` has them as `pageErrors`;
- `code-foundry plugin logs <name>`: "page <instance> failed: …", or
  "screenshot of <name>/<surface> failed: …". This stays after the tab closes.

| Reason | Cause |
|---|---|
| `ui/gone.js is not in the plugin` | A script that is not packaged. `Could not load ui/app.js: ui/rows.js is not in the plugin` is an import in it. Check the path and the build's output. |
| `TypeError: … (ui/app.js:4:28)` | Thrown while a script loads or the page first renders, or a rejection that nothing caught before anything was drawn. |
| `An error in a plain script, a timer or an event handler. …` | WebKit hides what was thrown there. Load the script with `type="module"`. In a timer or an event handler, catch the error and call `reportError(error)`: that one keeps its message and place. |
| `The page was not ready after 5 seconds. …` | A script still runs, such as an endless loop. |

Fix the file and save. With `plugin dev --watch` the tab opens the page again by itself.

## Review layout and accessibility

With the macOS app open, run a design check for each surface. Give each
run a new output directory. These commands cover the two Pulse views.

```sh
code-foundry plugin surface my-board overview --design ./board-check
code-foundry plugin surface my-board activity --thread "$thread" --design ./linked-check
```

Each directory gets four PNGs and `report.json`. The app draws the
built-in light and dark themes at 320 × 720 and 840 × 720 CSS pixels.
The main window's theme stays unchanged. Use `--shot` for the current
theme or a specific size. The terminal summary goes to stderr with
`--json`, leaving stdout for the usual surface data.

Read the PNGs alongside the report. Each entry names a file, scheme,
view version, viewport width and height, content height and `overflowX`.
The captures happen in sequence. A new mount can get a new version,
and live data can change. Use stable fixtures for comparisons.

- Investigate positive `overflowX` in CSS pixels. Try wrapping action
  groups and setting `min-width: 0` on flex items. Keep intentionally
  wide tables in their own scroll areas. A large `contentHeight` simply
  means the view scrolls vertically.
- Inspect both widths for cut-off text, clipped menus, hidden actions
  and collisions. Outer measurements cannot detect clipping inside a
  nested scroller. Repeat with empty data, long names and errors.
- In both themes, check contrast of text, focus rings, borders and
  disabled controls. Pair status colours with text or distinct shapes.
- In the interactive tab, use Tab and Shift-Tab through all controls.
  Keep focus visible, allow Escape to dismiss popovers and return focus
  to the trigger. Provide keyboard moves for every draggable list.
- With VoiceOver, check names for icon buttons, labels for inputs,
  heading order and announcements for status changes. Respect reduced
  motion and keep controls usable at increased zoom.

The report describes layout. Keyboard behavior, screen reader output
and contrast still need review. Custom CSS is welcome.

## Against the daemon

What the unit tests cannot show, with the plugin linked by `plugin dev` (its folder, and
any scratch project you `code-foundry project add` to test against, must be under the
home directory; so must an unpacked release tarball you try):

- **Linked with `--watch`**, the daemon scans the folder (not `bin`, `dist`,
  `node_modules`, dot entries or the folder of `exec[0]`), runs the build after a change
  and restarts the plugin. `plugin surface` and `plugin act` first wait for the build of
  any edit you just made and the restart, so their view is your source's; when the build
  failed they fail with `build failed: code-foundry plugin logs <name>`, where its output
  is (source `build`). `plugin dev "$PWD" --watch` again rebuilds by hand;
  `--build "<cmd>"` changes the command (kept), `--watch=false` stops watching. A build
  that rewrites a watched file with new content every time loops: generate into an
  ignored folder.

- `code-foundry plugin <name> <command> [args] --thread <id>`: a command, as its view
  button would run it.
- `code-foundry plugin surface <name> <surface> --thread <id>` opens the surface for that
  thread as its tab would and prints the view the host accepted and the elements an
  act can name (a command button with its args). It returns at the first view: a surface
  that renders "Loading" first shows that; add `--settle 2s` to wait until no new view
  has come for 2 s (at most 30 s), or watch:
  `code-foundry plugin surface <name> <surface> --thread <id> --watch > /tmp/view.txt &
  pid=$!; sleep 5; kill $pid`. The instance stays open 10 minutes after the last look.
  `--thread` (and `--project`) take a unique suffix; the global `--context-thread` works
  too.
- **Look at what you drew**: `code-foundry plugin surface <name> <surface> --thread <id>
  --shot /tmp/s.png` prints the view, then writes a PNG of it as the open app draws it (in
  its theme, 420 by 900 CSS px, about a pane beside a thread; `--width`, `--height`: try 300). Read the PNG: a valid view can
  still be cramped, cut off or unreadable. A view taller than the shot says which
  `--height` to pass. With the app closed it prints the reason and exits 1; it never
  opens the app. A custom view draws its WebKit page with the host header
  and controls. A page that fails returns the reason ("When a page fails"). The shot waits
  for the initial data and fonts. It does not wait for arbitrary application
  timers or capture the current tab's transient state.
- `code-foundry plugin act <name> <surface> <event> --thread <id>` acts as a click: the
  event name positionally or `--key <element key>`, `tab --key <tab key>` for a tab,
  `--value` for a field's change, `--values '{"field": "…"}'` for a submit. An event goes
  to the plugin; a command button (`--key <button>`, or its command name positionally)
  runs its command with the tab's context, as the GUI does (a form's values become its
  args; a command that asks first needs `--yes`), and prints the command's result. Then
  it prints the view once no new one has come for `--settle` (default 500ms), so there
  is no need for a `plugin surface` after it; `--quiet` prints only what happened.
- **A `pr` surface** needs a thread whose worktree is on the pull request's head branch:
  that is how the daemon links a thread to a pull request (naming its URL or number in a
  prompt does not). A shallow clone under home is enough:
  ```
  git clone --depth 1 --branch <head-branch> https://github.com/<owner>/<repo> ~/cf-scratch/<repo>
  code-foundry project add ~/cf-scratch/<repo>
  code-foundry thread new --project <repo> --name test --created-by=
  ```
  Its `when` usually reads `pr.checks.*`: the first try for a thread fails with "not known
  yet" while the pull request and its checks are fetched; retry after a few seconds, unless
  the reason says that they could not be read or listed (`manifest.md`). A
  daemon with no app window open (an isolated test daemon) polls GitHub only every 15
  minutes, so after pushing a commit or rerunning CI, `code-foundry pr refresh
  <owner>/<repo> <number>` fetches the pull request and its checks now.
- `code-foundry thread new --no-project --name test --created-by=` makes a thread to
  test against (no prompt: nothing is sent to Claude). Never send a prompt just to test.
- `code-foundry plugin logs <name> --lines 50` after each step: refused views and calls,
  errors of your pages, your own log lines.
- **Wake sources**: `code-foundry plugin wakes <name>` lists them with the line that
  subscribes. Subscribe a test thread (`thread new --no-project --created-by=` as above):
  `code-foundry thread subscribe --id <thread> --plugin <name>/<source> --arg k=v`;
  `thread subscriptions --id <thread>` shows it; make the event happen (or a command that
  fires it), then `code-foundry thread items --id <thread>` shows `wake: <title>`. The
  wake starts the stopped thread's Claude (one cheap turn): unsubscribe when done.
- **Ask again.** The user's yes, secrets and the data dir outlive `plugin uninstall <name>`
  (for a dev plugin it removes only the link), so a reinstall or a new `plugin dev`
  starts without asking. To see the question as a new user does, `code-foundry plugin
  uninstall <name> --purge` first (it deletes the plugin's secrets and data too). Linking
  the same name from another folder is another source: `plugin dev --force` deletes what
  the old one left (secrets, data), removes its threads and asks again.
  `plugin uninstall` removes the plugin's threads too (`plugin disable` only archives
  them).
