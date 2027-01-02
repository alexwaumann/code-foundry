# Drawing one of the app's views

{{cf.provenance}}

With `provides`, a surface offers to draw a view of the app in place of the built-in one.

{{cf.viewRoles}}

The surface has no `when`. The user chooses a view in
Settings → Plugins → Default views, and installing a plugin never does. The setting's value
is the surface's kind, `plugin.<name>.<surface>`. Change it only if the user asks.

The app keeps the tab: its name, place, links and menu. The built-in view is drawn while the
plugin is starting, failed or no longer answers, and yours again once it is back. When the user
turns the plugin off or removes it, the setting goes back to the built-in, and turning the plugin
on again does not choose it again: the user does.
**Switch to Built-in** in the tab's menu shows the built-in one in that tab, and **Show** with your
plugin's name brings yours back.
`snapshot.inHostTab` is true in a tab of the app.

If the tab belongs to a thread, `snapshot.model` has its `threadId`, in every view but
`prs` and `projects`. The app's band above the page names the same thread. It is never the thread
that is only selected, and a tab without a thread leaves it out. With it the page also gets the
operations on [the linked thread](pages.md#reading-and-changing-application-data).

## A file viewer

```json
{ "id": "file", "title": "File", "icon": "file-text", "entry": "ui/file.html", "scope": "file", "provides": "file" }
```

| `snapshot.model` | |
| --- | --- |
| `path` | The file's absolute path. |
| `projectId`, `worktreePath` | The project and checkout that hold the file. Not there for a file outside every project. |
| `pathInWorktree` | The file's path in that checkout, as "diff.file" and "diff.get" take it. Never cut it out of `path`, which can lead through a symlink. |
| `threadId` | The thread the tab belongs to. Not there for a tab without one. |
| `home` | The home folder of the user that Code Foundry runs as, symlinks resolved: what `~` leads to in a path. |

A path that a thread got slightly wrong is put right before your page hears of it. The file can
still be missing: "file.stat" then says `exists: false`, and tells when it appears. Read it with
"file.read" ([files](files.md)). Only an HTML file shown as a page stays with the app. A folder
("file.stat" says `dir`), a file that cannot be read ("file.read" says why), a file opened to
edit and a tab in which a thread waits for the user come to your page, the last two in its
location.

A file that [pages may not read](files.md#reading-the-users-disk), such as `~/.npmrc`, comes to
your page only when the user asks for it: they opened it from the app's own controls, or
clicked Show on the card that the tab draws in place of your page until then. Your page in that
tab may then stat, read, edit and save that file by its `path`, and nothing beside it: not its
folder, not a search, not the same file in another tab. It lasts until the tab closes or shows
another file, something else is put at the file's name, another view is chosen, or your plugin
is updated, turned off or removed; after a restart of the app the card is there again. Code Foundry's own data stays with the built-in view, but for the files that the
app opens for the user to edit, such as its settings.

A file opened to edit, by the user or a thread, comes to your page with `edit` in its location,
at its `line`: start your editor there ([editing in a File tab](files.md#editing-in-a-file-tab)).
A viewer that does not edit leaves out an Edit button: the user edits in the built-in viewer, one
switch away in the tab's menu. See
[opening a file](files.md#opening-a-file-in-the-app-or-beside-it).

One file open from two threads is two instances, and neither is told of the other's thread. A
file whose project or worktree is added or removed while it is open is another instance too.

A `file` surface has no tab of its own, so `plugin open` refuses it. Inspect it with
`plugin check <name> <id> --file <absolute path> --thread <id> --model`.

## A viewer for some files

```json
{ "id": "table", "title": "Table", "entry": "ui/table.html", "scope": "file", "provides": "file", "files": ["*.csv", "*.tsv"] }
```

`files` are globs on a file's name, never its folders: `*` is any run of characters, `?` is one
character, the rest stands for itself, and case does not count. `*.md` matches `README.MD` and
`.notes.md`. A glob has at most two `*`, and a surface at most 32 globs. Without `files` the
surface is for every file.

Chosen in Settings, your page draws only the files that match. Every other file is drawn as if
nothing were chosen: by the built-in view, with no notice, exactly as before. Only one file
viewer is chosen at a time, so the other files cannot go to a second plugin. Settings shows your
globs after the surface's name, such as "CSV Tools · Table (*.csv, *.tsv)", and says under it
who draws the other files. The app never gives your page a file that does not match, also when
the tab goes to another file: that one gets the built-in view. When the user shows such a file
that pages may not read, it is shown to the built-in, and your page cannot read it.

`*.html` is allowed, but an HTML file's Rendered look stays the app's: it is a page with its own
trust and bridge. Your view gets the file for its Source: when the user picks Source in the tab,
and until they pick a look, when it is opened at a line or to edit, a thread asks them to edit it,
or Code Foundry holds unsaved text of it. To offer its Rendered look, call "file.open" with your
`path` and `look: "rendered"`: the app's page then takes your page's place in the tab, and its
Source brings your page back.

Install refuses a glob with a `/` (it matches a name, not a path), `[`, `{` or `\`, which globs
do not have, `*` alone, `**`, or more than two `*`, and says which one and why.

## A gallery

```json
{ "id": "file", "title": "File", "entry": "ui/file.html", "scope": "file", "provides": "file", "gallery": true }
```

With `gallery`, your file viewer also draws the app's Gallery tabs: the images a thread shows
with `file.open --images`, and an artifact's. Its target is `gallery:<tab>`, and the model has
no `path`. It has `images` instead, in the tab's order, and `title`, the tab's name:

```json
{ "threadId": "…", "projectId": "…", "worktreePath": "/…", "title": "Screens",
  "images": [{ "path": "/…/home.png", "caption": "The home page" }, { "path": "/…/menu.png", "caption": "" }] }
```

- Every path is absolute. `caption` is always there, `""` for none. A path that names no file,
  such as `~` or a relative one with no checkout, is left out. One file can be there twice.
- Read an image as you read any file. One that pages may not read, such as a file under `~/.ssh`,
  is refused: say so on its tile. The user still sees it by opening that file in its own tab,
  and showing it there.
- With `files`, a gallery comes to your page only when every image matches. Otherwise the whole
  gallery is drawn as if nothing were chosen, so one tab never mixes two viewers.
- The location is `null` for your grid, or `{ path }` for the image open. Set it with
  `cfView.setLocation({ path })`, and `{ path: null }` to go back to the grid. The tab keeps it,
  so the image is open again after a restart. A path that is not one of the images is dropped,
  and the location is `null`.
- A path names a file, not a place in the list: with one file there twice, keep which copy is
  open yourself, and take a location from elsewhere, such as a restart's, as its first copy.
- A thread that opens the gallery again with other images gives your page another instance,
  which starts anew. The location stays while its image is still one of them.

Install refuses `gallery` without `provides: "file"`, and a built-in file viewer must have it.

## Go to the line

A link, the file finder, the CLI and agents can open a file at a line, also when it is already
on screen. The page stays and gets a new `snapshot.location`: `{ line, endLine?, seq }`, or null
for a file opened without a line. `seq` is another number each time, so the same line again
is news. `Code` follows it and knows after a tab switch that it has.

```jsx
const { model, location } = useView()
const lines = location && { start: location.line, end: location.endLine ?? location.line }
return <Code name={model.path} text={text} marked={lines} reveal={location?.seq} />
```

Without `Code`, keep the `seq` you last followed in the page's draft, at first null, and scroll
when the snapshot has another one.

## A diff viewer

```json
{ "id": "diff", "title": "Diff", "icon": "git-compare", "entry": "ui/diff.html", "scope": "worktree", "provides": "diff" }
```

One surface draws the diff of a checkout and of a pull request: its target is either, and a
`pr` scope takes both as well. The page tells them apart by `snapshot.model`.

The target is a checkout here. `snapshot.model` has its `projectId` and `worktreePath`, which are
`project` and `worktree` for "diff.get" and "diff.file" ([Git](git.md#draw-a-diff)), and the
tab's `threadId` if it has a thread. What the tab shows of the checkout is `snapshot.location`.
It changes while the page and its `instance` stay:

| `snapshot.location` | |
| --- | --- |
| `base`, `head` | The two sides, as objects, as `useComparison` and "git.log" take them. "diff.get" takes each as a word: `ref` of a `ref`, `working` for `working-tree`, `staged` for `index`, and the `kind` of the others. |
| `path`, `oldPath` | The file to show, and its path on the base side if it was renamed and the app knows. Not there while none is picked. The file can have left the comparison since. |
| `commit` | The commit that the two sides are, if the user chose one: `{ sha, back }`. `back` has the `base`, `head`, `path` and `oldPath` to go back to. Not there for any other sides. |
| `paths` | List only these files and folders: pass them to "diff.get". Not there for all of them. |
| `hide` | What to leave out: "compare", your controls for the two sides, and "files", the list. Not there if you show both. |
| `seq` | Another number each time the tab is opened at a file, also at the same one, and 0 before that. It stays when the `path` goes. Go to the file when there is a `path` and `seq` is not the one you last followed. |
| `line`, `endLine`, `side` | The line of the file that the tab was opened at, and the last of its range, counted in the version that `side` has: `head`, the newer one, or `base`. Mark them and scroll to `line` with the file. Not there without one, and gone once you set another file or other sides. |

More values of `hide` and more kinds of side may come. Ignore those that you do not know: the side
still goes to `useComparison` as it is.

```js
const { base, head, paths } = location
const { data, error } = useComparison({ project: model.projectId, worktree: model.worktreePath, base, head, ...(paths && { paths }) })
```

The same object comes back until something in it changes, so an effect can depend on it. A page
behind another tab, where [its reads wait](reads.md#behind-another-tab), hears of the last change
once it is in view.

A thread can open a Diff tab of its own beside the user's, with a title, a note, chosen files or
parts left out. Each is another instance. The app shows the thread, its title and its note in a
band above your page, with the button that brings everything back, so draw none of that.
`paths` and `hide` are yours to follow. The app also names the tab, after the two sides.

A checkout that is gone stays with the built-in view. In a tab of the plugin's own, a
`worktree` surface shows the selected checkout and has no `location`: start from
`{ kind: "merge-base" }` and `{ kind: "working-tree" }`, and keep the rest yourself. Inspect a
page with `plugin check <name> <id> --worktree <absolute path> --thread <id> --model`.

## A pull request's diff

The same surface draws the Diff tab of a pull request, which "diff.open" opens with `repo` and
`number`. Its target is the pull request: `snapshot.model` has `repo`, `number` and the tab's
`threadId` if it has a thread, and no `worktreePath`. `snapshot.location` is
`{ path?, seq, line?, endLine?, side? }`, with the meaning above, and the page sets only its `path`.
A plugin can offer this view without `pr`, whose `snapshot.model` has the same three.

```jsx
const { model } = snapshot
return model.repo ? <PullRequestDiff {...model} /> : <CheckoutDiff {...model} />
```

One pull request open from two threads is two instances, as a file is. What you keep with
`usePreference` is the pull request's: both have it. A `pr` surface without `provides` stays one
instance for every viewer and is told of no thread.

In React, `usePullRequestDiff` gives an `error` its `code`. "too-large" means that GitHub writes no
patch of this pull request, so offer the way to GitHub and not a retry.

## The Projects pages

```json
{ "id": "projects", "title": "Projects", "icon": "folders", "entry": "ui/index.html", "scope": "global", "provides": "projects" },
{ "id": "project", "title": "Project", "icon": "folder", "entry": "ui/index.html", "scope": "project", "provides": "project" },
{ "id": "workspace", "title": "Workspace", "icon": "layers", "entry": "ui/index.html", "scope": "workspace", "provides": "workspace" }
```

One tab in each space shows the overview of projects and workspaces (`projects`), a project's page
(`project`) or a workspace's (`workspace`). Each is a view of its own, with its own setting, so a
plugin can draw one of them and leave the others to the built-in. A project's page has the
project's id in `snapshot.model.projectId`, a workspace's page the workspace's in
`snapshot.model.workspaceId`; the overview has neither.

Go to another page as any page does, with the app's commands:
`cfView.invoke("project.open", { project: id })` or `cfView.invoke("workspace.open", { workspace: id })`,
and back to the overview with "project.open" and no arguments. The app decides what draws the page
you go to, which may be another plugin. When your plugin draws both, the page goes on in the same
document with the new target, as a tab of one surface does (below), and is not covered while it
draws it: write the overview and the pages so that one document shows each in turn.

On a project's page, `snapshot.location` says which row to put your cursor on:

| `snapshot.location` | |
| --- | --- |
| `worktree` | The checkout, a `path` of "worktree.list", whose row takes your cursor once you list it ("project.open" with `worktree`). Then set it to null. |

It is `null` when no row is asked for. Once your cursor is on the row asked for:

```js
cfView.setLocation({ worktree: null })
```

Clearing it is yours, so that a later snapshot does not take the cursor back. A page that never
does still gets no row back: the app takes `worktree` out once the tab leaves the screen, and from
every Projects tab off screen when the app starts, so that an ask lasts only while the user sees it. "project.open" without
`worktree` takes it out too.

The model says only which page. Read the rest yourself: "project.list", "workspace.list",
"worktree.list" with the `project`, "thread.list" with `project` or `workspace`. A project or a
workspace that goes while its page shows takes the tab to the overview, whoever draws it.

## Plugin actions in your menu

Commands that plugins offer for a thread or a pull request (a manifest command's `menus`) are
under **Plugins ▸** in the app's own menus. A page that draws a pull request or a thread offers
them too: drop `PluginsMenu` of `@cf/view` into your own `DropdownMenu` or `ContextMenu` of
`@cf/ui`. It reads `command.list` with `menu` and runs a pick with `plugin.menu.run`: one group
per plugin under its display name, its commands in the plugin's order, "…" after one that asks
first, and nothing at all while no plugin offers one. The app asks the user what the command asks.

```tsx
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger, Button } from "@cf/ui"
import { PluginsMenu } from "@cf/view"

export function Actions({ repo, number, show }: { repo: string; number: number; show: (text: string) => void }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild><Button size="icon-xs" variant="ghost" aria-label="Actions">⋯</Button></DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        {/* … your items … */}
        <PluginsMenu target={{ repo, number }} onRun={(run) => void run().then((r) => show(r.ok ? r.message ?? "" : r.error))} />
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
```

`target` is `{ thread: id }` or `{ repo, number }`; `menu="context"` for a `ContextMenu`;
`children` replaces the "Plugins" label; `disabled` while the page is busy. Without `onRun` a pick
just runs. To draw them your own way, `usePluginActions(target)` gives `groups` and `run(command)`:

```tsx
const { groups, run } = usePluginActions({ thread: threadId })
return groups.flatMap((g) => g.commands).map((c) =>
  <button key={c.name} onClick={() => void run(c)}>{c.title}</button>)
```

An action whose condition waits on what is not known yet, such as the pull request's checks, has
`unavailable`, the reason; run, it is refused with that reason. In plain JavaScript read
`command.list` with `{ menu: "thread", thread }` or `{ menu: "pr", repo, number }`, and invoke
`plugin.menu.run` with the same less `menu`, and `command`: the `name` it gave. The tab's own
right-click menu always has the same **Plugins ▸** for a tab about one thread or pull request,
whichever page draws it.

## Set what the tab shows

When the user picks other sides or another file in your page, tell the tab. It keeps them across
restarts, and the built-in view starts from them too.

```js
cfView.setLocation({ head: { kind: "ref", ref: "HEAD" } })
cfView.setLocation({ path: file.path, oldPath: file.oldPath ?? null })
```

- Only the members that you name change. Null is what a new tab has. A `path` without `oldPath`
  removes the old one. The table at the top says which members each view can set.
- A `commit` goes with a `head` that is that commit, in the same call or already in the tab. Another
  `base` or `head` without a `commit` leaves it.
- Draw from `snapshot.location`. Nothing changes at the call: the new location comes a moment
  later, in the next snapshot, and `seq` stays.
- A path is one that the view's own read takes: "diff.file" for a checkout and for a pull
  request. An `oldPath` needs a `path`, in the same call or already in the tab.
- A change with a member or a value that is not allowed changes nothing. The reason is in the
  plugin's log.
- It is for what the user picks, not for where they scroll. Keep the rest with `usePreference`.
- A page behind another tab sets nothing. After an `await`, pass the instance that you started
  with: `cfView.setLocation(change, instance)`.

For a list of commits, go to one and back like this. The built-in view goes on from either, and so
does your page when the user was at a commit there:

```js
function toCommit({ commit, parents: [parent] }) {
  const { base, head, path, oldPath, commit: from } = cfView.getSnapshot().location
  cfView.setLocation({
    base: parent ? { kind: "ref", ref: parent } : { kind: "empty" },
    head: { kind: "ref", ref: commit },
    path: null,
    commit: { sha: commit, back: from?.back ?? { base, head, path, oldPath } },
  })
}

function allChanges() {
  const { commit } = cfView.getSnapshot().location
  if (commit) cfView.setLocation({ path: null, ...commit.back, commit: null })
}
```

## Name the tab

The app names a tab after what it shows: `#12` for a pull request, `Diff #12` for its diff. Once your
page knows better, give the tab its name:

```js
cfView.setTitle(`#${number} ${pullRequest.title}`)
```

- One line: the app makes line breaks spaces and cuts it at 200 characters. An empty one changes
  nothing.
- Only in a tab of the app (`snapshot.inHostTab`). The page's other places keep their own names.
- The name stays with the tab until it is given another target: then the app names it again, and
  your page names it after the new one. After an `await`, pass the instance that you started with:
  `cfView.setTitle(text, instance)`.

## Keep a choice for all files

`usePreference` and `useDraft` keep a value for one target. For line wrap or a split mode, use
`useSharedPreference(key, initial)`: one value for the surface, and a change shows at once in its
other open pages. Plain JavaScript reads `snapshot.shared` and calls
`cfView.rememberShared({ wrap: true })`. Only the members you name change, and null removes one.
Together they take at most 8 KiB of JSON. A change that would need more is not made: the call
answers `too-large`.

What you keep for one file can be forgotten. A plugin has 256 KiB for all its saved values, and
when they are full, those of the files saved longest ago go. Shared values never do.

## When the page is given another target

In a pane, the tabs that one surface draws as `file`, `diff` or `pr` share their documents, so a
diff page may go from a checkout to a pull request. So do the Projects tab's three views when one
plugin draws them, whichever of its surfaces draws each. The one in view has one, and the one before it keeps its own for a while, so going
back to that is instant. The next tab gets the document of the one before those. Write the page
for that: one document shows many files, or many checkouts. This section says "file" for each.
`snapshot.instance` names the plugin, the surface and the target. Another `instance` is another
target, also when it is one that the page had before.

What the app promises, in this order:

1. Every read, action, request, `act`, dialog and `cfView.fetch` that is still open ends with
   `code: "cancelled"`. Only the calls that keep a value go on. The page hears this while `cfView.getSnapshot()`
   still has the old target. What it calls in answer is not sent and ends the same way.
2. One snapshot then changes everything: `instance`, `model`, `location`, `state`, `draft`,
   `reads`, `commands`, `actions` and `requests` are all of the new target. `shared` stays, or is
   the new surface's when the target is of another one. A target in between can be skipped.
3. The document scrolls to where the reader left the new target, or to the top. If the page
   scrolls it to a line of its own, that stays. While images are still to come, the place is kept
   for up to 5 seconds, until the reader scrolls.
4. The page is covered until the frame after it heard of the new target, so the old one is
   never seen under the new tab's name. What you draw later than that is seen to change: draw
   the new file's name and a loading state at once. A move between the Projects tab's views is
   not covered: it is the same tab, and the page draws the new target over the old one, as after
   a change of `location`. A watch then gives the new view what it had said until its new answer
   comes, so the view is drawn with data at once. A view of that family that another plugin draws
   opens in its own document: yours stays on screen, blocked, for up to half a second while it
   opens, and then waits in the tab for three minutes, so coming back is instant.

A page that is too busy to hear of a new target within half a second is closed, and the file
opens in a new document. So is one that fails on it, or that throws before it has drawn it: the
plugin's log then says "Page opened again" and why. After an error that nothing caught, the
document gets no other target.

- A call belongs to the target it was made for. It is never run for another, and no answer
  comes after the change. An action that the app already had may have been done:
  `cancelled` does not say. The app tells the user how it ended, in a toast.
- Watches, `subscribe` listeners, dialogs and the tab menu belong to the page and stay until you
  dispose of them. The app asks each watch that is left again, after the page has heard of the
  new target. What a listener hears from then on is from after the change. A document that comes
  back to the tab it waited in keeps its target, and the same happens: open calls end with
  `cancelled`, and each watch is asked again.
- A value that you keep is kept for the target that it names. The setters of `usePreference`
  and `useDraft` stay with the target they were rendered for, so a view can save while it
  unmounts. In plain JavaScript `cfView.remember(change, instance)` and
  `cfView.rememberDraft(change, instance)` name one that this page has shown. Without `instance`
  they mean the current one.

What the page does:

- Compare `instance`, never `version`. Versions count within one instance.
- Drop everything that shows or describes the old target in the same update. In React a key
  is enough: `<Viewer key={view.instance} />`.
- Ignore a result with `code: "cancelled"`, and never repeat that action by yourself.
- Take the target from the current snapshot in each handler, not from the first one.
- After your own `await`, timer or plain `fetch`, check that `cfView.getSnapshot()?.instance` is
  still the one you started with.
- A cache may stay if its keys name the file and its revision. Give it a limit: the page can
  live through hundreds of files.

Without the key, React keeps the old view for the new file: its `useState` and `useRef` values,
open menus, what was typed or selected, the scroll of inner boxes, and effects that do not
depend on the file. In plain JavaScript everything that you drew once stays. `useView`,
`usePreference` and `useDraft` move to the new target by themselves, the hooks that read
start empty for it, and `useResource` drops the old data when its arguments change. To test a
page, open three files in one pane and go from one to the next.

```js
let shown = null
cfView.subscribe(({ instance, model, location }) => {
  if (instance !== shown) {
    shown = instance
    clear()
    load(instance, model.path)
  }
  follow(location)
})

async function load(instance, path) {
  const file = await cfView.read("file.read", { path })
  if (file.code === "cancelled" || cfView.getSnapshot()?.instance !== instance) return
  if (file.ok) show(file.data)
  else showError(file.error)
}
```

## Before the tab opens

A press on something that opens your view (a row, a menu item, a key) may load your page's
document before its tab exists, while the app's act is on its way, and close it again without
showing it. Until a tab takes it, `cfView` has no snapshot and none of its calls is answered.
Nothing that has an effect belongs in module scope: start it from the first snapshot
(`subscribe`, `useView`).

## The keyboard

A page gets the keyboard when the user goes to its tab: opens it, clicks it or moves there by
key. Its window hears `focus`, and the focus is where it was in the document (the body in a new
one). To have keys start on your list's cursor row, focus that row then, when nothing else has
the focus. A thread's open without `--focus` gives the page nothing.

## Find in a page

The app's find bar (⌘F) searches what a page has drawn, hidden text left out. An element
that draws only some of its items says what all of them are:

```js
const stop = view.onFind(listElement, {
  texts: () => rows.map(row => row.title),      // what each item shows, in order
  element: index => drawnRows.get(index),       // its element, or null when it is not drawn
  reveal: index => scrollToRow(index),          // get it drawn: scroll, or open what it is in
})
```

With React it is `useFind(ref, items)`, with null for none. `cfView.onFind` is the same in a
page without modules. The app does the rest: it matches, counts, steps, scrolls to the match and
highlights it. `texts` is called when the bar opens and after the page changes, so give it what
you have and do not read more for it. Keep each text as its element draws it, or the match has
no highlight.

A page can have several such elements. They and the text around them are one search, from top to
bottom. Of one inside another, the outer one answers for both. One that is hidden or gone is left out.
