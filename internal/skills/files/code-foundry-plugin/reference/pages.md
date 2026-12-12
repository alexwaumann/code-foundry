# Custom plugin pages

{{cf.provenance}}

Set `"uiVersion": 2` in plugin.json and package each HTML document under `ui/`.
The app owns the tab, header and view switch. The page handles its own scrolling.

## Frontend-only tabs

Choose a starting point by the data and interactions the plugin needs.

| Starting point | Command | What to edit |
| --- | --- | --- |
| Standalone, no grants | `code-foundry plugin new review-list "$HOME" --template checklist` | Edit the labelled checkboxes and stable values in `ui/index.html`. Plain JavaScript stores completed IDs. |
| React with host data | `code-foundry plugin new my-board "$HOME" --frontend` | Pulse includes a live board and a separate thread detail view. `--template pulse` selects the same starter. |
| Go executable | `code-foundry plugin new my-tool "$HOME"` | The default `minimal` template starts with Go. See **Pair a packaged frontend with a Go backend** for a custom body. |

In the generated `code-foundry-plugin-<name>` folder, edit `plugin.json`
and the files in `ui/`. Run `code-foundry plugin dev "$PWD" --watch --follow=false`.
Follow the permission instructions in the skill. Saving a file reloads the
tab. An explicit `--build` can run a bundler. Keep source files and build
tools outside `ui/`.

Choose scope **per surface**. The Pulse starter has two independent entries.

| Scope | Where to open | Starter |
| --- | --- | --- |
| `global` | Pane **+ → Plugins → My Board** or **Show My Board** | `overview` loads `ui/index.html`. Works with no thread. |
| `thread` | A thread's **Open → My Board thread** or **Show My Board thread** | `activity` loads `ui/thread.html` for that thread. |

Keep either entry, both or add more. Give each a unique id and a useful title.
Several surfaces can share an entry. For a standalone calculator, keep only
the global surface and omit `permissions`. An active thread never becomes a
global tab's context. Each view has its own `instance` and presentation state.
Permissions are granted to the installation. Request only what it uses.

Omit `exec`. Each panel surface needs an `entry` such as `ui/index.html`.
Use relative URLs like `./app.js` and `./style.css`. Everything under `ui/` is
public to the package. Keep it to 4 MiB and 256 files and directories including
`ui/`. Use UTF-8 HTML, JS, MJS, CSS or SVG, common web images, WOFF and WOFF2.
Avoid symlinks, hidden files, spaces and escaped paths. Network access is off.

The injected client works from a module or an inline script. For this example,
ask for `"events": ["threads"]` and `"commands": ["terminal.new"]` inside
`permissions`. Delete unused grants from the starter.

```js
const button = document.querySelector("button")
cfView.subscribe(({ model, actions }) => {
  button.disabled = !actions.includes("open-terminal")
  button.title = model.threadId || ""
})
button.onclick = async () => {
  if (!await cfView.open("terminal")) button.title = "Could not open terminal"
}
const unsubscribe = cfView.on("threads", ({ event, snapshot }) => {
  const list = event.threadList
  if (snapshot && list.snapshot) replaceRows(list.snapshot.threads || [])
  if (list.updated) updateRow(list.updated)
  if (list.removedId) removeRow(list.removedId)
})
```

Supply the row functions for your UI. Event permissions cover the **whole source**,
including other threads. See `events.md` for payloads. A feed starts with its
snapshot where available and can repeat it after reconnecting. Call the returned
function to stop listening. Leaving the page releases its subscriptions.

The model holds the surface context. On a thread surface, `thread.open` enables
`cfView.open("thread")` and `terminal.new` enables `cfView.open("terminal")`.
Call from a user gesture and check the returned boolean. The app supplies the
thread and places the tabs. A terminal starts a normal shell. **Details** shows
package information, event access, reads and available actions even if the page fails.
For background work or custom commands use an executable.

To inspect the page with the GUI closed, run
`code-foundry plugin surface <name> <surface> --model --json`. Add
`--thread <id>` for a linked view. See `testing.md` for reads, snapshots,
actions and version checks.

## Reusing a terminal for a task

Use a companion for **Open review terminal** or **Return to build shell**.
One task key identifies one terminal in this surface instance. A standalone
board and each thread's detail view have independent keys. Pick a stable key
such as `review.42` with 1–64 ASCII letters, digits, dots, underscores or hyphens.
Start with a letter or digit. Avoid timestamps and random IDs on each click.

