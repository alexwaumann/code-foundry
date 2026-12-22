# Custom plugin pages

{{cf.provenance}}

A surface is an HTML page. Package each document under `ui/`.
The app owns the tab and its context menu. The page fills the pane and handles scrolling.

## Frontend-only tabs

Choose a starting point by the data and interactions the plugin needs.

| Starting point | Command | What to edit |
| --- | --- | --- |
| Standalone | `code-foundry plugin new review-list "$HOME" --template checklist` | Edit the labelled checkboxes and stable values in `ui/index.html`. Plain JavaScript stores completed IDs. |
| React with host data | `code-foundry plugin new my-board "$HOME" --frontend` | Pulse includes a live board and a separate thread detail view. `--template pulse` selects the same starter. |
| Go executable | `code-foundry plugin new my-tool "$HOME"` | The default `minimal` template. See **Pair a packaged frontend with a Go backend**. |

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
cfView.subscribe(({ model }) => {
  button.disabled = !model.threadId
})
button.onclick = async () => {
  const result = await cfView.invoke("terminal.new")
  if (!result.ok) button.title = result.error
}
const stop = cfView.watch("thread.list", { sidebar: true }, (result) => {
  replaceRows(result.data?.items ?? []) // after a failure the last ones, while they may be right
}, { select: ["items.id", "items.name", "items.status"] })
```

`reads.md` has what a page can watch, and what a watch promises. Call the returned function to stop
it. Leaving the page ends its watches.

A page written for an earlier Code Foundry, and what to write now: the code-foundry-pages skill's
`reference/earlier-pages.md`.

The model holds the surface context. "terminal.new" starts the user's shell in a new tab: on a
thread's page in the thread's checkout, elsewhere for the `thread` or the `cwd` (an absolute path) that
you name. "thread.open" takes the user to a thread (`{ id: model.threadId }` for the page's own).
Both need a click or a key press. A page types nothing into the shell.
**Details** shows package information, reads and available actions even if the page fails.

Every call gives one result and never rejects: `{ ok: true, data, message? }`, or
`{ ok: false, code, error }`, `act`, `dictate`, `remember` and `credentials` too. The result
itself is always true in an `if`, so look at its `ok`.
For background work or custom commands use an executable.

To inspect the page with the GUI closed, run
`code-foundry plugin surface <name> <surface> --model --json`. Add
`--thread <id>` for a linked view. See `testing.md` for reads, snapshots,
actions and version checks.

## Navigation

Read `navigation.md` for independent PR or item tabs, opening another
surface of this plugin, a native PR or diff, a file or a link, staging text in a
composer, host dialogs for PR threads and agent tasks, and opening,
focusing or detaching a companion terminal.

## Reading and changing application data

`manifest.md` lists every operation a page has. Each snapshot's
`reads` and `commands`, and **Details**, name the ones that apply to this view. Thread-specific operations only appear in a thread
view. A global view can read lists without a selected thread.

For example, import `view` from `@cf/view` or use `window.cfView`. A call made
before the page is connected, such as a read in its first script, is sent once it is.

```js
view.watch("thread.get", {}, result => { // the linked thread
  statusLine.textContent = result.ok ? "" : result.error
  heading.textContent = result.data?.name ?? ""
}, { select: ["name"] })

