# Reading PRs in an HTML artifact

A [verified HTML artifact](artifact-requests.md) in a file tab or expanded
thread page can use the same PR data as a plugin. Ask for `pr.read` once.
Code Foundry remembers the decision. Reading or watching never opens a prompt.

```html
<!-- cf:artifact -->
<!doctype html>
<title>GitHub account</title>
<p id="status">Open this page in Code Foundry to see your GitHub account.</p>
<script type="module">
  const view = window.cfView
  if (view?.permissions) {
    const status = document.querySelector("#status")
    const answer = await view.permissions.request(["pr.read"])
    if (!answer.ok) {
      status.textContent = answer.error
    } else {
      // A denied subscription receives a revoked result and waits for a grant.
      const stop = view.watch("pr.viewer", {}, result => {
        status.textContent = result.ok
          ? result.data.authenticated ? "Signed in to GitHub" : "Sign in to GitHub"
          : result.error
      })
      window.addEventListener("pagehide", stop, { once: true })
    }
  }
</script>
```

Use `await cfView.read(name, args, signal)` for a single result. The abort
signal is optional. Use `cfView.watch(name, args, listener)` to receive the
current value and subsequent snapshots. Call its return value to unsubscribe.
The [SDK types](../../gui/frontend/src/pagelib/view.ts) describe each result.

| Resource | Arguments | Watch |
| --- | --- | --- |
| `pr.viewer` | Empty object | Yes |
| `pr.dashboard` | Optional `projects` flag | Yes |
| `pr.branch` | `repo`, `branch` | Yes |
| `pr.detail` | `repo`, `number` | Yes |
| `pr.reviewers` | `repo`, `number`, optional `query` | Yes |
| `pr.diff` | `repo`, `number`, `headSha`, then `part` and `revision` for continuations | No |
| `pr.file` | `repo`, `number`, `headSha`, `path` | No |

## Lifetime and limits

The shell supplies the canonical path, artifact ID and document ID. The
daemon checks the marker, file identity, bytes and saved grant before a
provider lookup and before delivering data, including cached snapshots.
The PR resources above require `pr.read`. [Additional one-time reads](artifact-reads.md)
have their own group checks. [Actions](artifact-actions.md) and
[navigation](artifact-navigation.md) require a native gesture. Request
[Keep active while open](active-artifact-tabs.md) separately for ongoing
reads and subscriptions in a hidden tab.

Denying access or generating a new edition cancels outstanding work.
An external file change fails the next identity check. A later approval
starts fresh subscriptions for the same open edition. It never replays
one-shot reads. Discard displayed data on `result.revoked`. The React
`useResource` hook does this automatically and can retain the last snapshot
on a temporary refresh failure. Revocation cannot erase data that author
code has already copied. Closing the view releases its subscriptions.

One mounted document can have eight pending reads. Open copies of one
edition share a limit of 16 watches. Identical authorized watches share
a producer across artifacts and plugins. The last unsubscribe drops the
cache and cancels the producer. Queries use the plugin limits of 8 KiB of
arguments and 2 MiB per response. Diff parts contain up to 1 MiB of patch
bytes. The mock's fixtures fit in the first part.

## Verification

On a scratch Mac instance, open the same artifact in a tab and an expanded
thread view. Allow once and verify a viewer read and initial snapshot in
both. Deny through the CLI while both are open, then allow again. Each view
should receive a revocation followed by a fresh snapshot without reloading.
The inline card keeps its fallback. The Go tests also cover a late provider
reply, an external edit and a shared plugin subscription.
