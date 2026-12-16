# Read and watch data

{{cf.provenance}}

How a page calls the app at all, and the other reads, is in `pages.md`. The `git.*` reads are in
`git.md`, files in `files.md`.

Every page has these two calls, with the same names, arguments and results: `cfView.read` and
`cfView.watch` in a plugin's page and a self-contained file, `cf.read` and `cf.watch` there too
and in every page with `/cf/bridge.js` (the code-foundry-pages skill).

## Watching pull request data

| Read | Arguments | Data |
| --- | --- | --- |
| "pr.viewer" | `{}` | Authentication state, optional viewer, fetch time and last error. |
| "pr.dashboard" | `{}` or `{ projects: true }` | Viewer, authored and review queues, merged and reviewed PRs, activity, tracked repositories and optional project queues. |
| "pr.branch" | `{ repo, branch }` | PRs for the head branch. |
| "pr.detail" | `{ repo, number }` | Optional `detail` with PR, body, labels, checks, reviews, commits, comments and refresh state. |
| "pr.reviewers" | `{ repo, number, query? }` | Reviewer candidates. Limit the search text to 256 UTF-8 bytes. |

The dashboard includes viewer data. Detail and branch reads take any
target available to the signed-in account, even without a linked thread.
These reads share the host's
GitHub cache. Handle missing data, `lastError`, disabled dashboards and
truncated lists. A successful read can return stale data during a refresh.

```js
const stop = cfView.watch("pr.dashboard", {}, result => {
  if (!result.ok) return showError(result.error)
  renderQueue(result.data.reviewRequested)
})
// Call stop() when leaving the queue.
```

Each successful update is a complete value. Keep the last good value across
transient errors. Stop watching targets you no longer display. Each page can
watch up to 16 resources. A page open twice has that many in each of its views. For React, import `useResource` from `@cf/view`.

```tsx
function Title({ target }) {
  const { data, error, loading } = useResource("pr.detail", target)
  return <h2>{data?.detail?.pullRequest?.title ?? error ?? (loading ? "Loading…" : "No pull request")}</h2>
}
```

Pass `null` as the target to suspend the hook. Switching targets clears
the previous value. For a single lookup after mounting, use
`await view.read("pr.reviewers", { repo, number, query }, controller.signal)`.
The optional third argument is an `AbortSignal`, or `{ signal, select }`. Abort the previous
search when the input changes. Check `result.ok && !result.asked`
before reading `result.data`.

Inspect what a view may call with `code-foundry plugin surface <name> <surface> --model --json`.
To inspect a single result, run

```sh
code-foundry plugin surface my-board board --read pr.detail \
  --args '{"repo":"owner/name","number":42}' --json
```

## Select the fields you show

Every read and every watch takes `select`, a list of paths to fields. The data then has those
fields and no others, in the same shape as before:

```tsx
import { useResource } from "@cf/view"

function ReviewQueue() {
  const { data, error } = useResource("pr.dashboard", {}, [
    "reviewRequested.url", "reviewRequested.title", "reviewRequested.checks.state",
  ])
  if (!data) return <p>{error ?? "Loading…"}</p>
  return <ul>{data.reviewRequested.map(pr => <li key={pr.url}>{pr.title} {pr.checks?.state}</li>)}</ul>
}
```

A path has the names of the TypeScript declarations, separated by dots. It goes through a list
to each of its rows. One that ends at an object or a list (`"viewer"`) takes all of it. An
optional field can still be missing.

**Select what you draw in every watch that stays open.** A watch calls back when something it
selected changed, and only then. The app asks GitHub about once a minute, and "pr.dashboard" as a
whole changes each time, because its `fetchedAt` does. The list above renders again when a title,
a check or the list itself changed. Other pages may watch the same value and select other
fields: the app still reads it once for all.

```js
const stop = cfView.watch("pr.detail", target, render, { select: ["detail.pullRequest.title", "detail.checks"] })
const result = await cfView.read("thread.list", {}, { signal, select: ["threads.id", "threads.name"] })
```

In `useResource` write the list in the call, as above. The same paths are the same subscription
on every render, in any order. Other paths are another one, which starts empty.

TypeScript completes the paths, refuses one that the result does not have, and leaves only the
selected fields on `data`. Without it, a wrong path fails with the code `invalid` and its name.
`FieldPath<T>` and `Selected<T, P>` from `@cf/view` are the types, for a component that takes
such a row: `Selected<PullRequest, "url" | "title">`. Leave `select` out to get everything.
A prefetch takes none: it serves any selection.

## Why a read failed

A failed `read`, `watch` update or `useResource` value has a `code` beside `error`. Show
`error` to people and decide on `code`. Its text may change. The codes do not, but a later
app may have more: treat one you do not know as `failed`.

| `code` | Meaning | What to do |
| --- | --- | --- |
| `invalid` | The arguments cannot be right, or `select` has a path that the result does not. | Fix the call. It fails again as it is. |
| `not-found` | Nothing is there, or the account may not see it. | Show that. |
| `changed` | A pinned value, such as a head commit, is no longer current. | Read it again and start over. |
| `unavailable` | It cannot be read now: offline, signed out, rate limited, too slow, or too many calls in a second. | Keep the last good value. A watch tries again by itself, within about a minute. Make a single read again later. |
| `too-large` | The result is over the host's limit, or GitHub does not write a patch this large ("pr.diff"). | Ask for less: only what you `select` counts. For the patch, link to the pull request on GitHub. |
| `failed` | Anything else. | Show `error`. |

`code` can be missing: an older app sends none, and neither does a read you cancelled.
Only reads and watches have one. For an action use `reason`.

## Behind another tab

A read waits there until the tab is in view, with no time limit, and then runs. That is no
error. An action fails. A watch stops after some seconds and gives its value again once the tab
is back. A value given again can have the same `revision`, so in React depend on the result
object (`data`), not on its `revision`.
