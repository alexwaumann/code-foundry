# Live events in HTML artifacts

Use `cfView.on(source, listener, onError)` in a [verified HTML artifact](artifact-requests.md).
Request access separately. Registering a listener never opens a prompt.
One batch can cover every source a dashboard needs.

```html
<!-- cf:artifact -->
<!doctype html>
<title>Thread count</title>
<p id="count">Open in a Code Foundry tab to see activity.</p>
<script type="module">
  const view = window.cfView
  if (view?.permissions) {
    const count = document.querySelector("#count")
    const result = await view.permissions.request(["threads.read"])
    if (result.ok) {
      const ids = new Set()
      const stop = view.on("threads", ({ event: { threadList } }) => {
        if (threadList.snapshot) {
          ids.clear()
          for (const t of threadList.snapshot.threads ?? []) ids.add(t.id)
        }
        if (threadList.updated) ids.add(threadList.updated.id)
        if (threadList.removedId) ids.delete(threadList.removedId)
        count.textContent = `Threads ${ids.size}`
      }, failure => {
        ids.clear()
        count.textContent = failure.revoked ? "Check Permissions for thread access" : failure.error
      })
      window.addEventListener("pagehide", stop, { once: true })
    } else {
      count.textContent = result.error
    }
  }
</script>
```

A successful request can include a denial. This example keeps its listener
registered so a later approval in **Permissions** starts the feed. Only
approved sources deliver data. The optional third callback receives
`{ error, revoked? }`. Clear cached data there. The host can't retract
data the document already received. The SDK clears the backing data for
`useThreads()` and `useThread(id)` when the thread list stream fails.

## What arrives

Listeners receive `{ source, snapshot, event }`. The table names the property
inside `event`. Fields with default values and empty lists can be absent.
The [field list](../../internal/api/artifact_event_fields.go) defines the
exact projection for each variant and generates the mock daemon's catalog.

| Group | Source | Property | Contents |
| --- | --- | --- | --- |
| `threads.read` | `threads` | `threadList` | Thread summaries, updates and removed IDs |
| `threads.read` | `thread` | `thread` | Pending request IDs, tool names and question flags |
| `projects.read` | `project` | `project` | Projects, worktree metadata and change signals |
| `projects.read` | `workspace` | `workspace` | Workspaces and member project IDs |
| `projects.read` | `gitops` | `gitops` | Operation state, branch, worktree and timing |
| `projects.read` | `action` | `action` | Action metadata and run status |
| `pr.read` | `gh` | `gh` | Refresh times, affected repositories, branches and PRs, change kinds |
| `app.read` | `settings` | `settings` | Revision and pending restart keys |
| `app.read` | `update` | `update` | Version and update status |
| `app.read` | `plugin` | `plugin` | Package status and installation progress |

Use [PR resources](artifact-resources.md) for the PR data itself. Events
omit conversation transcripts, command text and output, plugin configuration
and settings values.

## Lifetime

The first listener starts one stream per source per document. Additional
listeners share subsequent events. Call the returned function to unsubscribe.
Removing the last listener or closing the document stops that stream.
The ten sources are separate from the limit of 16 resource watches.
Each event is limited to 2 MiB of JSON. An oversized event ends the stream.

The daemon joins before collecting current state. A source can send several
snapshot messages, then live changes. Reconnects and queue overflow use fresh
snapshots. Replace the corresponding state on each snapshot. The daemon
checks the document and grant before delivering data. Revoking a group
stops its streams in every open copy. Reapproval starts fresh snapshots
without replaying missed changes. Request [Keep active while open](active-artifact-tabs.md)
to keep a hidden tab subscribed beyond the ordinary 15-second grace period.