For a single **Open terminal** button, request only
`"commands": ["companion.open"]` inside `permissions`. Pulse uses this pattern.
In a frontend-only view, invoke directly from a click or key press.

```js
import { view } from '@cf/view'

button.onclick = async () => {
  const result = await view.invoke("companion.open", { task: "review.42" })
  errorLine.textContent = result.ok ? "" : result.error
}
```

Each operation needs its own exact grant. All take the same task argument.

| Grant | Call | Effect |
| --- | --- | --- |
| "companion.open" | `view.invoke(name, args)` | Focus the existing tab where the user placed it, or open a new shell. |
| "companion.focus" | `view.invoke(name, args)` | Focus an existing tab. Fail if it is missing. |
| "companion.detach" | `view.invoke(name, args)` | Remove this task's link and keep the user's shell running. |
| "companion.status" | `view.read(name, args)` | Read `data.state` and `data.retained` without changing focus. |

The state describes the **tab**. It can be `open`, `hidden` (put away with
the thread) or `missing`. Open and focus can bring a hidden tab back. Wake
a snoozed thread first. A retained tab stays open when the thread closes.
A standalone terminal is always retained.

On a thread surface the shell starts in the linked checkout. Other surfaces
use the user's home directory. The user can move the tab, change **Closes
with thread** or choose **Detach**. Closing the plugin leaves the terminal
alone. Opening the same task after detach starts a separate shell. These
grants expose no terminal ID, shell input or output.

In an executable plugin, handle a surface action in Go. Use the instance
from `SurfaceOpen` and check `h.HasCapability(pluginsdk.CompanionCapability)`.
For a packaged page backed by Go, use the usual declared event button and
`view.act(key)` to reach that action.

```go
state, err := h.Companion(ctx, instance, pluginsdk.CompanionOpen, "review.42")
```

The Go method returns the link state after the operation. The other operations
are `pluginsdk.CompanionFocus`, `pluginsdk.CompanionStatus` and
`pluginsdk.CompanionDetach`. To run a tool in a plugin-owned terminal, see
`owned.md` for the separate terminal permission.

## Reading and changing application data

A frontend-only page can request **exact** names under `permissions.commands`.
There are no command globs for frontend-only plugins. The host lists the
grants that apply to this view in **Details** and in each snapshot's
`reads` and `commands`. Thread-specific operations only appear in a thread
view. A global view can read lists without a selected thread.

For example, grant `["thread.list", "thread.get", "thread.pin"]` and import
`view` from `@cf/view` or use `window.cfView`. Wait for the first snapshot.

```js
async function recent() {
  const result = await view.read("thread.list", { status: "idle", limit: 20 })
  if (!result.ok) throw new Error(result.error)
  return result.data.threads ?? []
}

view.subscribe(({ commands }) => {
  pinButton.hidden = !commands.includes("thread.pin")
})
pinButton.onclick = async () => {
  const result = await view.invoke("thread.pin", { pinned: true })
  statusLine.textContent = result.ok ? result.message : result.error
}
```

Call `view.read(name, args)` on mount or to refresh a snapshot. For continuous updates
use a permitted event source. Each read is a single point in time.
The JSON result uses the existing command's `--json` shape. The generated
TypeScript declarations describe common fields. An empty proto list can
omit the field entirely.

| Read | Arguments |
| --- | --- |
| `thread.list` | Optional `archived` boolean, `status`, `state`, `project`, `workspace`, `label` and positive integer `limit`. Filters use the CLI values. |
| `project.list`, `workspace.list` | None. These lists cover the whole application. |
| `pr.checks` | `{ "repo-slug": "owner/repo", number: 123 }`. Omit both fields to use the linked thread's pull request. |
| `thread.get` | None. Returns the linked thread. |

Call `view.invoke(name, args)` directly from a click or key press. The app allows one
action per gesture. The host supplies the linked thread. A page cannot set
the linked thread ID, confirm a prompt itself or pass extra CLI flags.

| Command | Arguments |
| --- | --- |
| `thread.rename` | `{ name: "New title" }` |
| `thread.pin` | `{ pinned: true }` or `{ pinned: false }`. Changes the app's sidebar. Pulse's local pin order is independent. |
| `thread.archive` | None. Archives only the linked thread. |