view.subscribe(({ commands }) => {
  pinButton.hidden = !commands.includes("thread.pin")
})
pinButton.onclick = async () => {
  const result = await view.invoke("thread.pin", { pinned: true })
  statusLine.textContent = result.ok ? result.message : result.error
}
```

Watch what stays on the page: `view.watch(name, args, callback)` gives it at once and after each
change, and has [what an action of the page changed](reads.md#after-an-action) when the action's
promise resolves. `view.read(name, args)` gives it once, as for the results of a search or an older
part of a list.
A result has the fields that `@cf/view`'s TypeScript declarations list and describe, the
same for every plugin page and trusted HTML file. An empty optional field is left out.

| Read | Arguments |
| --- | --- |
| `thread.list`, `thread.get` | Threads, also to watch. See `threads.md`. `thread.get` without `id` is the linked thread. |
| The other `thread.*` reads | What was said in a thread, what it waits for, its subagents, usage and so on. See `threads.md`. |
| `project.list`, `workspace.list` | None. All of the app's. `reads.md` has these and those for one of them. |
| `git.worktrees` | `{ project }`. A project's checkouts and their Git status, also to watch. See `git.md`. |
| The other `git.*` reads | One checkout, its diff, files, commits, branches. See `git.md`. |
| `pr.checks` | `{ repo: "owner/repo", number: 123 }`. Omit both fields to use the linked thread's pull request. Also to watch. |

Every plugin's page has these reads and the commands below, with a backend or without.

`reads.md` has the reads of pull requests and repositories, how to watch a value, how to get only the fields you
show (`select`), and what a failed read means.

A thread can have several `checkouts` (see `git.md`). `worktreePath` is the folder it runs in.

Call `view.invoke(name, args)` from a click or key press. It lets the page start actions for 2 seconds,
for as long as one of them runs and for 2 seconds after that, up to a minute in all; the user's yes in a
dialog that one of them opens counts as a click, and a no ends it. So several can start together
(`Promise.all`) or one after another (`await`), and anything later fails with `gesture`. `request`, `act`,
dialogs, dictation and `credentials` follow the same rule.
The host supplies the linked thread. A page cannot set the linked thread ID or pass extra CLI flags.

| Command | Arguments |
| --- | --- |
| `thread.rename` | `{ name: "New title" }` |
| `thread.pin` | `{ pinned: true }` or `{ pinned: false }`. Changes the app's sidebar. |
| `thread.archive` | `{}`. The thread's tabs close with it, this page too, so offer no Undo here. |

`read`, `watch`, `invoke` and `fetch` give `{ ok: true, data, message? }` or
`{ ok: false, code, error }`, never a rejection, and are the same in an HTML page's `window.cf`
(the code-foundry-pages skill). `code` is one list for all of them
([the codes](reads.md#why-a-read-failed)): `declined` is the user's no, `cancelled` the page's own,
`timeout` no answer, `failed` anything else.
On a mounted page, `view.invoke(name, args)` waits for the user to answer a confirmation
in that window and for the action to finish.
A confirmation times out after 90 seconds. `{ signal }` as the third
argument withdraws it; `{ yes: true }` there
[answers it up front](navigation.md#saying-yes-up-front). Cancelling after
submission may leave a completed change. Never retry automatically: what
you watch soon shows whether it was done. When the user goes to another tab
meanwhile, the page gets `cancelled` and the action goes on: the app tells the
user in a toast that it failed, or what it said. It does the same when the user
closes the tab. Show nothing for `cancelled`.

On success, `message` says what was done, and `data` is the action's result.
Most actions give null.
"pr.merge" can return `{ merged, branchDeleted }`. An accepted merge may
still be pending. "pr.revert" can return `{ number }`, the new PR in the same
repository, which the lists, "pr.branch" and "pr.get" usually have by then, and "pr.review" `{ commitSha }`, the commit reviewed. Handle null:
the host gives it when it cannot tell how the action went. A missing result field is no reason to retry a write.

The host runs eight calls per page at once and takes 32 per second across the
plugin. Reads past six wait in the SDK, up to 64 of them. A read's 16 seconds
start when it is sent, and an aborted signal takes it out of the line. An action
(`invoke`, `request`, a dialog) never waits behind reads. Call it directly in the
click or key handler. With eight calls running it fails at once with
"Too many actions are running". Arguments take up to
8 KiB of UTF-8 JSON and responses 2 MiB, counted after `select`. A Markdown `body` has 65,536
characters of its own, and staged text 16,384. Pass JSON booleans and numbers directly. Before
calling what a newer app added, check that the snapshot's `reads` or `commands` name it.

## Acting on a pull request

See [dictation and PR preferences](navigation.md#dictating-text).

A linked thread is optional. Always pass `{ repo, number }` of the PR shown,
with the additional fields in the same object.

| Operation | Additional fields |
| --- | --- |
| "pr.refresh" | None. Fetches the detail from GitHub, and a watch of "pr.detail" has it. |
| "pr.ready", "pr.draft" | None. |
| "pr.close", "pr.reopen", "pr.revert" | None. Close and revert ask to confirm. Revert opens a new PR. |
| "pr.checkbox" | `index` from zero, the exact source `text` after the box, even if empty, and the desired boolean `checked`. |
| "pr.review.request" | `login`, optional `kind` ("user" or "team") and optional `requested` (false takes the request back). |
| "pr.comment" | Nonempty Markdown `body`. |
| "pr.review" | `verdict` ("approve", "comment" or "request-changes"), full `headSha` and `body` (optional for approval). |
| "pr.merge" | `method` ("merge", "squash" or "rebase"), full `headSha` and optional boolean `deleteBranch` (open PRs based on the branch move to the merged PR's base first; if one cannot, the branch stays). |
| "pr.auto-merge" | `method` and full `headSha` to turn it on, only `on: false` to turn it off. |

These three need the commit the user saw when they started: `commit.sha` of
"pr.detail", whose checks and commits are of it. Not `pullRequest.head.sha`: after a push
that is the new commit already ([the two parts](reads.md#the-two-parts-of-prdetail)). A review
of a diff sends the `headSha` of the diff. If the head changed, the call fails: keep what the
user typed, show fresh detail and let them decide again. Disable the button during its call.

```js
button.onclick = async () => {
  button.disabled = true
  try {
    const result = await cfView.invoke("pr.checkbox", {
      repo, number, index: 0, text: firstItem.text, checked: true
    })
    statusLine.textContent = result.ok ? result.message : result.error
  } finally {
    button.disabled = false
  }
}
```

## Reading patches and files

Disk files: `files.md`.

Open the app's diff with "pr.diff.show" (`navigation.md`), or draw it with
[`Diff`](git.md#draw-a-diff).
For source read "pr.diff" for a PR patch or "pr.file" for any file at its
head, changed or not. Use the full SHAs of `commit` of "pr.detail" (`sha` and `baseSha`): both for the
patch, the head for a file. On a new target cancel them and discard stale
results.

In React, `usePullRequestDiff({ repo, number, headSha, baseSha })` reads the whole patch as
`files` for `Diff`, each with an `expand`.

```js
const target = { repo, number, headSha }
const file = await cfView.read("pr.file", { ...target, path }, { signal })
if (!file.ok) showError(file.error)
else if (file.data.exists && !file.data.binary && !file.data.truncated) showSource(file.data.text)

