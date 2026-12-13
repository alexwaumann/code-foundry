# Opening pull requests from HTML artifacts

A [verified SDK artifact](artifact-requests.md) can open a pull request,
show its diff or ask the user to choose a thread. The commands work in
file tabs and expanded thread pages. Each call requires a fresh click or
key press. Request access before the user clicks.

```html
<!-- cf:artifact -->
<!doctype html>
<title>Review a pull request</title>
<button disabled id="diff">View diff</button>
<button disabled id="ask">Ask about this PR</button>
<p role="status">Open in Code Foundry to review.</p>
<script type="module">
  const view = window.cfView
  const pr = { repo: "alexwaumann/code-foundry", number: 1152 }
  const diff = document.querySelector("#diff")
  const ask = document.querySelector("#ask")
  const status = document.querySelector("[role=status]")
  if (view?.permissions) {
    function update(grants) {
      diff.disabled = grants["pr.read"] !== "allow"
      ask.disabled = grants["pr.tasks"] !== "allow"
      status.textContent = diff.disabled || ask.disabled
        ? "Review disabled actions in Permissions." : ""
    }
    async function run(command) {
      const result = await view.invoke(command, pr)
      status.textContent = result.ok ? "" : result.error
    }
    diff.onclick = () => run("pr.diff.show")
    ask.onclick = () => run("pr.thread.ask")
    const result = await view.permissions.request(["pr.read", "pr.tasks"])
    if (result.ok) {
      view.permissions.subscribe(update)
      update(result.data)
    } else {
      status.textContent = result.error
    }
  }
</script>
```

## Choosing a command

Pass `repo` and a positive integer `number` for every command except
`pr.search.open`. Each group works independently.

| Group | Commands | Host behavior |
| --- | --- | --- |
| `pr.read` | `pr.show`, `pr.diff.show` | Focus or open a PR or diff tab. The diff accepts an optional repository-relative `path`. |
| `pr.read` | `pr.github.open`, `pr.link.copy` | Open or copy the canonical GitHub PR link. |
| `pr.read` | `pr.search.open` | Pass only `kind` set to `open` or `merged`. Open the host's project search. |
| `pr.read` | `pr.branch.copy` | Copy the branch name if the supplied `headSha` still matches the current PR. |
| `pr.read` | `pr.link.open` | Open a supplied `url` found in the current PR details. The host confirms links outside the GitHub origin and checks them again before opening. |
| `pr.tasks` | `pr.thread.link`, `pr.thread.ask`, `pr.thread.explain`, `pr.thread.fix` | Let the user choose the destination and review the action in Code Foundry. |
| `pr.tasks` | `pr.thread.task` | Choose a task with `kind` set to `checks`, `review`, `conversations`, `conflicts`, `behind` or `review-request`. |

The chooser works without thread read access. A document cannot supply
the user's question, a thread ID or a destination pane. A newly opened
PR tab has no implicit link to the thread that generated the artifact.
Tab commands return only `existing` and `focused`. Other successful
commands return `null`. The host keeps confirmation IDs, the user's
choice and clipboard contents private.

The daemon holds the original call while the chooser is visible. Closing
the document or revoking access withdraws a pending question. Granting
access again requires a fresh gesture. A lost response never replays a
tab open or a thread operation.

## Native verification

In a scratch home, try the example from a full tab and an expanded
thread page. Open the PR and its diff. Leave a question open and revoke
`pr.tasks` from another client. The question should disappear. Allow
only `pr.tasks`, use `pr.thread.link` to link a scratch thread, and verify
that the document sees only success. Cancel a question and check for
`reason: "declined"`. A timer firing without native input must fail.