Both methods resolve to `{ ok: false, error }` on refusal or failure.
On a mounted page, `view.invoke(name, args)` waits for the user to answer a confirmation
in that window and for the command to finish. On failure, handle `reason`
when present. It can be `declined`, `cancelled`, `timeout` or `failed`.
A confirmation times out after 90 seconds. Pass an optional `AbortSignal`
as the third argument to withdraw a pending question. Cancelling after
submission stops waiting and may leave a completed change. Never retry
automatically. Read the current state before offering another attempt.

On success, check `asked` for compatibility with older hosts and headless
calls. If true, confirmation is still pending. Otherwise inspect `message`,
`exitCode` and `data`. Mutations return null for `data`. Read the updated
record with a separate grant when needed.

Allow up to eight pending calls per page and 32 calls per second across
the plugin. Keep arguments within 8 KiB of UTF-8 JSON and responses within
2 MiB. Pass JSON booleans and numbers directly. Use the result of
`view.getSnapshot()` to check capabilities before calling a newer host API.

## Acting on a pull request

A frontend-only page needs an exact `permissions.commands` grant for
each action. These actions work with or without a linked thread. Always
pass `{ repo, number }` for the PR shown to the user. Additional fields
belong in the same object.

| Manifest grant | Additional fields |
| --- | --- |
| "pr.refresh" | None. Refresh this PR's detail from GitHub. |
| "pr.ready", "pr.draft" | None. Change draft status. |
| "pr.close", "pr.reopen", "pr.revert" | None. Close and revert ask for confirmation. Revert opens a new PR. |
| "pr.checkbox" | `index` starts at zero. Include the exact source `text` after the box, even if empty, and the desired boolean `checked`. |
| "pr.review.request" | `login`, optional `kind` ("user" or "team") and optional `requested` (false withdraws). |
| "pr.comment" | Nonempty Markdown `body`. |
| "pr.review" | `verdict` ("approve", "comment" or "request-changes") and `body` (optional for approval). |
| "pr.merge" | `method` ("merge", "squash" or "rebase"), full `headSha` and optional boolean `deleteBranch`. |
| "pr.auto-merge" | Use `method` and full `headSha` to enable. Use only `off: true` with the target to disable. |

Use the commit SHA from the detail the user reviewed. If the head changed,
show fresh detail and wait for a new decision. Keep the button disabled
while its call is pending. A watcher can keep the displayed data current.

```js
button.onclick = async () => {
  button.disabled = true
  try {
    const result = await cfView.invoke("pr.checkbox", {
      repo, number, index: 0, text: firstItem.source, checked: true
    })
    statusLine.textContent = result.ok ? result.message : result.error
  } finally {
    button.disabled = false
  }
}
```

## Watching pull request data

A frontend-only package can request any of these exact names in
`permissions.commands`. They work in global and linked views. Check
`snapshot.reads` for availability. Grant only what the view displays.

| Manifest grant | Arguments | Data |
| --- | --- | --- |
| "pr.viewer" | `{}` | Authentication state, optional viewer, fetch time and last error. |
| "pr.dashboard" | `{}` or `{ projects: true }` | Viewer, authored and review queues, merged and reviewed PRs, activity, tracked repositories and optional project queues. |
| "pr.branch" | `{ repo, branch }` | PRs for the head branch. |
| "pr.detail" | `{ repo, number }` | Optional `detail` with PR, body, labels, checks, reviews, commits, comments and refresh state. |
| "pr.reviewers" | `{ repo, number, query? }` | Reviewer candidates. Limit the search text to 256 UTF-8 bytes. |

Use `"owner/name"` for `repo` and a positive integer for `number`.
The dashboard grant includes viewer data. A detail or branch grant can
read explicit targets available to the signed-in account, even without
a linked thread. No event grant is required. These reads share the host's
GitHub cache. Handle missing data, `lastError`, disabled dashboards and
truncated lists. A successful read can return stale data during a refresh.

```js
const stop = cfView.watch("pr.dashboard", {}, result => {
  if (!result.ok) return showError(result.error)
  renderQueue(result.data.reviewRequested)
})
// Call stop() when leaving the queue.
```

`watch` can run before the first snapshot. Each successful update is a
complete value. Keep the last good value across transient errors. Stop
watching targets you no longer display. Each page can watch up to 16
resources. For React, import `useResource` from `@cf/view`.

