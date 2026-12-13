# Thread and pull request actions in HTML artifacts

A [verified SDK artifact](artifact-requests.md) can call `cfView.invoke`
from a button or keyboard handler in a file tab or an expanded thread page.
Request the groups on startup and then wait for a gesture. The same SDK
works with plain JavaScript and React.

```html
<!-- cf:artifact -->
<!doctype html>
<title>Pin a thread</title>
<select id="threads" aria-label="Thread"></select>
<button disabled>Pin thread</button>
<p role="status">Open in a Code Foundry tab to choose a thread.</p>
<script type="module">
  const view = window.cfView
  if (view?.permissions) {
    const select = document.querySelector("#threads")
    const pin = document.querySelector("button")
    const status = document.querySelector("[role=status]")
    const groups = ["threads.read", "threads.manage"]
    let refresh
    async function load(answers) {
      refresh?.abort()
      refresh = new AbortController()
      const { signal } = refresh
      pin.disabled = true
      select.replaceChildren()
      if (groups.some(group => answers[group] !== "allow")) {
        status.textContent = "Check thread access in Permissions."
        return
      }
      const list = await view.read("thread.list", { limit: 50 }, signal)
      if (signal.aborted) return
      if (!list.ok || list.asked) {
        status.textContent = "Could not load threads."
        return
      }
      for (const t of list.data.threads ?? []) {
        select.add(new Option(t.name || t.id, t.id))
      }
      pin.disabled = !select.value
      status.textContent = select.value ? "Choose a thread to pin." : "No threads found."
    }
    pin.onclick = async () => {
      const { signal } = refresh
      pin.disabled = true
      const result = await view.invoke("thread.pin", { id: select.value, pinned: true }, signal)
      if (signal.aborted) return
      status.textContent = result.ok ? "Pinned" : result.error
      pin.disabled = !select.value
    }
    const answers = await view.permissions.request(groups)
    if (answers.ok) {
      view.permissions.subscribe(load)
      await load(answers.data)
    } else {
      status.textContent = answers.error
    }
  }
</script>
```

## Supported commands

| Saved group | Commands |
| --- | --- |
| `threads.manage` | `thread.pin`, `thread.rename`, `thread.archive` |
| `pr.read` | `pr.refresh` |
| `pr.review` | `pr.comment`, `pr.review`, `pr.review.request` |
| `pr.manage` | `pr.draft`, `pr.ready`, `pr.close`, `pr.reopen`, `pr.checkbox`, `pr.merge`, `pr.auto-merge`, `pr.revert` |

Use the [SDK argument types](../../gui/frontend/src/pagelib/view.ts).
An artifact must pass an explicit thread `id` including the `s-` prefix.
Use the ID returned by a [read](artifact-reads.md) or [event](artifact-events.md).
A linked plugin still omits the ID and uses its host target. Pin requires
a boolean `pinned`. Archive only archives. PR actions require `repo` and
a positive `number`. Supply the reviewed `headSha` and merge method when
merging or enabling auto-merge. Request read access separately to display
the underlying records. See [PR navigation and task dialogs](artifact-navigation.md)
for opening tabs, copying links and choosing a thread.

## Host behavior

- A recent native input in the visible document permits one action.
  A script, a background refresh or a permission grant alone cannot run it.
  Each document allows up to eight pending calls. The daemon also limits
  each edition to eight actions across copies and rejects duplicate pending
  calls with the same normalized arguments.
- Saved decisions and action confirmations serve different purposes.
  The registry uses the page rules, including confirmation before posting
  a comment or merging. The host shows the artifact filename and full
  command. A question over 800 characters is refused. Long reviews and
  comments can hit this limit even when their bodies fit the SDK.
- The shell waits up to 90 seconds. Only the shell receives the one-use
  confirmation ID. The original daemon call retains the arguments and any
  registry binding. Approval rechecks the file, edition and grant before
  continuing. Declining, closing or revoking access cancels a pending
  question. An action that has already run cannot be undone by cancellation.
- Success returns `data: null` except for the merge outcome or the new
  PR number after a revert. Registry logs and complete records stay in
  the host. Failure can include `revoked` or a `reason` such as `declined`.
  A lost response leaves the outcome uncertain. Check current state
  before trying again. The host never reconnects or replays a write.
