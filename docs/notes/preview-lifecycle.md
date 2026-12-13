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
null. Never replay a write on missing data. When selected as the host PR view, a successful revert follows the
new number through a separately authorized `pr.show` for the same
repository. A manual link remains available if navigation fails or the
plugin runs in a standalone tab.

## Merge options

Both providers remember the method immediately per repository. Eligible
remote branches start checked for deletion, with the branch named in the
dialog and the host confirmation. Preview requires a known default branch.
No local branch or worktree is removed. While GitHub computes mergeability
you can prepare the options. Preview waits for a definite state before
allowing confirmation and checks the selected head again.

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