```tsx
function Title({ target }) {
  const { data, error, loading } = useResource("pr.detail", target)
  return <h2>{data?.detail?.pullRequest?.title ?? error ?? (loading ? "Loading…" : "No pull request")}</h2>
}
```

Pass `null` as the target to suspend the hook. Switching targets clears
the previous value. For a single lookup after mounting, use
`await view.read("pr.reviewers", { repo, number, query }, controller.signal)`.
The optional third argument is an `AbortSignal`. Abort the previous
search when the input changes. Check `result.ok && !result.asked`
before reading `result.data`.

Inspect the grants with `code-foundry plugin surface <name> <surface> --model --json`.
To inspect a single result, run

```sh
code-foundry plugin surface my-board board --read pr.detail \
  --args '{"repo":"owner/name","number":42}' --json
```

## Frontend SDK

Both packaged and executable-backed documents can use the host's ES modules.
React and the stylesheet are optional. Keep your own CSS after the library.

```html
<link rel="stylesheet" href="cf-sdk://v1/ui.css">
<main id="app"></main>
<script type="module">
  import { createElement as h } from 'react'
  import { createRoot } from 'react-dom/client'
  import { Button } from '@cf/ui'
  import { Plus } from '@cf/icons'
  import { usePreference } from '@cf/view'

  function Counter() {
    const [count, setCount] = usePreference('count', 0)
    return h(Button, { onClick: () => setCount(n => n + 1) }, h(Plus), count)
  }
  createRoot(document.getElementById('app')).render(h(Counter))
</script>
```

The import map provides React 19, React DOM, `react/jsx-runtime`, the app's
components and type roles, Lucide React icons and the following `@cf/view` exports.

| Export | How to use it |
| --- | --- |
| `view` | The same client as `window.cfView`. Read `view.getSnapshot()` for the current snapshot or null before mounting. |
| `useView<Model>()` | React snapshot or null. The default model is the scope context. Pass the model type for an executable-backed document. |
| `useEvent<T>(source, callback)` | Listen while mounted. The callback gets `{source, event, snapshot}`, with `event` of type T. |
| `useThreads()` | Requires `threads`. Shares one list across components, null until the first snapshot. Check `archivedAt` if you want active threads only. |
| `useThread(id)` | Shares the same source-wide `threads` grant and index. Returns null while loading and undefined for a missing ID. A linked view can pass `useView()?.model.threadId`. |
| `VirtualList` | Pass `label`, `items` (unique string IDs), `renderItem(id, index)` and an optional `estimateSize` in CSS pixels. Rows scroll with the document and measure their own height. |
| `usePreference(key, initial)` | A saved JSON value and setter. Keys share 8 KiB per page and context. |
| `useDraft(key, initial)` | A value and setter for temporary tab state such as a filter. Keys share a separate 8 KiB in memory. |
| `Sortable` | A vertical list. Pass `label`, `items` (unique string ids), `getLabel(id)`, `renderItem(id)` and `onReorder(ids)`. The grip supports drag, arrows, Home and End. See the starter's `ui/overview.js`. |

For a large collection, filter and sort before passing the IDs to `VirtualList`.
Keep drafts keyed by ID outside the row. Rows outside the viewport can unmount.
Use normal document scrolling and put padding inside the rows. Keep a separate
short `Sortable` list for pins, as Pulse does. Only mounted text is available
to the browser's find command. Offer a filter or search for the entire dataset.

The thread hooks publish snapshots immediately and group incremental changes
for the next animation frame. A detail view skips renders for unrelated deltas.
Use `useEvent` or `view.on("threads", callback)` for every event in order.
The host releases the document when the pane switches tabs.
If WebKit crashes or the document
stops answering, the shell shows the standard view or package details and
offers Retry. Save important edits as they happen. Retrying creates a fresh
document and does not replay commands.

The starter runs without installing dependencies. For TypeScript, the generated
`sdk.d.ts` describes the same modules. Run `bun install` and `bun run check` to
check your code. For TSX, put source under `src/` and point a module script at
your bundled output. For example, this builds `ui/dist/app.js`.

```sh
bun build src/app.tsx --production --external react --external react-dom --external '@cf/*' --outfile ui/dist/app.js
```

Use that as the dev watch build command. Bundle other npm packages with the
app. Keep React external so your code and the SDK use the same React runtime.
For releases package the manifest and public assets. Keep `node_modules` outside
the release directory.

