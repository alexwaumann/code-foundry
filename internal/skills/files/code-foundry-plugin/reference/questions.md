# A question

{{cf.provenance}}

`view.invoke("dialog.show", { title, text, buttons })` asks the user in the app's own dialog, as the plugin's
backend can too (`host-api.md`). The answer's `data` is `{ button }`, the id of the one pressed, or
`{ closed: true }`, which is no error. A title of one line (80 characters), a text in Markdown (2,000: no
images, and a link opens only on the user's click) and one to three buttons `{ id, label, destructive? }`:
the app adds Cancel, and the last one is the main one. A choice among more is a list in your page.

```js
const r = await view.invoke("dialog.show", {
  title: "Discard the draft?",
  text: "The release notes for **v2.1** are not published yet.",
  buttons: [{ id: "discard", label: "Discard", destructive: true }],
})
if (r.ok && r.data.button === "discard") discardDraft()
```

The question waits as long as the user takes: for a window, and behind other dialogs, your own `Dialog`
too. Ask one at a time: a second while the first is open is `too-many`. Ending the call with
`{ signal }`, or the page going, takes the question back. A button grants nothing: an action you run after
a yes still asks what it asks. Inside your own `Dialog` a confirmation is a `DialogStep` (the
code-foundry-pages skill), not a question, which would wait for that dialog to close. Closed means no:
do not ask again. After a close your page can ask only after the user's next click in it.

## A pick

`picker.show` has the user pick one of your rows in the app's palette, drawn as Go to Thread lists
threads: `{ title, placeholder?, items }`, up to 500 rows `{ id, name, icon?, detail?, group?, disabled? }`.
The title is the chip before the search field; `icon` is a lucide name, as a command's; `detail` is muted
text at the right; rows of a `group` go under its heading (rows without one first); `disabled` is why
the row cannot be picked now, said beside the greyed row. The answer's `data` is `{ item }`, the id, or
`{ closed: true }`.

```js
const r = await view.invoke("picker.show", {
  title: "Switch branch",
  placeholder: "Branch name…",
  items: [
    { id: "main", name: "main", icon: "git-branch", detail: "2 days ago", group: "Local" },
    { id: "fix", name: "fix/login", group: "Local", disabled: "Checked out elsewhere" },
  ],
})
if (r.ok && r.data.item) switchTo(r.data.item)
```

A pick answers the user and never waits: your page shows it in the click's handler, your backend only
while one of its commands runs for the user (give that command a `timeoutSeconds` long enough to pick
in), else it fails with `gesture`. With no window, or the palette or a dialog open, it fails at once:
leave it, do not retry. When the call, the page or that command ends, the pick closes. Send every row
at once; there is no search of your own and no paging yet.
