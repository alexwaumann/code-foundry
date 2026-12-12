# Interactive plugin actions

A frontend-only page can ask the host to refresh a pull request, edit a
description task, change reviewers, review, comment, change draft or open
state, merge, control auto-merge or open a revert. See the
[author guide](../../internal/skills/files/code-foundry-plugin/reference/pages.md#acting-on-a-pull-request)
for exact grants and payloads. No plugin gets these permissions by default.

## Who confirms

A document can name a granted command and send scalar JSON arguments from
a user gesture. The shell supplies the live instance, binding and version.
It keeps confirmation fields out of both the document's request and reply.
The daemon validates the installation and command, supplies any linked
thread and enters the command registry with the plugin as caller.

If the registry asks a question, the daemon returns the prompt and a random
single-use ID to the initiating shell. The app shows its existing guarded
dialog with the plugin name and Cancel focused. It queues behind any open
prompt. The app passes the answer back with the original request. The
daemon checks the current page and grant again and consumes an approval
only for the same revision, command and normalized arguments. Bind arguments
stay in the daemon. Multi-stage commands are outside this contract.

The page gets the command's message and exit code or a failure. Declining,
aborting and timing out are distinct outcomes. An unmount withdraws that
document's question. The dialog has 90 seconds and the daemon discards
unanswered IDs after two minutes or when the page is replaced. Identical
in-flight actions share an exclusion check. The app never resubmits a
mutation automatically. A lost reply or cancellation after dispatch can
leave a completed change. Reconcile with a granted read before retrying.

An executable or a headless `plugin act --invoke` can still ask for a GUI
handoff. Its `asked` result only means the request was delivered. Neither
can provide an interactive page's answer.

## Pull request details

The registry receives the same commands as the app. PR numbers are positive.
Task indexes start at zero. The store compares the supplied source text
with the latest description before editing it. Merge and enabling auto-merge
require the full SHA the user saw. The GitHub service refuses a changed
head. The bridge filters the command's underlying JSON. A completed
merge request can return only `merged` and `branchDeleted` booleans.
A revert can return only the new PR's `number`. Treat missing data as
unknown, including with older hosts. Use a separate read grant to access
the updated PR. See the [lifecycle controls](preview-lifecycle.md). The 8 KiB
argument limit excludes the body of a review or comment. Those two actions
can use up to 392 KiB total for JSON escaping and 65,536 characters of
trimmed Markdown. See [the review workflow](preview-reviews.md).

## Checks

The command tests use a recording GitHub backend, including the first
checkbox, changed arguments, stale views, simultaneous answers and a
rejected merge. Exercise the shell on an isolated home with a test page.
Try invoking on load, decline a revert prompt for a synthetic target, abort
another prompt and refresh an existing PR. Confirm that only the refresh
completes. No GitHub writes are needed for this check.
