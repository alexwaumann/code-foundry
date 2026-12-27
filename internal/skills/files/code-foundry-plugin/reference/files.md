# Files

{{cf.provenance}}

## Reading the user's disk

Three reads, the same for a plugin's page and a trusted HTML page. All take `path`:
absolute, beginning with `~/`, or relative to `base`, the folder you give with it. There
is no default `base`.

| Read | Arguments | Data |
| --- | --- | --- |
| "file.stat" (also a watch) | `{ path, base? }` | `path`, `realPath`, `exists`, `dir`, `size`, `modifiedAt`, `etag`, `mime`, `media` ("image", "pdf", "audio" or "video"), `viewable` (the File tab can show it), `mode` (the permission bits as a number: `(mode & 0o044) !== 0` when others than its owner may read it), `outsideHome`, `editable`, `unsaved` (the user has typed in it in the app's editor and not saved; what they typed is theirs alone), and in a page's read, not a watch, `url` (below). |
| "file.read" | `{ path, base?, offset?, length?, tail?, etag?, after? }` | `etag`, `size`, `offset`, `next`, `mark`, `binary`, `mime`, and `text` or `contents` (base64). Also an image or a PDF sent to a thread, by the path in its message, in parts of 1 MiB. |

In React, use [the hooks](#a-file-in-react), which do all that follows.

Watch "file.stat" and read again when `etag` is another one. The watch never carries
the contents. A path with nothing at it is `exists: false`, not an error, and the
watch tells when a file appears there. Saves by rename count as a change of the same path.

```js
const bytes = (part) => part.text === undefined
  ? Uint8Array.from(atob(part.contents), (c) => c.charCodeAt(0))
  : new TextEncoder().encode(part.text)

/** The whole file as bytes. Throws the failed result. Start over when its code is "changed". */
async function readAll(path, signal) {
  const parts = []
  let offset = 0, etag
  do {
    const part = await cfView.read("file.read", { path, offset, ...(etag && { etag }) }, { signal })
    if (!part.ok) throw part
    parts.push(bytes(part.data))
    offset = part.data.next
    etag = part.data.etag
  } while (offset !== undefined)
  return new Blob(parts)
}

const stop = cfView.watch("file.stat", { path }, (stat) => {
  if (!stat.ok) showError(stat.error)
  else if (!stat.data.exists) showMissing()
  else if (stat.data.etag !== shown) load(stat.data.etag)
})
```

- A part is at most 1 MiB and can be shorter: go on at `next` until there is none. Pass
  the first part's `etag` with every later one. `changed` means the file is another one
  now, also if it changed during the read: start over.
- A text file comes as `text`, cut between characters. A part of it that is not valid
  UTF-8 comes as `contents`, so check which one is there. A file with `binary: true` always
  has `contents`. An empty file has `text: ""`. Every read that gives a file's contents
  ("file.read", "diff.file", "backdrop.read") has them in these same fields, with `mime`.
- For a log, pass `tail: true` and a `length`: the last whole lines. After a change read on
  with `after: mark` of the last part and no `etag`, until there is no `next`. If the file
  was cut or written anew, the code is `changed`: read the tail again. An etag cannot tell
  growth from that. The mark can, by the last 1 MiB you were given. An edit further back goes
  unnoticed.
- A folder, a pipe or a device is `invalid`. To list files, [search](#finding-files).
- A page reads what the app's File tab reads: the home folder and the temp folders. Refused
  as `invalid`, also through a symlink: Code Foundry's own data, except its checkouts and
  pages; `~/.ssh`, `~/.gnupg`, `~/.aws`, `~/.azure`, `~/.kube`; and the files where tools keep
  tokens, such as `~/.netrc`, `~/.npmrc`, `~/.claude.json` and `~/.config/gh/hosts.yml`.
  The one exception is [a file viewer](views.md#a-file-viewer) in a File tab whose user showed
  it such a file: that tab's page reads that file.

## Finding files

Reads only. `checkouts` are the paths of the projects' checkouts to look in, 1 to 16 of any
projects ("worktree.list" lists them). They find what the app's own searches find: what Git
tracks or would track, and the ignored files that the user includes. What "file.stat" refuses
is left out, and nothing says that it was.

| Read | Arguments | Data |
| --- | --- | --- |
| "file.match" | `{ checkouts, query?, filesOnly?, limit? }` | `items`, best first: `projectId`, `checkout`, `path`, `dir`, `ignored`, and `pathPositions` to mark; `more`. |
| "file.search" | `{ checkouts, query, matchCase?, wholeWord?, regex?, limit? }` | `items`, a file each, with `path` and `lines`: `items` (`line`, `text`, `ranges`), `more` and `total`; `more`, `timedOut`, `caseSensitive`. |
| "file.infer" | `{ checkouts, path, after? }` | The files that a path in a text may mean: `items`, `more`, and `next` to give as `after`. Open the only one, or ask. |
| "file.directories" | `{ prefix }` | Folders that complete a path as it is typed: `items` (`path`, `name`, `git`), `more`, `completion`. |
| "file.ignored" | `{ project, text?, limit? }` | What Git ignores in a project, and what `text` as a pattern would include in searches. |
| "skill.list" | `{ worktree?, user? }` | With `worktree` (the paths of checkouts) or `user`, `folders`: the skills of the checkouts' and the user's `.claude` folders: `name`, `description`, `path`. |

A path in a result is relative to its `checkout`, so `{ base: checkout, path }` reads or opens
it. Positions and ranges count characters as `Array.from(text)` has them.

"file.match" is quick enough for each key press. "file.search" comes in one answer, after
up to 12 seconds in a large checkout. Abort the one before when the user types on: that stops
the work too.

```js
let searching
async function search(query) {
  searching?.abort()
  searching = new AbortController()
  const { signal } = searching
  const found = await cfView.read("file.search", { checkouts, query }, { signal })
  if (!signal.aborted) found.ok ? render(found.data.items) : showError(found.error)
}
```

## A file in React

`useFile` has a file's text as it is on the disk now: read in parts, again after each change,
and from the start if the file changes meanwhile. The last text stays until the next is there.

```jsx
const file = useFile({ path: model.path }, { line: location?.line })
if (!file.data) return file.error ?? (file.loading ? "Loading…" : "No file")
return <>
  <Code name={model.path} text={file.data.text} />
  {!file.data.whole && <button onClick={file.more}>Show more</button>}
</>
```

- `data` has `text`, `start`, `end` and `size` in bytes, `whole`, `binary` (then the text is
  empty) and `etag`. `as: "bytes"` gives `bytes`, a Uint8Array, for `text`.
- It reads 4 MiB, or `limit` bytes, and on until `line` is there. `more()` adds as much again.
- `from: "end"` is for a log: the last 1 MiB, then what is added. Old lines go from the start
  once there is twice as much, and `start` says how far.
- `error` and `code` can come with `data`, which is then the last that was read. `not-found`
  means nothing is there now. `reload()` reads again without a change.
- Another `path`, or another target for the page, starts empty. `null` reads nothing.

`useFileUrl({ path })` has the address for what is shown, and another one after a change:
`<img src={file.data?.url} onError={file.onError} />`. `onError` asks once more for each
etag, as an address ends when Code Foundry restarts. All of these hooks for one file share
one of the page's watches. Images in `Markdown` hold none.

## Images, PDFs, video and audio

A page's read of "file.stat" has `url`, an address to put in `src`, or to hand to `fetch` or
a library such as PDF.js: a watch has none. Use it for what is shown, and "file.read" for text.

```js
const img = document.querySelector("img")
cfView.watch("file.stat", { path }, async (stat) => {
  if (!stat.ok || !stat.data.exists) return
  const file = await cfView.read("file.stat", { path })
  if (file.ok && file.data.url) img.src = file.data.url
})
```

- The address is for this page only and works until the page closes. Never save it or put it
  in a link for another page. If it stops working while the page is open, as after Code
  Foundry restarts, ask again. A folder, nothing, and a file that cannot be opened have none.
- It serves the file that is at the path when it is used. A file that changed gets another
  address, so the element loads it again: ask when `etag` is another one.
- Video and audio seek, and `fetch` takes a `Range` header for a part. The `ETag` of an
  answer is the etag it served. A file that is gone by then, or may not be read, is a 404.
- A page has no frames, so an `<iframe>` or `<embed>` of a PDF stays empty. Draw it with a
  library such as PDF.js.

## Opening a file in the app or beside it

Call these from a click or key press, like any action. They take the same `path` and `base`
as the reads and return no data. `ok: false` comes with the reason in `error`.

| Operation | Arguments | Effect |
| --- | --- | --- |
| "file.open" | `{ path, base?, line?, endLine?, edit?, look? }` | A tab of the app, in the viewer the user has chosen. A file that is open already gets its tab shown, at the line. |
| "file.open-in" | `{ path, base?, line?, app? }` or `{ workspace, app? }` | The user's own editor, or `app`, an editor's id from "file.apps", at no line; `app: "com.apple.finder"` selects it in Finder, never opened or run. Takes a folder too, and `workspace`, a workspace's id or name, for its folder. |

```js
row.onclick = () => cfView.invoke("file.open", { path: "src/queue.ts", base: checkout, line: 28, endLine: 35 })
editButton.onclick = () => cfView.invoke("file.open", { path, edit: true })
```

- `line` counts from 1. `endLine` needs a `line`.
- `edit` starts the app's own editor. Use it in place of one of your own: it saves, and asks
  before it overwrites a change made meanwhile. With `line` the caret goes there, and your page
  comes back at the reader's place, not at that line. Show an Edit button
  only when "file.stat" has `editable: true`: any other file opens in the viewer and you are not
  told.
- `look` is for an HTML file: `"rendered"` shows the page that it makes, as the app runs it, and
  `"source"` its text in the viewer chosen for files. A tab of the file that is open changes where
  it is, and so does your own when your view shows the file. `"rendered"` ends its being open to
  edit, but not a thread's request to edit it. Any other file, and `look` with `edit`, is refused.
- Before an action of your page takes a tab away, its own too, as "file.open" with `look`,
  "tab.close" or "tab.move" may, the window asks the user about text typed in that tab's page
  that Code Foundry does not hold, and a no ends the action as `declined`: hand the text in first
  with "file.edit", and nobody is asked.
- Nothing at the path, and for "file.open" a folder, is an error. Only ["file.write"](#writing-a-file)
  makes a file.
- "file.open" also takes a file that [pages may not read](#reading-the-users-disk), since
  only the user sees it. It succeeds whether there is anything at that path or not. The other
  two refuse such a file. If a plugin's view is chosen for File tabs, the tab shows the
  file's name and a Show button until the user clicks it.

## Writing a file

"file.write" writes a file anywhere the user can, but in Code Foundry's own data, and asks
nobody. Call it from a click or key press, like any action. It takes the same `path` and `base`
as the reads.

| Operation | Arguments | Data |
| --- | --- | --- |
| "file.write" | `{ path, base?, text?, contents?, etag?, create?, saveAs? }` | `path`, `etag` (the file's now), `size`, `created`, `unsaved`, and with `saveAs` `cancelled`. |

```js
saveButton.onclick = async () => {
  const r = await cfView.invoke("file.write", { path, text, etag })
  if (r.ok) etag = r.data.etag
  else if (r.code === "changed") showChanged(r.error)
}
```

- `text`, or `contents` in base64 for bytes: one of the two. A page sends at most 392 KiB of
  JSON in one call: about that much plain text, or 290 KiB of bytes. The CLI writes up to 1 MiB.
- A file that is there is replaced only with its `etag` from "file.stat" or "file.read", and
  only while it still has that one. Otherwise nothing is written and the code is `changed`:
  `error` has the etag the file has now. Read the file again before you pass it, or you write
  over what somebody else wrote.
- Without `etag` it makes a new file, and anything at the path is `changed`. `create: true`
  says so on purpose.
- A symlink is written through. The folder must be there.
- A file with the user's unsaved text is written all the same, and `unsaved` is true: the
  app's editor then says that the file changed, and keeps their text. Only the window and
  [a view of the file's own File tab](#editing-in-a-file-tab) save or drop that text.
- Refused as `invalid`: Code Foundry's own data, except its checkouts and pages.

With `saveAs: true` the user picks the place in the Mac's save dialog, which opens in the
folder of `path` with its name filled in:

```js
exportButton.onclick = async () => {
  const r = await cfView.invoke("file.write", { path: "~/Desktop/report.md", text, saveAs: true })
  if (r.ok && !r.data.cancelled) showSaved(r.data.path)
}
```

- The dialog asks the user before it replaces a file, so give no `etag` and no `create`, and
  `text` or `contents` always.
- The call waits for the user, up to 10 minutes: `timeout` after that. Cancelling is no error:
  `cancelled` is true, nothing was written, and the rest is empty.
- `unavailable` with no window of the app open, and in a browser, which has no such dialog.
  `too-many` while the window shows one already.
- A thread cannot show it: it names the path, or asks the user in its reply.

## Editing in a File tab

A view of the role "file" that edits its file hands what the user types to Code Foundry, as
the app's own editor does. It is held in memory only, so a view that is unloaded or crashes,
or that the user turns off, loses nothing but what was typed after the last hand-in: the tab's
dot, the question before a close or a restart, and the app's own viewer have it. It is the user's, and often a secret, so these
take only the file of the view's own tab, the path in its model. Any other is `invalid`.

| Operation | Arguments | Data |
| --- | --- | --- |
| "file.unsaved" (a read) | `{ path, base? }` | `path`, `text`, `etag`, `base` (the etag of the file it was typed over). `not-found` when nothing is held. |
| "file.edit" | `{ path, base?, text, etag }` | `path`, `etag` for the next one. |
| "file.discard" | `{ path, base?, etag? }` | `path`, `discarded`. |

"file.write" with neither `text` nor `contents` saves what was handed in, over the version it
was typed over.

```js
// What the user typed before, if anything, else the file ("file.read" gives its etag).
const before = await cfView.read("file.unsaved", { path })
let etag = before.ok ? before.data.etag : fileEtag
// The file's version that the text is typed over, and whether the app holds text of this view.
let base = before.ok ? before.data.base : fileEtag, mine = before.ok
if (before.ok) editor.setText(before.data.text)

// False when another tab or window of the file handed in newer text, which it shows.
async function handIn(text) {
  const r = await cfView.invoke("file.edit", { path, text, etag })
  if (r.ok) [etag, mine] = [r.data.etag, r.data.etag !== base]
  else if (r.code === "changed") showNewer(await cfView.read("file.unsaved", { path }))
  return r.ok
}
const handInSoon = debounce(handIn, 300)
editor.onChange = handInSoon

// The app let go of the view's text, and the file is still the version it is typed over: a
// restart of the app did that, and not a save. Hand the text in again at once.
cfView.watch("file.stat", { path }, r => {
  if (r.ok && mine && !r.data.unsaved && r.data.etag === base) handIn(editor.text)
}, { select: ["unsaved", "etag"] })

saveKey.onclick = async () => {
  // First what is on screen: a Code Foundry that restarted since may hold none of it yet.
  handInSoon.cancel()
  if (!(await handIn(editor.text))) return
  const r = await cfView.invoke("file.write", { path })
  if (r.ok) [etag, base, mine] = [r.data.etag, r.data.etag, false]
  else if (r.code === "changed") showChanged(r.error)
}
discardButton.onclick = () => {
  mine = false
  handInSoon.cancel()
  return cfView.invoke("file.discard", { path, etag })
}
```

- Hand the text in a moment after typing stops. Unlike every other action, "file.edit" needs no
  click or key press just before; without one, it lets no other action follow it. Each hand-in
  replaces the last. A call takes at most 392 KiB of JSON.
- A text that is the file's, as it was where the user began, holds nothing, and lets go of what
  the view held: the tab has no dot. Only that version counts. Over a file that changed on disk
  since, the text is held, even when it is what the file is now.
- `etag` is that of the last hand-in, or of the file the text is typed over for the first.
  `changed` means another tab or window of the file handed in newer text, which is kept:
  show it, as the app's editor does.
- A save that answers `changed` wrote nothing: the file changed on disk since. `error` has
  its etag now, to pass to "file.write" with the save to write over it.
- When Code Foundry restarts, the view keeps its text and the new one holds nothing: no dot on
  the tab, and no question before a close, until the view hands in again. That hand-in names an
  etag the new one never gave, and is taken over the file the text was typed over. `unsaved` in
  "file.stat" turns false then over the same version of the file: the watch above hands in at
  once. After a save, here or in another tab, the file has another etag, and the watch holds
  back: a view that nobody typed in hands nothing in. The save hands in first all the same.

### With `@cf/view`

`useUnsavedText` does all of the above for a React page, and `Code` with its `edit` is the
editor: the app's own, in place, with the reader's line where it was. It does one thing more: from
a keystroke until Code Foundry holds the text, the tab counts the text as the page's alone, and a
close or anything else that would drop the page has the text handed in at once before it asks.
So a close right after typing asks Save, Discard or Keep editing, as the app's editor does.

```jsx
function Editor({ path }) {
  const target = useMemo(() => ({ path }), [path])
  const text = useUnsavedText(target, useFile(target))
  const { save } = text
  // ⌘S in the page, and File ▸ Save and the palette's Save File while its tab is in front.
  useEffect(() => cfView.onSave?.(() => { void save() }), [save])
  if (text.loading) return null
  return <Code name={path} text={text.text} edit={text.edit} />
}
```

- `unsaved` is true while the document is not the file as it was where the user began: the tab
  has its dot then. `behind` while another tab or window of the file has newer text: show it
  with `takeNewer()`, or put this one over it with `keepMine()`. `conflict` is "changed" or
  "deleted" while the file moved on since; a save answers so until `overwrite()` or
  `discard()`. `failure` says why the last hand-in, save or discard did not go through.
- An edit starts only on the whole file as text: not on the part of a larger file that
  `useFile` read, a binary file, or one that is not UTF-8, whose � a save would write over it.
  With nothing typed, `edit` is null then, and `Code` only shows the file. With text typed,
  `conflict` is "uneditable": `overwrite()` takes it, and `discard()` leaves no editor.
- `save({ tell: location.ask.id })` answers a thread's request in the tab once the save stood,
  and `save({ tell, saved: true })` when the user saved since, which writes nothing. When the
  thread could not be told, as the request had ended, the file is saved all the same, and the
  result's `untold` says why: tell the user, since the thread is still waiting.
- While `edit.revision` stays, the document is the user's, and a new `text` does not replace it.
  Another revision starts it over from `text`, with no undo: after `discard()`, `takeNewer()`, or a
  new version of a file with nothing typed in it.
- `cfView.onSave(handler)` is the page's Save. A key press in the page is what lets it write, and
  the app's menu and palette count as a click. The last handler given is the one.
- A page that the user typed in stays loaded behind other tabs while Code Foundry holds what was
  typed, so the editor comes back as it was, with its undo. A page that hands text in by itself
  does not stay.
- While what was typed is only in the page (`behind`, or a hand-in that failed), its tab has the
  dot and asks Keep editing or Discard before it closes, or before a restart or the end of its
  thread closes it. The page tells the window that there is such text, never what it is.

## Drawing code

`Code` from `@cf/view` (see [pages](pages.md)) draws a file as the app does, in the
current theme. It scrolls inside its parent, so give the parent a height. Only the rows
near the view are in the document, and a file of 30,000 lines is fine. The highlighter
loads with the first `Code`. `Code` and `Markdown` need `ui.css`, which also brings the app's
code font. The font loads when the page first shows text in it, so do not ship or name one.

```jsx
<Code name="src/queue.ts" text={text} wrap={wrap}
  marked={{ start: 28, end: 35 }} reveal={jumps}
  onSelect={lines => setSelected(lines)} />
```

`marked` tints lines, counted from 1 with both ends included. `Code` scrolls to them
each time `reveal` changes, so count up to show the same line twice. `onSelect` lets the
reader select lines by number or text. It receives `{start, end}`, or null. `onTop` gets the
line at the top when the reader's place is kept, for an Edit button to open the editor there.
Pass `language` when the path does not tell it, such as "xml" for an SVG. The app's find (⌘F)
finds in all of `text`.

A view can be [given another target](views.md#when-the-page-is-given-another-target) while
it is up, so let `name` and `text` follow the model. When the text of the same file changes,
give `Code` the new `text` and do not remount it: it shows the text at once, colors the changed
lines a moment later and keeps the lines in view where they are. When colors arrive, nothing but
color changes: the place and the selection stay. For
another target a remount, as with `key={view.instance}`, is right. `Code` keeps the place in
each file by `name`, through a reload too, under the draft key `cf.code`. `useDraft` leaves that key alone. `cfView.rememberDraft` does too, unless you name it or clear all with null.

Changes between two texts, or a patch: [`Diff`](git.md#draw-a-diff).

## Drawing a Mermaid diagram

`Mermaid` from `@cf/view` draws the text of a `.mmd` file or a fence as the app does: in the
theme's colours, which it follows, as wide as it is given up to its natural size. Mermaid
loads when a page draws its first diagram, so a page that draws none does not wait for it.

```jsx
<Mermaid text={text} onSource={() => setSource(true)} onDetails={({ name }) => setDetails(name)} />
```

- Until it is drawn it says "Drawing…". One that cannot be drawn shows the parser's message,
  and "Show source" when you pass `onSource`.
- `onDetails` gets the type's name, such as "Flowchart", at once, and a flowchart's `nodes`
  once it is drawn. Each is null where it says nothing.
- A diagram's labels are SVG text: find in the page passes over them.

## Drawing Markdown

Put `Markdown`, also from `@cf/view`, in an element with the class `cf-markdown` and it
looks as a file in the app does. Code blocks have their colours, their language and a Copy button. Tables have a
frame. A ```` ```mermaid ```` block is its diagram. Without the class you get bare elements for your own styles,
code has no colours and a Mermaid block stays its text. Set the class from the start, not later.

For a file, say which folder it is in:

```jsx
<div className="cf-markdown">
  <Markdown text={text} base={folder} onLinkError={setProblem} />
</div>
```

With `base`, a link to a file opens it as "file.open" does, at the lines of `#L28-L35`, one to
the web opens in the browser and one to a heading goes there. Images load from the disk or the
web, as wide as their HTML says. An image shows the file as it was when the document was drawn.
`onLinkError` gets why a link did not open, and "" at the next one. Headings get GitHub's
anchors as ids, after `user-content-`.

Without `base`, or to decide yourself, `resolveLink(href)` gets each address as written. Return
a function to run on a click, an address for `onLink`, or null for plain text.
`resolveImage(src)` returns the address to load, such as a `data:` URL, or null for the alt
text. Undefined leaves either to `base`, or to the default without one.
`plugins/examples/reader` in the Code Foundry repository shows all of this.

## Copying

`cf.copyText(text)` resolves to whether the text was copied. `copyText` of `@cf/view` is the same.
The system allows it only for a few seconds after a click or key press in the page, so have the
text ready.

```js
copyButton.onclick = async () => {
  note.textContent = await cf.copyText(text) ? "Copied" : "Could not copy"
}
```
