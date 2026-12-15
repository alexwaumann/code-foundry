# Custom plugin pages

{{cf.provenance}}

Set `"uiVersion": 2` in plugin.json and package each HTML document under `ui/`.
The app owns the tab and its context menu. The page fills the pane and handles scrolling.

## Frontend-only tabs

Choose a starting point by the data and interactions the plugin needs.

| Starting point | Command | What to edit |
| --- | --- | --- |
| Standalone | `code-foundry plugin new review-list "$HOME" --template checklist` | Edit the labelled checkboxes and stable values in `ui/index.html`. Plain JavaScript stores completed IDs. |
| React with host data | `code-foundry plugin new my-board "$HOME" --frontend` | Pulse includes a live board and a separate thread detail view. `--template pulse` selects the same starter. |
| Go executable | `code-foundry plugin new my-tool "$HOME"` | The default `minimal` template starts with Go. See **Pair a packaged frontend with a Go backend** for a custom body. |

In the generated `code-foundry-plugin-<name>` folder, edit `plugin.json`
and the files in `ui/`. Run `code-foundry plugin dev "$PWD" --watch --follow=false`.
The first run asks the user once (see the skill). Saving a file reloads the
tab. An explicit `--build` can run a bundler. Keep source files and build
tools outside `ui/`.

Choose scope **per surface**. The Pulse starter has two independent entries.

| Scope | Where to open | Starter |
| --- | --- | --- |
| `global` | Pane **+ → Plugins → My Board** or **Show My Board** | `overview` loads `ui/index.html`. Works with no thread. |
| `thread` | A thread's **Open → My Board thread** or **Show My Board thread** | `activity` loads `ui/thread.html` for that thread. |

Keep either entry, both or add more. Give each a unique id and a useful title.
Several surfaces can share an entry. For a standalone calculator, keep only
the global surface. An active thread never becomes a
global tab's context. Each view has its own `instance` and presentation state.

Omit `exec`. Each panel surface needs an `entry` such as `ui/index.html`.
Use relative URLs like `./app.js` and `./style.css`. Everything under `ui/` is
public to the package. Keep it to 4 MiB and 256 files and directories including
`ui/`. Use UTF-8 HTML, JS, MJS, CSS or SVG, common web images, WOFF and WOFF2.
Avoid symlinks, hidden files, spaces and escaped paths. A page can also use the
network: see `network.md`.

The injected client works from a module or an inline script.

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

Supply the row functions for your UI. A subscription covers the **whole source**,
including other threads. See `events.md` for payloads. A feed starts with its
snapshot where available and can repeat it after reconnecting. Call the returned
function to stop listening. Leaving the page releases its subscriptions.

The model holds the surface context. On a thread surface, the threads source enables
`cfView.open("thread")` and `terminals.open` enables `cfView.open("terminal")`.
Call from a user gesture and check the returned boolean. The app supplies the
thread and places the tabs. A terminal starts a normal shell. **Details** shows
package information, event access, reads and available actions even if the page fails.
For background work or custom commands use an executable.

To inspect the page with the GUI closed, run
`code-foundry plugin surface <name> <surface> --model --json`. Add
`--thread <id>` for a linked view. See `testing.md` for reads, snapshots,
actions and version checks.

## Navigation

Read `navigation.md` for independent PR or item tabs, opening another
surface of this plugin, navigating to a native PR or diff, offering host
dialogs for PR threads and agent tasks, and opening,
focusing or detaching a companion terminal for a task.

## Reading and changing application data

`manifest.md` lists every operation a page has. Each snapshot's
`reads` and `commands`, and **Details**, name the ones that apply to this view. Thread-specific operations only appear in a thread
view. A global view can read lists without a selected thread.

For example, import `view` from `@cf/view` or use `window.cfView`. A call made
before the page is connected, such as a read in its first script, is sent once it is.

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
| `git.worktrees` | `{ projectId }`. A project's checkouts and their Git status, also to watch. See `git.md`. |
| `git.changes`, `git.compare`, `git.file` | What differs in a checkout. See `git.md`. |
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

