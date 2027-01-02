# Plugin tabs and a page's own shell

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

To copy something give the item a `copy`, the text itself: the app copies it, then calls
`onSelect`. `copyText` works only after a click or a key press in the page, and this one was in
the app's menu.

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
client. The typed equivalent is `view.invoke("plugin.open", target)`.

```js
const pr = { repo: "owner/name", number: 42 }
review.onclick = () => cfView.invoke("plugin.open", { view: "detail", ...pr })
build.onclick = () => cfView.invoke("plugin.open", { view: "build", item: "build-7" })
back.onclick = () => cfView.invoke("plugin.open", { view: "queue" })
inApp.onclick = () => cfView.invoke("pr.open", pr)
diff.onclick = () => cfView.invoke("diff.open", { ...pr, path: ["src/app.ts"] })
```

A trusted HTML page opens a plugin's view the same way, and names the plugin, which a plugin's page
leaves out: `cf.invoke("plugin.open", { plugin: "builds", view: "queue" })`.

For the diff of a checkout use ["diff.open"](git.md#open-the-apps-diff) too, and for a file
["file.open"](files.md#opening-a-file-in-the-app-or-beside-it). Each opens in the viewer that the
user has chosen.

When the user selects you as a default view, `snapshot.inHostTab` is true.
Use `cfView.invoke("pr.open", pr)` for a row in a host dashboard to respect
the user's detail preference. In a standalone tab, use the first call
above to open your own detail. `cfView.invoke("pr.dashboard.open")` takes
the user to the pull requests dashboard, in the view they chose for it.

A pull request's page on GitHub is an address like any other: the `url` of each read of one.
"url.open" opens it, and `cf.copyText` copies it ([copying](files.md#copying)).

```js
copy.onclick = () => cf.copyText(detail.pullRequest.url)
github.onclick = () => cfView.invoke("url.open", { url: detail.pullRequest.url })
```

For a capped project list, "pr.list" with `relation: "project"` and a `state` has the whole
search on GitHub as `searchUrl`. Filtered counts can describe loaded rows only.

### Prefetch what is one click away

`cfView.prefetch(name, args)` is a hint that the page may soon need a value: the pointer rests
on a row, or a tab of the page is closed. Call the function it returns when that is over.

```js
let end = () => {}
row.onpointerenter = () => { end = cfView.prefetch("pr.get", pr) }
row.onpointerleave = () => end()
```

In React it is an effect: `useEffect(() => view.prefetch("diff.get", { ...pr, head: headSha, base: baseSha }), [headSha, baseSha])`.
For a list, end it on leave, blur and scroll.

The app reads the value after 150 ms and keeps it for 30 seconds. The next `read`, `watch` or
`useResource` with the same arguments takes it, whatever it selects, in any page, also while it is still on its way.
A value from before a change is never used, nor is a failure: that call reads for itself.

| You can prefetch | |
| --- | --- |
| Every read that can be watched | "pr.get", "pr.list", "pr.reviewers", "project.list", "workspace.list", "worktree.list", "diff.get", "git.branch.list", "file.stat" |
| Reads of one commit | "diff.get" and "diff.file" of a pull request, "git.log" with `commit` |

For "diff.get" of a pull request give the `sha` of `commit` of "pr.get" as `head`, and its `baseSha` as `base`, here and in the read. The
same head has another patch when its base moves, so with `head` alone the app keeps no patch
and the read asks again.

Any other name, or wrong arguments, is an error in the page's error list. Nothing else is
reported. The app drops a hint when the tab is not in view, when two prefetches already run,
after eight of one operation in a minute, and for a minute after one failed. So never wait for
it, and open the tab or make the call as usual.

### Threads and terminals

```js
helper.onclick = () => cfView.invoke("thread.open", { thread: id })
shell.onclick = () => cfView.invoke("terminal.new", { thread: id })
```

"terminal.new" starts the user's shell in a new terminal and shows its tab. In a tab of a thread it needs
no arguments. Else name a `thread`, or a `cwd`: an absolute path, without a thread in a checkout of one of the user's projects.
A `workspace`, its id or name, starts the shell in that workspace's folder.
`result.data` is the terminal as `terminal.list` has it. A plugin's page types nothing there: put
a command in the composer. "terminal.open" with a `terminal` shows one that there is. With `focus: false` each of the three opens the tab and
leaves the user where they are.

### Files and web addresses

To open a file in a tab, in the user's editor or in Finder, see
[files](files.md#opening-a-file-in-the-app-or-beside-it). For a web address call "url.open".

```js
docs.onclick = () => cfView.invoke("url.open", { url: "https://example.org/guide" })
```

It opens in the user's browser without a question and returns null data. It takes absolute
http and https addresses without a user name or password, and refuses all others. A pull
request opens there too: use "pr.open" for a tab of the app. Anybody can write a link into a
pull request or a file, so show where it leads, as a `title` or in its text.

### Put text in a composer

"composer.stage" adds words, a quote of a file's lines or files to what the user is writing to
a thread. It goes on a new line after their own words and is never sent. Use it for a place in a
file, a quote or a question that the user may want to change first.

```js
quote.onclick = async () => {
  const result = await cfView.invoke("composer.stage", {
    text: "Why does this retry?",
    quote: { file: "src/queue.ts", lines: "28-35", text: selectedLines },
  })
  note.textContent = !result.ok ? result.error
    : result.data?.shown ? "Added to the message" : "Added to the message; show the thread to see it"
}
```

- `text` is plain text of up to 16,384 characters. Give it, a `quote` or `attachments`.
- `quote` is `{ file, lines, text }`: the file as the user knows it (a path in the project, one
  line), which lines (`12` or `12-18`), and those lines as they are. The composer shows the
  file and lines first and each quoted line after "> ", so that a quote never reads as the
  user's own words. `text` and `lines` may be left out.
- `attachments` are up to 10 absolute paths of images and PDFs. Each is read as your page may
  read it with "file.read": keys and Code Foundry's own data are refused.
- Without `thread` it is the thread of the page's tab. A page in a tab without one, and a
  trusted HTML file, name it: `{ text, thread: id }`. Any thread will do but Ember's chat.
- `result.data` is `{ shown, threadId }`. A thread that a window shows has it at once. For
  another, `shown` is false and the app keeps it until a window shows the thread; a restart of
  the app drops it. A thread that is gone is an error.

"composer.open" does the same for a new thread: it opens a composer in a tab, or shows the
space's empty one, with `text` and `attachments` in it, and the user sends it or not. `project`
or `workspace` (an id), `like` (a thread's id) or `noProject: true` says what the thread starts
from; with none of them it starts from what it did. `worktree`, a checkout's path as
"worktree.list" gives it, starts the thread there, as that checkout's New thread here does: it
names the project, and one that is gone is refused. If the user picked another checkout in
that composer, their pick stays unless the call comes from their click. With `workspace`,
`primary` is where the thread starts: a project of the workspace by its id or name, or
`"workspace"` for the workspace's folder; the user can still change it. With `focus: false` the
user stays where they are. `result.data` is `{ existing, focused }`.

```js
ask.onclick = () => cfView.invoke("composer.open", { project: projectId, text: "Look into the failing check" })
```

### Repository preferences

Keep what a page remembers of a repository, such as the merge method it chose last or the
reviewers it asked recently, with `useSharedPreference` keyed by the repository
(`"method:" + repo.toLowerCase()`): it is the plugin's own, for every tab, and the app shares
nothing of its own with it.
When a selected PR provider successfully reverts its current PR, the host
can follow the new PR with a separate "pr.open" check. Keep a manual link.

### PR detail links

"pr.get" has the addresses of a pull request's checks and comments, and its branch.

```js
copyBranch.onclick = () => cf.copyText(detail.pullRequest.head.branch)
checkButton.onclick = () => cfView.invoke("url.open", { url: check.url })
```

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
view. A click hands the task over at once; for "ask" the page asks the user for the
question itself, in its own dialog, and gives it as `text`. A link is the palette's Go to Thread as a pick, every thread there, the space on
screen's first:

```js
ask.onclick = () => cfView.invoke("pr.task", { ...pr, kind: "ask", text: question.value })
explain.onclick = () => cfView.invoke("pr.task", { ...pr, kind: "explain" })
fix.onclick = () => cfView.invoke("pr.task", { ...pr, kind: "findings" })
link.onclick = () => cfView.invoke("thread.pr.link", pr, { ask: true })
review.onclick = () => cfView.invoke("pr.task", { ...pr, kind: "review" })
```

"ask", "explain" and "findings" start a thread of their own. Offer the others only for a
matching issue on an open PR: "checks", "changes" (requested changes), "conversations",
"conflicts", "behind" or "review" (a read-only review). Without `thread` or `new` the task
goes where `pr.get`'s `work` says; name a place from `work.fix.places` or
`work.review.places` with `thread` (its whole id) or `new: true` for a menu beside the
button. A place that `opens` was handed this head to review already: open it with
`thread.open` rather than send it the task. Pass no question, model, worktree or prompt:
how a thread runs is the user's. Only the call that the user's click starts runs.

The thread that starts is not focused: say where the task went, with a toast that names
the thread (`notification.post` with `toast: true` and `thread`), whose Open the user
can click. A page clones nothing: when `work.clones` names a repository and the task
needs a checkout (all but "review"), open `project.add` with `{ repo, from: "github" }`
and `{ ask: true }` on the same click (the Add Project dialog shows that repository, and the
user clones it there), and hand the task over once it answers; `running`
means the clone goes on in the dialog. Respect a declined action and never retry it
automatically.

A link gives a thread no work, so the user may also pick its thread in the page, such as
from a menu of the threads open in the space (`layout.get`, then `thread.list` with their
ids and `linkedPullRequests`). Pass the one they pressed:

```js
row.onclick = () => cfView.invoke("thread.pr.link", { ...pr, thread: id })
```

It links at once, with no dialog, and answers once `thread.list` and `pr.get` show the link,
so a row can show it working until then. A thread that has the PR already is a success that
changes nothing; one that is not there is refused, as at the command line. Give `thread` or
`ask`, not both. A page cannot take a link off.

To say on the button where a task would go, read `pr.get` with `select: "work"`. Its
`work.fix.goes` (the tasks that push) and `work.review.goes` name a `threadId`, or none for
a new thread; `opens` means that thread reviewed this head already, so the review only
opens it. The dialog starts from the same answer.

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

## Change the window

A page can arrange the app's spaces, panes and tabs as the CLI does. Read where everything is
with "layout.get": its `spaces`, each with its panes as a tree in `root` and their `tabs`, and
the `threads` with the space each lives in. `{ space }` or `{ thread }` narrows it. To watch: a
change of the layout wakes it, the window's size alone does not.

```js
const { data: layout } = await cfView.read("layout.get")
const space = layout.spaces.find((s) => s.id === layout.currentSpaceId)
side.onclick = () => cfView.invoke("tab.move", { tab: tabId, beside: space.focusedPaneId, edge: "right" })
```

| Action | Does | Resolves with |
| --- | --- | --- |
| "space.new", "space.rename", "space.move", "space.focus", "space.remove" | Make, name, order, show or remove a space. A space in the arguments is its id, a unique end of it, or its name. | The change |
| "pane.focus", "pane.move", "pane.resize", "pane.collapse", "pane.close" | Focus a pane or its neighbour, move it, give it a share of its split, fold it to a rail, close it with its tabs. | The change |
| "tab.focus", "tab.move", "tab.rename", "tab.close", "tab.reopen" | The same for one tab; "tab.reopen" brings back what the user closed last in a space. | The change |
| "pane.fullscreen", "help.open" | One pane over the whole pane area; the guide or the keyboard shortcuts. | `{ windows }` |
| "usage.open" | The Usage page over every window: what the threads' tokens cost, per day and per model. For the numbers themselves read "usage.get". | `{ windows }` |
| "thread.goto", "pr.goto", "file.goto" | Open the app's own switcher; "thread.goto" and "file.goto" start it with a `query`. The user picks. With the option pick, nothing opens and the call answers with what the user picked (below). | `{ windows }`; with pick `{ thread }`, `{ pullRequest }` or `{ file }` |
| "thread.next" | Go to the next thread of the sidebar, or with `among` the next waiting on the user or the last to finish. | `{ thread, popup, revision }` |
| "settings.open", "theme.open" | The settings over every window, on a `page` or at a `setting`; the Themes page, or one `theme` in its editor (a curated one is copied first). | `{ windows }`; the theme opened |
| "mcp.open" | A thread's MCP servers in a tab of their own: `thread`, and `focus` as for the other tabs. | Where the tab is |
| "ember.open", "page.open" | Ember's chat in a tab, with `task` its Board beside it; an HTML page in a tab (`path`, `title`), or in the user's browser with `browser`. `focus` as for the other tabs. | `{ existing, focused }` |
| "app.open" | The app's window, or brings it to the front. Only just after a click in the page. | null |

### Let the user pick

To have the user choose a thread, a pull request or a file of the page's thread, let them pick
in the app's own switcher rather than drawing a list of your own:

```js
choose.onclick = async () => {
  const r = await cfView.invoke("pr.goto", {}, { pick: true })
  if (r.ok) show(r.data.pullRequest) // { repo, number, title }
}
```

"thread.goto" answers `{ thread: { id, name } }` and "file.goto" `{ file: { path, worktree } }`,
a file in the checkouts of the page's thread. Only a click or a key starts it. The page learns
what the user picked and nothing of the list. `declined` means the user closed the switcher, and
`too-many` that they had the palette open already: leave both be. `timeout` and `unavailable`
mean that nothing was picked.

The change is `{ revision, changed, spaceId, paneId, tabId, ... }`: `changed` is false when it
was so already, and "layout.get" has the change from `revision` on. `{ windows }` counts the
windows that showed it: 0 when none was open, and then nothing happened.

These move the user only just after a click in the page, as the other actions with `focus` do.
`focus: false` makes the change and leaves the user where they are. An action that does nothing
but move the user ("pane.focus", "space.focus") refuses it, and so does one that takes over the
window ("help.open", "settings.open", "usage.open", "theme.open", the three switchers) when nobody clicked. A page that belongs to a thread
names the space, pane or tab, as that thread does with the CLI.

## Saying yes up front

The app asks in its own dialog before a merge, a close, a revert or an archive that
would lose something. A page can answer that itself, beside the arguments:

```js
const head = detail.commit.sha // the one whose checks are shown
mergeNow.onclick = () => cfView.invoke("pr.merge", { ...pr, head, method }, { yes: true })
```

Do it when the page has a clear step of its own for exactly this, such as a button that
says "Merge now", or when the user asked for no question. Otherwise leave it out: the
app's dialog says what is about to happen. Pass a signal too as `{ yes: true, signal }`.

- It answers what the CLI's `--yes` answers. `head` and the like are checked as before.
- The click is needed all the same. Yes is no way to act in the background.
- The other questions stay: a link that leads off GitHub, and a second question about
  uncommitted work. Which thread gets the work is the app's dialog's (`ask`).

## A shell of the page's own

For **Open review terminal** or **Return to build shell**, call "terminal.new" with a `key` and
nothing else. One key names one shell of this surface instance: a standalone board and each
thread's detail view have keys of their own. Pick a stable key such as `review.42`, with 1–64
ASCII letters, digits, dots, underscores or hyphens, starting with a letter or digit. Avoid
timestamps and random IDs on each click.

Invoke it from a click or key press in the page.

```js
import { view } from '@cf/view'

button.onclick = async () => {
  const result = await view.invoke("terminal.new", { key: "review.42" })
  errorLine.textContent = result.ok ? "" : result.error
}
```

It shows the shell that the page opened before with that key, where the user left it, or else
starts a new one beside the page. Its `data` is the terminal as "terminal.list" has it.
`view.read("terminal.list", { key: "review.42" })` reads which one that is without opening it:
`items` is empty when there is none. It is read once, never followed.

On a thread surface the shell starts in the linked checkout, and the thread owns it. Other
surfaces use the user's home directory. The user can move the tab, change **Closes with thread**
or choose **Detach**. Closing the plugin leaves the terminal alone. The same key after a detach
starts a separate shell. A page never types into it nor reads what it shows.

These are operations of the page, from a click in it. To run a tool in a plugin-owned terminal, see
`owned.md`.
