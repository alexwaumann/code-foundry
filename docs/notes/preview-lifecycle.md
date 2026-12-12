# Merge readiness and lifecycle in Pull Requests Preview

Version 0.3 adds the next part of [step 7](../PLUGIN-ROADMAP.md#replacement-evidence).
The plugin is still optional. Review the additional grants under Settings →
Plugins after upgrading. The dashboard and detail providers remain independent.

## What the page does

The status row uses the viewer and PR detail watches already open for
feedback. Expand it to see checks, workflow approvals, reviews, unresolved
conversations, conflicts, outdated branches and branch protection. GitHub's
merge state determines whether optional failures are advisory. Use the
existing GitHub button to inspect a workflow that needs approval.

| Situation | Available actions |
| --- | --- |
| Draft | The author or a writer can mark it ready. |
| Open | The author or a writer can convert to draft. GitHub reports close permission separately. |
| Ready | A writer can choose an allowed merge method. The host confirms the merge. |
| Blocked or behind | Writers can set up auto-merge when the repository allows it and there are no conflicts. The host confirms the request. |
| Auto-merge enabled | A writer can cancel it. The app sends no method or commit when turning it off. |
| Closed | Reopen requires GitHub's separate reopen permission. |
| Merged | A writer can ask the host to create a revert PR and open it from the result. |

A stale, partial or refreshing detail or missing login disables writes.
The dialog remembers the PR snapshot that opened it. If a refresh changes
the head, base, permission, operation or method, the user must review
the new state. The command carries the original full head SHA. The host
checks the live grant and [confirmation](plugin-page-actions.md), and
GitHub checks the expected head. The base comparison is local to the
open dialog. Only the head has a server-side expectation.

## Public action outcomes

A successfully completed merge command can report that GitHub accepted
a request without merging yet. The plugin reads `merged` and
`branchDeleted` and displays the command's message, including reasons a
branch was kept. The status continues to follow the host detail. A
successful revert can supply the new PR number in the same repository.
The implementation projects only these fields, so a new field in a command
response cannot silently expand a page's access. Older hosts can return
null. Never replay a write on missing data. Opening the new PR needs a
separate navigation grant and a fresh gesture.

## Differences to evaluate

- The original can offer merge while GitHub computes readiness. The
  preview waits for a known mergeable state before offering an immediate
  merge. Refresh after a push if the status has not settled.
- The original preselects deletion when allowed. Deleting the remote
  branch is opt-in here. The preview also requires a known default
  branch. Neither path deletes a local branch or worktree.
- The last successful method is a preference for this PR. The original
  remembers a repository-wide choice. Page preferences currently follow
  the page context.
- Merge options precede the host confirmation. Revert opens a new PR on
  GitHub, then offers an explicit link in the preview. The original
  navigates automatically. Workflow approvals still use the PR's GitHub
  page. Direct links to individual checks remain a follow-up.

## Verification

The plugin tests cover permissions, method selection, protected branches,
commit changes, workflow approvals, advisory failures and pending states.
Daemon tests verify the projected fields, including omitted false values,
and approval binding. In an isolated macOS app use a recording GitHub
service for all writes. Test cancellation, rejection, a new head arriving
with options open, and both branch choices. Check the method and full
SHA in recorded requests. Exercise ready and draft, close and reopen,
both auto-merge directions, merge and opening the revert PR. Inspect
dark and light modes and 320 and 840 pixel captures. These checks do
not replace the comparative benchmark.
