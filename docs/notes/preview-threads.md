# Thread workflows in Pull Requests Preview

Version 0.4 adds five public grants for [step 7](../PLUGIN-ROADMAP.md#replacement-evidence).
Users must review the expanded permissions before enabling the new version.
A global, linked or independent page can offer these operations for a PR.
A page needs no access to thread events, the sidebar or project paths.

| Grant | What the user chooses in Code Foundry |
| --- | --- |
| `pr.thread.link` | Link the PR to an open thread tab in this space. Existing links are disabled. The link is permanent. |
| `pr.thread.ask` | Write a question in the host and ask it in a new thread. |
| `pr.thread.explain` | Start a walkthrough in a new thread. |
| `pr.thread.fix` | Start a thread to work on actionable findings. The host may create a worktree. |
| `pr.thread.task` | Send a specific task to an eligible linked thread or a new one, or open the current review. |

## Boundary

A gesture supplies the repository and PR number. Only the last operation
also accepts a task kind. The daemon validates the exact fields and live
grant, normalizes the PR target and supplies the plugin name. This first
round trip starts no work. The originating window presents a guarded
dialog. It collects the question or choice itself and rechecks the
binding, version, permissions and target before dispatch. Cancelling,
leaving the page before approval or letting the dialog expire after
90 seconds starts nothing. Once dispatched, host commands can outlive
the page. The plugin gets a completion with null data or a generic
failure. It never receives the question, thread IDs or worktree.

Readiness tasks use the existing host detail resource, viewer, readiness
and routing rules. The host checks the row again and offers the same
destinations as the original PR view. The agent can fix failing checks,
address requested changes or unresolved conversations, resolve conflicts
or update a branch that is behind. These tasks ask the agent to push.
The conversations task also asks it to reply and resolve addressed
conversations on GitHub. A requested or stale review is read-only.
Opening a current review sends no task.

## Differences to evaluate

The preview groups these actions under **Threads** and beside readiness
rows. The host dialog adds a confirmation step even when there is just
one destination. The original can start a task directly. The preview
shows thread names, review routing and clone hints only inside the host
dialog. Ask uses the host composer with dictation and Enter to send.
If dispatch fails, the dialog retains the question and rechecks the grant
on retry. Dismissal, expiry or losing the grant clears the question.

## Verification

Exercise the five dialogs on a standalone PR and as a preferred view,
including a space with no thread tabs and a review that would clone a
repository. Cancel before dispatch on real installations. Use mocked
services to check successful sends and manual links, a changed or revoked
grant, a disappearing destination, duplicate clicks, reopening a current
review and timeout. Check both themes at 320 and 840 CSS pixels.