Both methods resolve to `{ ok: false, error }` on refusal or failure. A failed read also
has a `code` (see "Why a read failed").
On a mounted page, `view.invoke(name, args)` waits for the user to answer a confirmation
in that window and for the command to finish. On failure, handle `reason`
when present. It can be `declined`, `cancelled`, `timeout` or `failed`.
A confirmation times out after 90 seconds. Pass an optional `AbortSignal`
as the third argument to withdraw a pending question. Cancelling after
submission stops waiting and may leave a completed change. Never retry
automatically. Read the current state before offering another attempt.

On success, check `asked` for compatibility with older hosts and headless
calls. If true, confirmation is still pending. Otherwise inspect `message`,
`exitCode` and `data`. Most mutations return null for `data`. A successful
"pr.merge" can return `{ merged, branchDeleted }`. An accepted merge may
still be pending. A successful "pr.revert" can return `{ number }` for
the new PR in the same repository. Handle null on earlier hosts. Read
the updated record when needed. Never retry a write
because a result field is missing.

The host runs eight calls per page at once and takes 32 per second across the
plugin. Reads past six wait their turn in the SDK, up to 64 of them, so a page can
ask for many at once. A read that waits starts its 16 seconds when it is sent, and
an aborted signal takes it out of the line. An action (`invoke`, `request`, a
dialog) never waits behind reads, as the host accepts it only just after the click or key
press it came from. Call it directly in the event handler. With eight calls
running it fails at once with "Too many actions are running". Keep arguments within 8 KiB of UTF-8 JSON and responses within
2 MiB. For "pr.review" and "pr.comment" the Markdown body has a separate
allowance of 65,536 Unicode characters after trimming (up to 384 KiB of
escaped JSON). Pass JSON booleans and numbers directly. Use the result of
`view.getSnapshot()` to check capabilities before calling a newer host API.

## Acting on a pull request