## Pair a packaged frontend with a Go backend

Keep `exec` and declare an entry for **every** surface. A standalone board
and a linked detail can share a document or use different ones.

```json
{
  "name": "builds", "version": "1.0.0", "protocol": 1, "uiVersion": 2,
  "exec": ["bin/builds"],
  "surfaces": [
    {"id":"board","title":"Builds","scope":"global","entry":"ui/board.html"},
    {"id":"run","title":"This run","scope":"thread","entry":"ui/run.html"}
  ]
}
```

Register a Go surface factory for each ID. The board opens without a thread.
The run gets its link in `open.Context.ThreadID`. Use the Go SDK for event
feeds, secrets and host operations. Send a new model and the operations
available at this revision. Keep the page key stable to preserve focus.

```go
return h.UpdatePage(open.Instance, pluginsdk.Page{
    Key: "results", Title: "Results", Summary: "One failed build",
    Model: map[string]string{"build": build},
    Actions: []pluginsdk.PageAction{{Key: "retry", Label: "Retry build"}},
})
```

Use `cfView.subscribe` to paint the model and enable Retry only while
`snapshot.actions.includes("retry")`. Call `await cfView.act("retry")`
directly from a user gesture. The backend receives `SurfaceAct.Action`
and `SurfaceAct.Key` set to `retry`. Recheck business rules in the backend.
A revision can omit an operation at any time. The host rejects stale action
versions. The same operations work from Details and `plugin act --key`.

Use lowercase names of up to 64 characters for keys. Use letters, numbers
and single hyphens. Avoid the reserved `cf-` action prefix. A page has up to
128 actions and requests combined. Keys must be unique across both lists. The optional plain summary can use 1024 characters.
The host advertises `view.page.v2`. Each `view/update` carries
`uiVersion: 2`, `instance` and a `view` with the page fields above.
The manifest and wire format must agree.

## Send form data to your Go backend

Use fixed actions for simple buttons. For a form, add
`Requests: []string{"set-count"}` to the page only when
`h.HasCapability(pluginsdk.PageRequestCapability)`. Omit a name whenever
that operation is unavailable. Request names follow the action key rules.

Implement `Request(ctx context.Context, req pluginsdk.PageRequest) (any, error)`
on your surface. Check `req.Name` and decode the input into a struct.

```go
input, err := pluginsdk.DecodePageInput[struct {
    Count *int `json:"count"`
}](req)
if err != nil {
    return nil, err
}
if input.Count == nil || *input.Count < 0 || *input.Count > 999999 {
    return nil, fmt.Errorf("enter a count from 0 to 999999")
}
```

The pointer distinguishes zero from missing input. Decoding rejects unknown
fields. Check business rules in Go and use the opened surface for the target.
Return JSON for the caller and publish changes for everyone with `Host.UpdatePage`.
Keep secrets out of the model, reply and errors. See the Minimal starter for
the full handler, including how it updates state under a lock.

```js
cfView.subscribe(snapshot => {
  form.hidden = !snapshot.requests?.includes("set-count")
})
form.onsubmit = async event => {
  event.preventDefault()
  const result = await cfView.request("set-count", { count: field.valueAsNumber })
  message.textContent = result.ok ? "Previous count " + result.data.previous : result.error
}
```

Call directly from a user gesture. With TypeScript, use
`view.request<{ previous: number }>("set-count", { count: 42 })` from
`@cf/view`. Supply an optional AbortSignal as the third argument. Input
is a JSON object up to 8 KiB and replies can use 256 KiB. Honor the Go
context's 10-second deadline. Disable duplicate submissions while waiting.
A cancelled request may already have changed state. Check the model before
retrying. See `testing.md` for headless calls.

## Migrate an existing plugin

From the source folder run
`go run github.com/alexwaumann/code-foundry/pluginsdk/cmd/pluginui@{{cf.sdkPin}} check`.
Backend-only plugins need no UI declaration. If there is no Go toolchain,
check the entries and set `uiVersion` manually for a frontend-only package.

1. For an existing frontend-only package with valid assets, replace
   `check` with `migrate` and review the manifest diff. The tool changes
   only the manifest. It never starts the plugin.
