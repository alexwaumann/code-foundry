# A question

{{cf.provenance}}

`ask({ title, text, buttons })` of `@cf/view` asks the user in the app's own dialog, as the plugin's backend
can too with `pluginsdk.Ask` (`host-api.md`): the same options and the same result. It resolves with
`{ status: "resolved", data: { button } }`, the id of the one pressed, or `{ status: "cancelled", reason }`,
which is no error: `reason` says how the user closed it (`cancel`, `close`, `escape` or `outside`, and
`aborted` when your `{ signal }` took it back). What kept the question from the user rejects with a
`DialogError` whose `code` says what: `busy` while another of your questions is open, `refused` without the
user's click, `no-window` when the window where it asked went, `invalid` for options it cannot show.

A title of one line (80 characters), a text in Markdown (2,000: no images, and a link opens only on the
user's click) and one to three buttons `{ id, label, destructive? }`: the app adds Cancel, and the last one
is the main one. A destructive one that is not the main one sits at the left, apart (Discard … Cancel,
Save). A choice among more is a list in your page, and a field is a dialog of its own (`pages.md`, Dialogs).
Besides, all optional:

- `subtitle`: a muted line under the title, one line of 120 characters.
- `notice`: `{ tone, text }`, a line above the buttons in the colour of its tone (`info`, `success`,
  `warning` or `error`), 300 characters. An error is read out at once.
- `cancelLabel`: what Cancel says when Cancel does not say what closing keeps (40 characters).
- `position`: `upper` (near the top, the usual) or `center`, for a question about what lies under it.
- `dismissOnEscape`, `dismissOnOutsideClick`: `false` keeps Escape or a click outside from closing it.
  Cancel always closes it.

```tsx
import { ask, DialogError, type DialogResult } from "@cf/view"

// From the click on Discard.
export async function discardDraft(discard: () => void, show: (error: string) => void): Promise<void> {
  let r: DialogResult<{ button: string }>
  try {
    r = await ask({
      title: "Discard the draft?",
      subtitle: "Release notes for v2.1",
      text: "The release notes are **not published** yet.",
      notice: { tone: "warning", text: "Nobody else has a copy." },
      buttons: [{ id: "discard", label: "Discard", destructive: true }],
    })
  } catch (e) {
    // It never reached the user: e.code says why.
    if (e instanceof DialogError) return show(e.message)
    throw e
  }
  // Cancelled is the user's no, with how they closed it (r.reason): nothing to show.
  if (r.status === "resolved" && r.data.button === "discard") discard()
}
```

The question waits as long as the user takes: for a window, and behind other dialogs. A question from your
page while its own `Dialog` is on top opens over that dialog at once, since the dialog waits for its answer;
the app sees that by itself. A confirmation of a step inside your own `Dialog` is usually a `DialogStep`
(the code-foundry-pages skill). Ask one at a time: a second while the first is open is `busy`. Ending the
call with `{ signal }`, or the page going, takes the question back. A button grants nothing: an action you
run after a yes still asks what it asks. Cancelled means no: do not ask again. After a close your page can
ask only after the user's next click in it.

## A pick

`picker.show` has the user pick one of your rows in the app's palette, drawn as Go to Thread lists
threads: `{ title, placeholder?, items }`, up to 500 rows `{ id, name, icon?, detail?, group?, disabled? }`.
The title is the chip before the search field; `icon` is a lucide name, as a command's; `detail` is muted
text at the right; rows of a `group` go under its heading (rows without one first); `disabled` is why
the row cannot be picked now, said beside the greyed row. The answer's `data` is a dialog's result too:
`{ status: "resolved", data: { item } }`, the id, or `{ status: "cancelled", reason }` (`escape`,
`outside`, or `close` for anything else).

```js
const r = await view.invoke("picker.show", {
  title: "Switch branch",
  placeholder: "Branch name…",
  items: [
    { id: "main", name: "main", icon: "git-branch", detail: "2 days ago", group: "Local" },
    { id: "fix", name: "fix/login", group: "Local", disabled: "Checked out elsewhere" },
  ],
})
if (r.ok && r.data.status === "resolved") switchTo(r.data.data.item)
```

A pick answers the user and never waits: your page shows it in the click's handler, your backend only
while one of its commands runs for the user (give that command a `timeoutSeconds` long enough to pick
in), else it fails with `gesture`. With no window, or the palette or a dialog open, it fails at once:
leave it, do not retry. When the call, the page or that command ends, the pick closes. Send every row
at once; there is no search of your own and no paging yet.
