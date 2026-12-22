# Plugin tabs and companion terminals

{{cf.provenance}}

## Tab menu actions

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

A tab about one thread or one pull request also gets **Plugins ▸** from the app: the actions
that plugins offer for it, as in its own menus. Do not add them again; for the page's own menus
see [Plugin actions in your menu](views.md#plugin-actions-in-your-menu).

## Open another tab from a page

Give each destination its own surface. A plugin can offer all of these at once.

| Scope | Instance data | Typical use |
| --- | --- | --- |
| `global` | No target needed | Queue, including when no thread exists |
| `thread` | `threadId` and the thread's context | Activity for one thread |
| `pr` | `repo` and `number` | A specific pull request |
| `item` | `item` | A plugin-defined resource such as a build |

For example, add the following entries to a frontend-only manifest.

```json
{
  "surfaces": [
    {"id":"queue","scope":"global","title":"Queue","entry":"ui/index.html"},
    {"id":"detail","scope":"pr","title":"Review","entry":"ui/detail.html"},
    {"id":"build","scope":"item","title":"Build","entry":"ui/build.html"}
  ]
}
```

Call directly from a user click or key press. This example uses the injected
client. The typed equivalent is `view.invoke("surface.open", target)`.

```js
const pr = { repo: "owner/name", number: 42 }
review.onclick = () => cfView.invoke("surface.open", { surface: "detail", ...pr })
build.onclick = () => cfView.invoke("surface.open", { surface: "build", item: "build-7" })
back.onclick = () => cfView.invoke("surface.open", { surface: "queue" })
inApp.onclick = () => cfView.invoke("pr.show", pr)
diff.onclick = () => cfView.invoke("pr.diff.show", { ...pr, path: "src/app.ts" })
```

For the diff of a checkout use ["diff.show"](git.md#open-the-apps-diff), and for a file
["file.open"](files.md#opening-a-file-in-the-app-or-beside-it). Each opens in the viewer that the
user has chosen.

When the user selects you as a default view, `snapshot.inHostTab` is true.
Use `cfView.invoke("pr.show", pr)` for a row in a host dashboard to respect
the user's detail preference. In a standalone tab, use the first call
above to open your own detail.

"pr.link.copy" and "pr.github.open" copy or open a pull request's link on GitHub. The host
constructs the link. Both return null data on success.

```js
copy.onclick = () => cfView.invoke("pr.link.copy", pr)
github.onclick = () => cfView.invoke("pr.github.open", pr)
```

For a capped project list, "pr.search.open" opens the whole search on GitHub. Call
`cfView.invoke("pr.search.open", { kind: "open" })` for projectOpen or
use `"merged"` for projectMerged. The host opens the current project
search in the browser. The page only chooses the list. Filtered counts
can describe loaded rows only.

### Prefetch what is one click away

`cfView.prefetch(name, args)` is a hint that the page may soon need a value: the pointer rests
on a row, or a tab of the page is closed. Call the function it returns when that is over.

```js
let end = () => {}
row.onpointerenter = () => { end = cfView.prefetch("pr.detail", pr) }
row.onpointerleave = () => end()
```

In React it is an effect: `useEffect(() => view.prefetch("pr.diff", { ...pr, headSha, baseSha }), [headSha, baseSha])`.
For a list, end it on leave, blur and scroll.

The app reads the value after 150 ms and keeps it for 30 seconds. The next `read`, `watch` or
`useResource` with the same arguments takes it, whatever it selects, in any page, also while it is still on its way.
A value from before a change is never used, nor is a failure: that call reads for itself.

| You can prefetch | |
| --- | --- |
| Every read that can be watched | "pr.detail", "pr.dashboard", "pr.branch", "pr.get", "pr.checks", "pr.reviewers", "pr.viewer", "repo.activity", "project.list", "project.get", "workspace.list", "workspace.get", "git.worktrees", "git.worktree", "git.changes", "git.refs", "file.stat" |
| Reads of one commit | "pr.diff", "pr.file", "git.commit" |

For "pr.diff" give the `sha` of `commit` of "pr.detail" as `headSha`, and its `baseSha`, here and in the read. The
same head has another patch when its base moves, so with `headSha` alone the app keeps no patch
and the read asks again.

Any other name, or wrong arguments, is an error in the page's error list. Nothing else is
reported. The app drops a hint when the tab is not in view, when two prefetches already run,
after eight of one operation in a minute, and for a minute after one failed. So never wait for
it, and open the tab or make the call as usual.

### Threads and terminals

```js
helper.onclick = () => cfView.invoke("thread.open", { id })
shell.onclick = () => cfView.invoke("terminal.new", { thread: id })
```

"terminal.new" starts the user's shell in a new terminal and shows its tab. In a tab of a thread it needs
no arguments. Else name a `thread`, or a `cwd`: an absolute path, without a thread in a checkout of one of the user's projects.
`result.data` is the terminal as `terminal.get` has it. A page types nothing there: put
a command in the composer. "terminal.open" with an `id` shows one that there is.

### Files and web addresses

To open a file in a tab, in the user's editor or in Finder, see
[files](files.md#opening-a-file-in-the-app-or-beside-it). For a web address call "url.open".

```js
docs.onclick = () => cfView.invoke("url.open", { url: "https://example.org/guide" })
```

It opens in the user's browser without a question and returns null data. It takes absolute
http and https addresses without a user name or password, and refuses all others. A pull
request opens there too: use "pr.show" for a tab of the app. For a link inside a pull
request use "pr.link.open", which checks that the link is in it.

### Put text in a composer

"composer.stage" adds text to what the user is writing to a thread. It goes on a new line
after their own words and is never sent. Use it for a place in a file, a quote or a question
that the user may want to change first.

```js
quote.onclick = async () => {
  const result = await cfView.invoke("composer.stage", { text: "src/queue.ts:28-35\n> " + line })
  note.textContent = !result.ok ? result.error
    : result.data?.staged ? "Added to the message" : "Open the thread first"
}
```

- `text` is plain text of up to 16,384 characters, not blank.
- Without `thread` it is the thread of the page's tab. A page in a tab without one, and a
  trusted HTML file, name it: `{ text, thread: id }`. Any thread will do.
- `result.data` is `{ staged, threadId }`. Only a thread that is on screen takes text, in any
  pane and any window, also an archived one. For another, `staged` is false and nothing has
  changed. Offer the click again then. A thread that is gone is an error.

### Dictating text

In an installed page, show a voice control when
`view.getSnapshot()?.controls?.dictation` and "view.dictate" are present.
Call `await view.dictate({ signal })` from a gesture. Code Foundry owns the
microphone and editable transcript. Insert `result.data.text` when `ok`, with a
space before or after it where the text around the caret has none.
Cancel on unmount. The page receives no audio or partial transcript.

### Repository preferences

Keep what a page remembers of a repository, such as the merge method it chose last or the
reviewers it asked recently, with `useSharedPreference` keyed by the repository
(`"method:" + repo.toLowerCase()`): it is the plugin's own, for every tab, and the app shares
nothing of its own with it.
When a selected PR provider successfully reverts its current PR, the host
can follow the new PR with a separate "pr.show" check. Keep a manual link.

### PR detail links

An interactive page can use destinations in the current PR.

```js
const headSha = detail.commit.sha
copyBranch.onclick = () => cfView.invoke("pr.branch.copy", { ...pr, headSha })
checkButton.onclick = () => cfView.invoke("pr.link.open", { ...pr, url: check.url })
```

The host copies the branch for the expected full SHA. It accepts HTTP(S)
links in PR Markdown, checks, comment permalinks and commit pages for
commits in the current detail. Other origins than HTTPS github.com need
confirmation, whatever the page says. The host rechecks the destination when the user agrees.
The page receives null on success. Handle failure and cancellation.

In `Markdown`, `onLink(url)` handles HTTP(S) clicks. Use `linkBase` to
resolve relative URLs and `onExternalLink` for modified clicks. For PR
links, set the base to `https://github.com/` to match the host.

For a GitHub PR link in Markdown, use `parsePullRequestUrl(url)` from
`@cf/view` to get the repo (`owner/name`), number and whether it has an anchor or tab.
Use the usual PR tab command for an in-app link. To preserve an anchor in
the current PR, open the original link in the browser.

`Markdown` leaves raw HTML and remote images inert by default. Pass an `image(src, alt)`
renderer to enable sanitized GitHub HTML and handle HTTPS image sources. Use `resolveLink`
and `resolveImage` for [relative links and images in a file](files.md).

Use the one-shot `view.read("pr.image", { repo, number, url }, { signal })` for an exact
GitHub-hosted image in the PR description, comment,
review thread or reviewer avatar. The host checks redirects and sends no
GitHub credentials. The result contains `mime` and base64 `contents` for
PNG, JPEG, GIF or WebP up to 1,571,840 bytes. Load on visibility, bound
concurrency and show alt text if unavailable. Prefer it to a direct image URL,
which fails for a private repository.

### Pull request threads

Offer these actions on any page with a PR target, including a standalone
view. A click opens a Code Foundry dialog.

```js
ask.onclick = () => cfView.invoke("pr.thread.ask", pr)
explain.onclick = () => cfView.invoke("pr.thread.explain", pr)
fix.onclick = () => cfView.invoke("pr.thread.fix", pr)
link.onclick = () => cfView.invoke("pr.thread.link", pr)
review.onclick = () => cfView.invoke("pr.thread.task", { ...pr, kind: "review-request" })
```

Only offer a task for a matching issue on an open PR. Use "checks",
"review" (requested changes), "conversations", "conflicts", "behind" or
"review-request" (a read-only review). Code Foundry checks availability,
asks the user for the destination and shows what the agent will do.
The user writes questions directly in the dialog. Pass no question,
thread, model or prompt. Success returns null data. Respect a declined
or cancelled action and never retry it automatically.

### Opening tabs

On the destination read `snapshot.model`. For Go surfaces the same fields are on `SurfaceOpen.Context`. Item
IDs use 1–128 ASCII letters, digits, dots, underscores or hyphens starting
with a letter or digit. Pick stable public IDs. They appear in the saved
layout. Repository case is normalized. A file path in a diff is optional.

A second open finds the tab in that space and preserves its original thread
link. The operation returns `data.existing` and `data.focused` on success.
Check `ok` and show `error` on failure. The host can unmount the source
during navigation, so save important state before leaving. A thread view
can open another view for that thread. A global page cannot supply a thread
ID. The target surface must belong to the calling plugin.

To open a tab directly use
`code-foundry plugin open reviews detail --repo owner/name --number 42` or
`code-foundry plugin open reviews build --item build-7`. Add `--thread` to
link the new tab. Use `--focus` only if the user asks to see it. The target
flags also work for inspection, design checks and actions.

## Saying yes up front

The app asks in its own dialog before a merge, a close, a revert or an archive that
would lose something. A page can answer that itself, beside the arguments:

```js
const headSha = detail.commit.sha // the one whose checks are shown
mergeNow.onclick = () => cfView.invoke("pr.merge", { ...pr, headSha, method }, { yes: true })
```

Do it when the page has a clear step of its own for exactly this, such as a button that
says "Merge now", or when the user asked for no question. Otherwise leave it out: the
app's dialog says what is about to happen. Pass a signal too as `{ yes: true, signal }`.

- It answers what the CLI's `--yes` answers. `headSha` and the like are checked as before.
- The click is needed all the same. Yes is no way to act in the background.
- The other questions stay: which thread gets the work (`pr.thread.*`), a link that
  leads off GitHub, and a second question about uncommitted work.

## Reusing a terminal for a task

Use a companion for **Open review terminal** or **Return to build shell**.
One task key identifies one terminal in this surface instance. A standalone
board and each thread's detail view have independent keys. Pick a stable key
such as `review.42` with 1–64 ASCII letters, digits, dots, underscores or hyphens.
Start with a letter or digit. Avoid timestamps and random IDs on each click.

Invoke from a click or key press in the page.

```js
import { view } from '@cf/view'

button.onclick = async () => {
  const result = await view.invoke("companion.open", { task: "review.42" })
  errorLine.textContent = result.ok ? "" : result.error
}
```

All of them take the same task argument.

| Operation | Call | Effect |
| --- | --- | --- |
| "companion.open" | `view.invoke(name, args)` | Focus the existing tab where the user placed it, or open a new shell. |
| "companion.focus" | `view.invoke(name, args)` | Focus an existing tab. Fail if it is missing. |
| "companion.detach" | `view.invoke(name, args)` | Remove this task's link and keep the user's shell running. |
| "companion.status" | `view.read(name, args, options?)` | Read `data.state` and `data.retained` without changing focus. |

The state describes the **tab**. It can be `open`, `hidden` (put away with
the thread) or `missing`. Open and focus can bring a hidden tab back. Wake
a snoozed thread first. A retained tab stays open when the thread closes.
A standalone terminal is always retained.

On a thread surface the shell starts in the linked checkout. Other surfaces
use the user's home directory. The user can move the tab, change **Closes
with thread** or choose **Detach**. Closing the plugin leaves the terminal
alone. Opening the same task after detach starts a separate shell. These
operations expose no terminal ID, shell input or output.

A backend can do the same for a surface, with the instance from `SurfaceOpen`:

```go
state, err := h.Companion(ctx, instance, pluginsdk.CompanionOpen, "review.42")
```

The Go method returns the link state after the operation. The other operations
are `pluginsdk.CompanionFocus`, `pluginsdk.CompanionStatus` and
`pluginsdk.CompanionDetach`. To run a tool in a plugin-owned terminal, see
`owned.md`.