2. For a backend, give each surface an HTML entry. Move layout and local
   input into the document. Replace `h.UpdateView` and calls to
   `ui.NewPackagedView` with `h.UpdatePage`. Convert enabled event buttons
   to named operations. Preserve scope, surface IDs, preferences, permissions
   and backend work. Add `uiVersion` 2 once every surface is ready.
3. Keep `protocol` at 1. Run `check` again. Verify the backend with
   `plugin dev`, `plugin surface <name> <id> --model --json` and
   `plugin act <name> <id> --key <key>` in a test instance. Add `--thread`
   when linked. Verify both themes, narrow panes and keyboard access.
4. Keep the old release usable until behavior and data have been verified.
   The following legacy examples are for maintaining UI 1 only.

## UI 1 only — legacy executable pages

Keep `exec` and add an `entry` only to panels that need it. For example, one
plugin can offer a standalone board, a linked view with its own document, and
a host-rendered view.

```json
{
  "exec": ["bin/builds"],
  "surfaces": [
    {"id":"board","title":"Builds","scope":"global","entry":"ui/board.html"},
    {"id":"run","title":"This run","scope":"thread","entry":"ui/run.html"},
    {"id":"history","title":"History","scope":"global"}
  ]
}
```

Register a Go surface factory for each ID. The board opens without a thread.
The run factory gets the linked thread in `open.Context.ThreadID`. The process
publishes the model and handles events. Only frontend-only pages get direct
event feeds and host calls. For an executable, use the Go SDK for those calls
and publish just the data the page needs.

For a fully custom body check `h.HasCapability(ui.PackagedPageCapability)`.
This helper creates the standard title and controls for you. Keep keys
`page-title` and `page-controls` free.

```go
retry := ui.EventButton("retry", "Rerun #"+build, "rerun").WithData(build)
v, err := ui.NewPackagedView("results", "Results", map[string]string{"build": build}, retry)
if err != nil { return err }
return h.UpdateView(open.Instance, v)
```

Use `cfView.subscribe(callback)` or `useView<Model>()` in the document.
Call `cfView.act("retry")` from a click. The handler gets `rerun` and the build
ID in `act.Data`. The browser can only choose among the enabled event keys.
Publish the next model with the same page key to keep the document mounted.

For a full standard layout, build the nodes yourself and attach
`ui.NewPackagedPage("results", "Results", model, "retry")` to `v.Page`.
The button with key `retry` must already be in that view. Omit `Page` on other
tabs to use host components. Hello's Runs tab uses this pattern.

Keep compiled HTML, styles, scripts and images under `ui/` using the file
rules above. With `--watch`, changes confined to this tree reload the files
in a running plugin. Invalid packages leave the last good snapshot in place.
For a separate frontend build, run your bundler in watch mode outside the
plugin folder and write its output into `ui/`. A change elsewhere in the
watched folder, including `plugin.json`, runs the backend build and restart.
Include the executable and the public tree in the release.

## UI 1 only — inline HTML and a standard view

Keep the useful data and actions in `Nodes`. The user can choose Standard at any
time. Older clients, surface shots and hosts without the native renderer use the
nodes. Send a single self-contained document with inline CSS and JavaScript.
Bundle it with the plugin. Keep the HTML constant across updates and send data
separately. Never interpolate model strings into source or put secrets in a view.

In Go, import `_ "embed"` and `github.com/alexwaumann/code-foundry/pluginsdk/ui`.

```go
//go:embed build.html
var buildHTML string

func buildView(canPage bool, build string) (ui.View, error) {
    retry := ui.EventButton("retry", "Rerun #"+build, "rerun").WithData(build)
    v := ui.View{Nodes: []ui.Node{ui.NewActions("actions", retry)}}
    if canPage {
        page, err := ui.NewPage("build", "Build", buildHTML, build, retry.Key)
        if err != nil {
            return ui.View{}, err
        }
        v.Page = page
    }
    return v, nil
}
```

Pass `h.HasCapability(ui.PageCapability)` as `canPage`. The capability
`view.page.v1` means the daemon accepts pages. It does not promise that a
particular client will show one. Handle the usual click event named `rerun`
in the plugin, with the build ID in `act.Data`. Publish a new view for new data.

A minimal `build.html` can use the injected client directly.

