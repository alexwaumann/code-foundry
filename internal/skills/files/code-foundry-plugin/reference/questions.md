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