See [dictation and PR preferences](navigation.md#dictating-text).

A linked thread is optional. Always
pass `{ repo, number }` for the PR shown to the user. Additional fields
belong in the same object.

| Operation | Additional fields |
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

Use "pr.read" in global or linked views. Check `snapshot.reads` for availability.

| Read | Arguments | Data |
| --- | --- | --- |
| "pr.viewer" | `{}` | Authentication state, optional viewer, fetch time and last error. |
| "pr.dashboard" | `{}` or `{ projects: true }` | Viewer, authored and review queues, merged and reviewed PRs, activity, tracked repositories and optional project queues. |
| "pr.branch" | `{ repo, branch }` | PRs for the head branch. |
| "pr.detail" | `{ repo, number }` | Optional `detail` with PR, body, labels, checks, reviews, commits, comments and refresh state. |
| "pr.reviewers" | `{ repo, number, query? }` | Reviewer candidates. Limit the search text to 256 UTF-8 bytes. |

Use `"owner/name"` for `repo` and a positive integer for `number`.
The dashboard includes viewer data. Detail and branch reads take any
target available to the signed-in account, even without a linked thread.
These reads share the host's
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

Inspect what a view may call with `code-foundry plugin surface <name> <surface> --model --json`.
To inspect a single result, run

```sh
code-foundry plugin surface my-board board --read pr.detail \
  --args '{"repo":"owner/name","number":42}' --json
```

### Why a read failed

A failed `read`, `watch` update or `useResource` value has a `code` beside `error`. Show
`error` to people and decide on `code`. Its text may change. The codes do not, but a later
app may have more: treat one you do not know as `failed`.

| `code` | Meaning | What to do |
| --- | --- | --- |
| `invalid` | The arguments cannot be right. | Fix the call. It fails again as it is. |
| `not-found` | Nothing is there, or the account may not see it. | Show that. |
| `changed` | A pinned value, such as a head commit, is no longer current. | Read it again and start over. |
| `unavailable` | It cannot be read now: offline, signed out, rate limited, too slow, or too many calls in a second. | Keep the last good value. A watch tries again by itself, within about a minute. Make a single read again later. |
| `too-large` | The result is over the host's limit. | Ask for less. |
| `failed` | Anything else. | Show `error`. |

`code` can be missing: an older app sends none, and neither does a read you cancelled.
Only reads and watches have one. For an action use `reason`.

## Reading patches and files

For navigation alone request "pr.diff.show". See `navigation.md`.
To inspect source request "pr.diff" for a PR patch or "pr.file" for any
repository-relative file at a PR head. File access includes unchanged
files. Use the full head SHA from the latest detail. These are one-shot
reads. Cancel them on a target change and discard stale results.

```js
import { readPullRequestDiff, readPullRequestFile, parsePatch } from "@cf/view"

const target = { repo, number, headSha }
const patch = await readPullRequestDiff(target, signal)
if (patch.truncated) showWarning("Only part of this patch is available.")
const files = await parsePatch(patch.text)
const file = await readPullRequestFile({ ...target, path }, signal)
if (!file.binary && !file.truncated && !file.notFound) showSource(file.text)
```

Handle rejected reads, including a changed head or base. Compare the
head file against the hunks before expanding surrounding context.
The helpers work in vanilla JavaScript. For the raw injected client
use `cfView.read("pr.diff", target, signal)`, then pass the first
`revision` and an incrementing `part` starting at 1 while `more` is true.
Decode the base64 `contents` of each part with a streaming UTF-8 decoder.
The host caps patches at 4 MiB and files at 1 MiB. Each part is at most
1 MiB before encoding. The raw "pr.file" result also uses base64.

For UI 2 credentials use `cfView.credentials.status(key)` and open
`cfView.credentials.configure(key)` from a click. See the Keychain example
in `host-api.md`. Keep raw values out of the page.

## Frontend SDK

Both packaged and executable-backed documents can use the host's ES modules.
React and the stylesheet are optional. In React views, start with the app's
`@cf/ui` controls. Use `SegmentedTabs` for compact navigation, `MetadataField`
for label/value pairs, `DropdownMenu` for actions and `Popover` with `Command`
for an anchored picker. Put `container-type: inline-size` on the pane wrapper.
Scope custom selectors to your own elements. A global `svg`, `button` or
`input` rule can override the library. The sheet includes the classes used
by those controls and common utilities, not every Tailwind variant. Keep your own CSS after the library.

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
| `useThreads()` | Shares one list across components, null until the first snapshot. Check `archivedAt` if you want active threads only. |
| `useThread(id)` | Shares the same list and index. Returns null while loading and undefined for a missing ID. A linked view can pass `useView()?.model.threadId`. |
| `VirtualList` | Pass `label`, `items` (unique string IDs), `renderItem(id, index)` and an optional `estimateSize` in CSS pixels. Rows scroll with the document and measure their own height. Set `activeItem` to keep a keyboard target mounted outside the visible range. |
| `Markdown` | Pass `text`. See [images and links](navigation.md#pr-detail-links). `onTask(item, checked)` receives the zero-based index and original text in `item`. Map indices to booleans in `taskOverrides` while saving. Clear on source change. |
| `usePreference(key, initial)` | A saved JSON value and setter. Keys share 8 KiB per page and context. |
| `useDraft(key, initial)` | A value and setter for temporary tab state such as a filter. Keys share 800 KiB in memory. Keep drafts small as each change sends the whole object. |
| `Sortable` | A vertical list. Pass `label`, `items` (unique string ids), `getLabel(id)`, `renderItem(id)` and `onReorder(ids)`. The grip supports drag, arrows, Home and End. See the starter's `ui/overview.js`. |

For a large collection, filter and sort before passing the IDs to `VirtualList`.
Keep drafts keyed by ID outside the row. Rows outside the viewport can unmount.
Use normal document scrolling and put padding inside the rows. Keep a separate
short `Sortable` list for pins, as Pulse does. Only mounted text is available
to the browser's find command. Offer a filter or search for the entire dataset.

The thread hooks publish snapshots immediately and group incremental changes
for the next animation frame. A detail view skips renders for unrelated deltas.
Use `useEvent` or `view.on("threads", callback)` for every event in order.
A live page fills the tab. Right-click its tab for **Plugin details** or
**Switch to Original** in a provider tab. Code Foundry owns those actions
and Close. A hidden document can be retained but loses access to input.

To contribute to the tab menu, register up to twelve actions on the page.
Use unique ASCII keys (letters, digits, dot, dash, underscore, up to 64)
and plain labels (up to 80 characters). A new call replaces the previous
set. In React, return the disposer from an effect. Register again when a
label, `disabled` flag or callback changes.

```js
const dispose = cfView.setTabMenu?.([
  { id: "search", label: "Search", onSelect: () => document.querySelector("input")?.focus() },
])
```

Only visible, interactive plugin documents receive picks. A pick can run
one operation synchronously, subject to the usual scope and
confirmation checks. It confers no background privileges.
`cfView` is the vanilla equivalent of `view` from `@cf/view`.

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

## Window dialogs

Use the dialogs API on `cfView` (or the React SDK view) for a window-wide
confirmation or composer. The user sees the caller, and the host manages
focus, keyboard input and dictation. Keep pickers anchored in the page with
`@cf/ui` Popover and Command. A document-local dialog stays inside its pane.
Preinstalled views use React and the shared components. Third-party views
can use either frontend style.

Register a name for the document. Replace a registration to refresh its
labels. The disposer removes only that registration. Call open directly
from a click, key or tab menu action. Pass an AbortSignal as the third
argument if the subject can change. The first continuation of a successful
answer can immediately start one operation. Check the result and
recheck the target. The usual host confirmations still apply.

```js
const dialogs = cfView.dialogs
if (dialogs) {
  const dispose = dialogs.register("rename", {
    kind: "compose", title: "Rename item", confirm: "Rename",
    placeholder: "New name", draftContext: item.id
  })
  rename.onclick = async () => {
    const result = await dialogs.open("rename", { text: item.name })
    if (result.ok) updateName(result.data.text)
    else if (result.reason !== "cancelled") showError(result.error)
  }
  // Call dispose() when removing this control.
}
```

Use plain text. Supply a title (80 characters), confirm label (40),
optional subject, description and note. Both `confirm` and `compose`
accept up to five choices with distinct IDs, labels and optional hints,
confirm labels, disabled flags and a neutral, success or danger tone.
Use `checkbox` for a single independent option. The result returns
`choice`, `checked` and `text`. Compose supports Markdown preview
(`markdown: true`) and text up to 65,536 characters. Set `optionalText`
on a choice to permit a blank response.

With `draftContext` the host keeps edits in the tab on Cancel or Escape.
Cancelled replies never contain the text. The user can discard the draft.
Changing the context requires acknowledgement. For a retry after a failed
operation supply the previous value and `initialContext`. A confirmed
dialog releases its draft, so retain the submitted text until success.
A hidden or detached view loses its prompt. Captures and artifacts cannot
open one. Feature-detect `dialogs` for older hosts.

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
   to named operations. Preserve scope, surface IDs, preferences
   and backend work. Add `uiVersion` 2 once every surface is ready.
3. Keep `protocol` at 1. Run `check` again. Verify the backend with
   `plugin dev`, `plugin surface <name> <id> --model --json` and
   `plugin act <name> <id> --key <key>` in a test instance. Add `--thread`
   when linked. Verify both themes, narrow panes and keyboard access.
4. Keep the old release usable until behavior and data have been verified.
   For UI 1 examples during migration, see `legacy-pages.md`.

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
  `cfView.rememberDraft(value)` replaces `draft` in memory. Preferences take at most
  8 KiB of UTF-8 JSON and in-memory drafts take 800 KiB. Pass null to clear. React hooks use named fields
  of these same objects. Save the final selection on drop.
- `await cfView.act(key)` asks to activate one of the keys in `actions` and returns
  whether the plugin took it. Call directly from a click or key press. UI 2
  publishes named operations. Legacy views expose enabled, idle event buttons
  outside forms. The host supplies the context. An old version, missing user input or a pending action can
  decline the request. A timeout also returns false. Check the next model before
  retrying a request with side effects.
- The document runs in a sandbox with an opaque origin. Inline scripts and
  styles, data fonts, and data or blob images work, and so does the network
  (`network.md`). `eval`, `new Function`, frames, forms, storage, pop-ups and
  navigation stay blocked. There is no Wails or thread-page API.
  The document can disappear whenever the tab leaves the screen. Put work that
  must go on without it in the plugin process.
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
initial source snapshots and reads. It cannot invoke commands,
send actions or save edits. Unsaved drafts, scroll positions and the
choice to show Standard or Details stay with the interactive tab. Try those
and the keyboard and pointer interactions in the app.