```html
<style>
  body { margin: 16px; font: 13px system-ui; color: var(--cf-text) }
  button { font: inherit; color: inherit; background: transparent;
           border: 1px solid var(--cf-divider); border-radius: 6px; padding: 4px 9px }
  button:focus-visible { outline: 2px solid var(--cf-accent) }
</style>
<button disabled>Rerun</button>
<p role="status"></p>
<script>
  const retry = document.querySelector("button")
  const status = document.querySelector("p")
  let enabled = false
  cfView.subscribe(({ model, actions }) => {
    retry.textContent = "Rerun #" + model
    enabled = actions.includes("retry")
    retry.disabled = !enabled
  })
  retry.onclick = async () => {
    retry.disabled = true
    status.textContent = await cfView.act("retry") ? "Request accepted" : "Request declined"
    retry.disabled = !enabled
  }
</script>
```

## Choosing where to keep state

Use `usePreference` for choices the user expects to find after reopening the
app. Pulse saves the ordered IDs of pinned threads. Use `useDraft` for a filter
or an unfinished edit that should survive a tab switch. The host restores the
document scroll position. For a nested scroll area, keep its position in a
draft. Keep hover, pointer movement and open menus in the document.

Each surface has its own preferences for each scope instance, active view tab
and page key (the entry path for a frontend-only page). A global board always gets
the same preferences. Two thread views get separate preferences for each
thread. Two tabs of the same board share saved preferences across opens but
have independent drafts. The last save wins. A save replaces the whole
preference object. Use the plugin process for shared or authoritative data.

The daemon keeps up to 256 KiB per plugin, including keys and JSON encoding,
in the plugin's data directory. Keep secrets out. An ordinary uninstall keeps
the file. Purging or replacing the install source clears it. To reset this
page, call `view.remember(null)`. To discard incompatible layouts, increment
`preferenceVersion` on that surface in `plugin.json` (unsigned integer, default
0). The host drops old data when that page is next opened. Drafts are best
effort and can be evicted. Closing a tab or restarting the app clears them.

## The page contract

- `window.cfView.subscribe(listener)` returns an unsubscribe function. The listener
  gets the latest `{ instance, version, model, actions, state, draft, events, reads, commands }` when available and on each new
  version. Executables supply their own JSON model. Read `state` defensively.
  Either may be null. A change to the page key or document reloads the page.
- `cfView.remember(value)` replaces `state` and saves it asynchronously.
  `cfView.rememberDraft(value)` replaces `draft` in memory. Both take at most
  8 KiB of UTF-8 JSON each. Pass null to clear. React hooks use named fields
  of these same objects. Save the final selection on drop.
- `await cfView.act(key)` asks to activate one of the keys in `actions` and returns
  whether the plugin took it. Call directly from a click or key press. UI 2
  publishes named operations. Legacy views expose enabled, idle event buttons
  outside forms. The host supplies the context. An old version, missing user input or a pending action can
  decline the request. A timeout also returns false. Check the next model before
  retrying a request with side effects.
- The document runs in a sandbox with an opaque origin. Inline scripts and
  styles, data fonts, and data or blob images work. Put network requests and
  long-running work in the plugin process. There is no Wails or thread-page API.
  The document can disappear whenever the tab leaves the screen.
- The executable's model, actions, nodes and any inline HTML share the 256 KiB
  encoded view budget (excluding log text). Packaged files have a separate
  4 MiB budget across all entries. Give the page a unique key and a short
  title for the switch.

## Design checks

The host updates CSS variables and `color-scheme` live. Start with
`--cf-surface`, `--cf-text`, `--cf-text-muted`, `--cf-divider` and `--cf-accent`.
You control the CSS. Check contrast in light and dark themes and resize from a
narrow pane to full screen. Provide keyboard alternatives to dragging and keep
focus visible. Try switching to Standard and back after changing the selection.
Use `plugintest` with and without the capability. With the macOS app open,
run `code-foundry plugin surface my-board overview --design ./review-images`.
See **Review layout and accessibility** in `testing.md` for the report and
interactive checks. For a specific size and your active theme, use `--shot`.

```sh
code-foundry plugin surface pulse overview --shot /tmp/board.png --width 720 --height 540
code-foundry plugin surface pulse activity --thread "$thread" --shot /tmp/detail.png --width 300
```

A shot opens a fresh document with saved preferences, the current model,
initial source snapshots and granted reads. It cannot invoke commands,
send actions or save edits. Unsaved drafts, scroll positions and the
choice to show Standard or Details stay with the interactive tab. Try those
and the keyboard and pointer interactions in the app.
