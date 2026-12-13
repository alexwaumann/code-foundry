# Reading application data from HTML artifacts

A [self-contained HTML artifact](artifact-requests.md) can request several
groups together, use any that are approved and stay open while the user
changes their answers. Each operation below uses `cfView.read` and returns
a snapshot. For live data, see [PR resources](artifact-resources.md)
and [event subscriptions](artifact-events.md).

| Read | Group | Arguments | Data |
| --- | --- | --- | --- |
| `thread.list` | `threads.read` | Optional `archived`, `status`, `state`, `project`, `workspace`, `label` and positive `limit` | `threads` with SDK thread summaries |
| `thread.get` | `threads.read` | `{ id: thread.id }` | One thread summary |
| `project.list` | `projects.read` | None | `projects` with ID, name, path and GitHub slug |
| `workspace.list` | `projects.read` | None | `workspaces` with ID, name, member project IDs and root path |
| `pr.checks` | `pr.read` | `{ "repo-slug": "owner/repo", number: 7 }` | The PR head and its check results |

An empty list can omit its field. The [public SDK types](../../gui/frontend/src/pagelib/view.ts)
describe filters and response fields. An artifact has no implicit thread.
Moving it between panes never changes its target. Linked plugin pages still
call `thread.get` without an ID and can omit the target for `pr.checks`.

## Example

This dashboard handles each group independently. Its permission listener
clears the old counts and cancels work before fetching fresh values. The
abort signal is optional.

```html
<!-- cf:artifact -->
<!doctype html>
<title>Activity</title>
<p id="counts">Open in a Code Foundry tab to see activity.</p>
<script type="module">
  const view = window.cfView
  if (view?.permissions) {
    const counts = document.querySelector("#counts")
    const groups = ["threads.read", "projects.read"]
    let pending
    async function show(decisions) {
      pending?.abort()
      pending = new AbortController()
      const { signal } = pending
      counts.textContent = "Checking activity…"
      const [threads, projects] = await Promise.all([
        decisions["threads.read"] === "allow" && view.read("thread.list", { status: "busy" }, signal),
        decisions["projects.read"] === "allow" && view.read("project.list", {}, signal)
      ])
      if (signal.aborted) return
      const busy = threads?.ok ? threads.data.threads?.length ?? 0 : "Unavailable"
      const total = projects?.ok ? projects.data.projects?.length ?? 0 : "Unavailable"
      counts.textContent = `Busy threads ${busy} · Projects ${total}`
    }
    const answer = await view.permissions.request(groups)
    if (answer.ok) {
      view.permissions.subscribe(show)
      await show(answer.data)
    } else {
      counts.textContent = answer.error
    }
  }
</script>
```

## Host behavior

The daemon maps an exact SDK operation to its capability before registry
lookup. It verifies the artifact and current decision before starting and
before delivery. Read-only registry commands run with page origin and
explicit arguments. The host returns fresh SDK records so CLI messages,
session identifiers, remotes and workspace instructions stay out of the
response. Each read shares the 8 KiB argument, 2 MiB response and 15 second
limits of PR reads. These operations cannot be watched or used to run writes.

Revoking one grant cancels only that group's calls. A later grant never
replays a one-time read. The page can issue another read on a permission
change. The host cannot retract data the page has already received.

For a native check, open the same artifact in a tab and an expanded thread
view on a scratch home. Include a PR viewer watch and request all three
groups together. Change each decision from the CLI. Both views must lose
only the corresponding access. Only changing `pr.read` should interrupt
the PR subscription.