let etag, offset = 0, patch = ""
do {
  const { ok, error, data } = await cfView.read("pr.diff", { ...target, baseSha, offset, etag }, { signal })
  if (!ok) return showError(error) // also when the head or the base moved meanwhile
  patch += data.text ?? atob(data.contents)
  ;({ etag, next: offset } = data)
} while (offset !== undefined)
```

Of "pr.diff" give `next` back as `offset`, with the first part's `etag`, until there is none.
Each part has its `text`, or its bytes in base64 `contents` where they are not
text; each begins at a character, so the parts put together are the patch.
The host caps patches at 4 MiB and files at 1 MiB. "pr.file"
has `exists`, `binary` and `truncated`, and the file as "git.file" has it: `text`,
or `contents` with its `mime`.

For credentials use `cfView.credentials.status(key)` and open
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
components and type roles, Lucide's icons and the following `@cf/view` exports. `@cf/icons` has the icons of `icons.md` in PascalCase (`GitMerge`) and the type `IconComponent`.

| Export | How to use it |
| --- | --- |
| `view` | The same client as `window.cfView`. Read `view.getSnapshot()` for the current snapshot or null before mounting. |
| `useView<Model>()` | React snapshot or null. The default model is the scope context. Pass the model type for an executable-backed document. |
| `useResource(name, args, { select })` | A value of the app that stays current: threads, PRs, files, Git. `args` null waits. Select the fields you draw, in the component that draws them (`reads.md`). |
| `VirtualList` | Pass `label`, `items` (unique string IDs), `renderItem(id, index)` and an optional `estimateSize` in CSS pixels. Rows scroll with the document and measure their own height. Set `activeItem` to keep a keyboard target mounted outside the visible range. |
| `useFile`, `useFileUrl`, `Code` | Read and draw a [file](files.md#a-file-in-react). |
| `Diff`, `useComparison`, `usePullRequestDiff` | Read and draw a [diff](git.md#draw-a-diff). |
| `Markdown` | Pass `text`. See [files](files.md) and [images and links](navigation.md#pr-detail-links). `onTask(item, checked)` receives the zero-based index and original text in `item`. While saving, `taskOverrides` is a `Map<number, boolean>` from index to checked, never a plain object. Clear it on source change. |
| `useFind(ref, items)` | [Find](views.md#find-in-a-page) in items that are not drawn. |
| `copyText(text)` | Copies text on a click or key press. See [files](files.md#copying). |
| `usePreference(key, initial)` | A saved JSON value and setter. Keys share 8 KiB per page and context. |
| `useSharedPreference(key, initial)` | The same for [all targets](views.md#keep-a-choice-for-all-files). |
| `useDraft(key, initial)` | A value and setter for temporary tab state (a filter). Keys share 800 KiB in memory. Keep drafts small: each change sends the whole object. |
| `Sortable` | A vertical list. Pass `label`, `items` (unique string ids), `getLabel(id)`, `renderItem(id)` and `onReorder(ids)`. The grip supports drag, arrows, Home and End. See the starter's `ui/overview.js`. |

For a large collection, filter and sort before passing the IDs to `VirtualList`.
Keep drafts keyed by ID outside the row. Rows outside the viewport can unmount.
Use normal document scrolling and put padding inside the rows. Keep a separate
short `Sortable` list for pins, as Pulse does.

⌘F, ⌘G and ⇧⌘G are the app's, also in a page: its find bar searches the text you
have drawn, and a page never gets those keys. `Code` and `Diff` answer with all their
lines. For a long list give `VirtualList` `getText(id, index)`, the text a row shows. For
a list of your own that draws some of its items, use `view.onFind` ([find](views.md#find-in-a-page)).
A search field of your own is ordinary UI beside it.

A live page fills the tab. Right-click its tab for **Plugin details** or
**Switch to Original** in a provider tab. Code Foundry owns those actions
and Close.

To add to the tab menu, see [tab menu actions](navigation.md#tab-menu-actions).

If the page fails or stops answering, the tab says why and offers Retry
(`testing.md`, "When a page fails"). Save important edits as they happen.
Retrying opens a fresh document and does not replay commands.

For TypeScript, the generated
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

Call `dialogs.open(spec, initial)` directly
from a click, key or tab menu action. Pass `{ signal }` as the third
argument if the subject can change. The first continuation of a successful
answer can immediately start one operation. Check the result and
recheck the target. The usual host confirmations still apply.

```js
const dialogs = cfView.dialogs
if (dialogs) {
  rename.onclick = async () => {
    const result = await dialogs.open({
      id: "rename", kind: "compose", title: "Rename item", confirm: "Rename",
      placeholder: "New name", draftContext: item.id
    }, { text: item.name })
    if (result.ok) updateName(result.data.text)
    // Cancel or Escape, or the page went away: not an error.
    else if (result.code !== "declined" && result.code !== "cancelled") showError(result.error)
  }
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

Cancel and Escape answer `declined`. `cancelled` is for a dialog that went
with its page or `signal`. Neither is an error to show, and neither has the text.

With `draftContext`, which needs an `id` (the draft's name in the page), the host keeps edits in the tab when the dialog closes, also
over a restart of the plugin or of Code Foundry's daemon.
The answer then has `draftSaved: true`, so the page can offer to resume.
The user can discard the draft: `declined` with `discarded: true`. Drop any
copy that the page kept.
Changing the context requires acknowledgement. For a retry after a failed
operation supply the previous value and `initialContext`. A confirmed
dialog releases its draft, so retain the submitted text until success.
A hidden or detached view loses its prompt. Captures and artifacts cannot
open one. `dialogs` is there only in an installed plugin's page.

## Pair a packaged frontend with a Go backend

Keep `exec` and declare an entry for **every** surface. A standalone board
and a linked detail can share a document or use different ones.

```json
{
  "name": "builds", "version": "1.0.0", "protocol": 2,
  "exec": ["bin/builds"],
  "surfaces": [
    {"id":"board","title":"Builds","scope":"global","entry":"ui/board.html"},
    {"id":"run","title":"This run","scope":"thread","entry":"ui/run.html"}
  ]
}
```

The page has all that one without a backend has: what it shows of the app it watches itself
(`useResource`, `cfView.watch`), and it acts with `invoke`. Do not send that through Go. The backend
adds its own data as the model, and its own operations with `act` and `request`. A plugin that
only shows and changes what the app has needs no `exec`. A new model leaves the page's watches as they
are. While the backend is down, the app shows that in the page's place, and the page opens anew
when it is back.

Register a Go surface factory for each ID. The board opens without a thread.
The run gets its link in `open.Context.ThreadID`. Send a new model and the operations
available at this revision. Keep the page key stable to preserve focus.

```go
return h.UpdatePage(ctx, open.Instance, pluginsdk.Page{
    Key: "results", Title: "Results", Summary: "One failed build",
    Model: map[string]string{"build": build},
    Actions: []pluginsdk.PageAction{{Name: "retry", Label: "Retry build"}},
})
```

Use `cfView.subscribe` to paint the model and enable Retry only while
`snapshot.actions.includes("retry")`. Call `await cfView.act("retry")`
from a click or key press, and show its `error` when `ok` is false: the app says nothing of it. The backend receives `SurfaceAct.Name`
set to `retry`, and in `SurfaceAct.Context` the thread the page is about. Recheck business rules in the backend.
A revision can omit an operation at any time. The host rejects stale action
versions. The same operations work from Details and `code-foundry plugin act <name> <surface> retry`.

Name actions and requests with up to 64 lowercase letters, numbers and single
hyphens, a letter first. The prefix `cf-` is reserved. A page has up to
128 actions and requests combined, each with a name of its own. The optional plain summary can use 1024 characters.

## Send form data to your Go backend

Use fixed actions for simple buttons. For a form, add
`Requests: []pluginsdk.PageRequest{{Name: "set-count"}}` to the page. Leave out a
request whenever it is unavailable.

Implement `Request(ctx context.Context, req pluginsdk.SurfaceRequest) (any, error)`
on your surface. Check `req.Name` and decode the input into a struct. `req.Context` is
the context of the page that asked, as an action's is.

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
The new model can reach the page a moment after its `request` or `act` has resolved: draw from
`subscribe` or `useView`, and take what you need at once from the reply, not from `getSnapshot()`.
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

Call from a click or key press. With TypeScript, use
`view.request<{ previous: number }>("set-count", { count: 42 })` from
`@cf/view`. Its options are the third argument, `{ signal }`. Input
is a JSON object up to 8 KiB and replies can use 256 KiB. Honor the Go
context's 10-second deadline. Disable duplicate submissions while waiting.
A cancelled request may already have changed state. Check the model before
retrying. One whose page was hidden or closed goes on, and the app shows the user
the error you return, if any, in a toast: word it so that it makes sense there. See `testing.md` for headless calls.

## A plugin whose surfaces are not pages

An older Code Foundry drew a plugin's surfaces from components that the plugin sent. Such a
package was made for an older protocol and needs an update (`manifest.md`, "A plugin made for an
older Code Foundry"). Besides what that says:

1. Give each surface an HTML `entry` under `ui/`. Keep the surface ids and scopes, so that open
   tabs and saved preferences stay.
2. Move the layout, tabs, forms and menus into the document. Publish the data with
   `h.UpdatePage`: a button without input becomes an action, a form a request, a secret field
   `cfView.credentials`.
3. Open its own threads and terminals in tabs (`owned.md`).
4. Check it with `plugin dev`, `plugin surface <name> <id> --model --json` and
   `plugin act <name> <id> <action>`, then in both themes, a narrow pane and by keyboard.

## Choosing where to keep state

Use `usePreference` for choices the user expects to find after reopening the
app. Pulse saves the ordered IDs of pinned threads. Use `useDraft` for a filter
or an unfinished edit that should survive a tab switch. The host restores the
document scroll position. For a nested scroll area, keep its position in a
draft.

Each surface has its own preferences for each scope instance, active view tab
and page key (the entry path for a frontend-only page). A global board always gets
the same preferences. Two thread views get separate preferences for each
thread. Two tabs of the same board share saved preferences across opens but
have independent drafts. The last save wins. A save changes the values it names in what the
page has, and writes them all. Use the plugin process for shared or authoritative data.

The daemon keeps up to 256 KiB per plugin, including keys and JSON encoding,
in the plugin's data directory. When they are full, the values of the pages saved longest ago go. Keep secrets out. An ordinary uninstall keeps
the file. Purging or replacing the install source clears it. To reset this
page, call `view.remember(null)`. To discard incompatible layouts, increment
`preferenceVersion` on that surface in `plugin.json` (unsigned integer, default
0). The host drops old data when that page is next opened. Drafts are best
effort and can be evicted. Closing a tab or restarting the app clears them.
They outlive a run of the plugin, so a new version of it can meet a draft of
the old one. Give the key of a `useDraft` whose shape changes another name.

## The page contract

- `window.cfView.subscribe(listener)` returns an unsubscribe function. The listener
  gets the latest `{ instance, version, model, actions, state, draft, reads, commands }` when available and on each new
  version. Executables supply their own JSON model. Read `state` defensively.
  Either may be null. A change to the page key or document reloads the page.
  While the daemon cannot be reached, after a sleep or while it restarts, the page
  stays as it is: its calls say `unavailable`, and so do its watches once that takes
  longer than 5 s. Afterwards the same
  document goes on with the next version, if the plugin runs with the same files.
- `cfView.remember({ sort: "name" })` changes `state` and saves it, and `cfView.rememberDraft`
  changes `draft`, which lasts as long as the tab. Both take an object and
  change only the members it names: null removes one, and `remember(null)` removes all. The React hooks
  and the place that `Code` and `Diff` keep are members of these same objects. A member that must
  be able to hold null goes in a hook, where null is a value, or inside another object.
  The page has a change at once, and the result says whether it is kept. `too-large` (8 KiB of
  UTF-8 JSON for `state`, 800 KiB for `draft`, all members together) and `invalid` change nothing. After
  another failure the page still has it, and it is saved with the next change. Save the final
  selection on drop.
- `state` and `draft` can be anything that an earlier version of your plugin kept, also no object.
  Then the first change puts an object in its place.
- `await cfView.act(name)` runs one of the names in `actions` in the plugin. Call from a click or key
  press. The backend is told the tab that asked. Not `ok`: `failed` has the plugin's own reason,
  `invalid` a name that is not in `actions` now, `gesture` no click, `unavailable` a model that has just
  changed or an action that still runs, `timeout` no answer. Check the next model before
  retrying a request with side effects.
- The document runs in a sandbox with an opaque origin. Inline scripts and
  styles, data fonts, and data or blob images work, and so does the network
  (`network.md`). `eval`, `new Function`, frames, forms, storage, pop-ups and
  navigation stay blocked. There is no Wails or thread-page API.
  The document can disappear whenever the tab leaves the screen. Put work that
  must go on without it in the plugin process.
- The executable's model, actions and requests share 256 KiB, encoded. For long lists and
  logs, publish what is on screen and fetch the rest with a request. Packaged files have a separate
  4 MiB budget across all entries. Give the page a unique key and a short
  title for the switch.

## Design checks

The host updates CSS variables and `color-scheme` live. Start with
`--cf-surface`, `--cf-text`, `--cf-text-muted`, `--cf-divider` and `--cf-accent`. The
code-foundry-help skill's `reference/themes.md` lists every variable a page can rely on; the others
in the stylesheet are internal and can change.
You control the CSS. Check contrast in light and dark themes and resize from a
narrow pane to full screen. Provide keyboard alternatives to dragging and keep
focus visible. With the macOS app open,
run `code-foundry plugin surface my-board overview --design ./review-images`.
See **Review layout and accessibility** in `testing.md` for the report and
interactive checks. For a specific size and your active theme, use `--shot`.

```sh
code-foundry plugin surface pulse overview --shot /tmp/board.png --width 720 --height 540
code-foundry plugin surface pulse activity --thread "$thread" --shot /tmp/detail.png --width 300
```

A shot opens a fresh document with saved preferences, the current model,
reads and the first value of each watch. It cannot invoke commands,
send actions or save edits. Unsaved drafts, scroll positions and the
choice to show Details stay with the interactive tab. Try those
and the keyboard and pointer interactions in the app.
