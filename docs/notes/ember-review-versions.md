# Ember review versions

Each explicit completion saves a new local version for that task. This includes
adding a done task, setting its state to done, repeating `ember task done` and
closing a reopened task. The task's update time is a whole millisecond and moves
forward even when the clock stalls. Chat decisions continue to use
`taskId@updatedAtMs`. Version numbers start at 1 and increase independently per
task. The board, request links and existing decisions need no migration.

## Revising a result

Use `code-foundry ember task versions <id>` for the saved outcomes and receipts,
newest first. For a request for changes, `code-foundry ember task revise <receipt>`
checks the receipt against the current done task before reopening it. It clears
the outcome, keeps the worker and request, and sends nothing. Send the feedback to
that worker, verify the work and mark the same task done again. Only the user
and Ember can run these two commands. An older receipt cannot reopen a newer
result. Approval and comments stay in chat.

## Capture and limits

Completion commits the board first. While saving the review, the daemon keeps
processing worker events. It uses only the recorded primary worker checkout,
checks its current Git branch before and after capture, and flags extra
checkouts. The comparison uses the same guarded project reads as the Diff tab,
including the merge base, HEAD or empty tree fallback, renamed paths, nonignored
untracked files and 1 MiB per side. File reads pin the list's base SHA. A
concurrent edit in a shared checkout can affect capture. The saved working tree
represents the files read during completion, with no claim of exclusive authorship.

The normal list cap is 10,000 files. The daemon attempts up to 128 file reads
and saves up to 8 MiB of contents per version, with a five second Git deadline.
It tries PNG, JPEG, GIF, WebP and AVIF first. Truncated images and other binaries
have no preview bytes. A partial capture keeps its list and warns in the summary.
Missing workers, branch mismatches and failed comparisons leave an outcome and
an explanation. An edit to an already completed task without explicitly marking
it done again gets a new receipt with a summary only. It cannot reconstruct files
at the earlier completion.

The private archive at `residents/ember/versions.sqlite` (0600) is independent
of the board database. It retains 20 summaries per task and 128 MiB of encoded
comparisons and file data across tasks, plus SQLite overhead. Old files expire
first and the remaining summaries say so. An archive failure leaves completion
intact and is reported on lookup. Capture never retries against later edits.

## Reading and testing

EmberService.ListVersions returns summaries only. GetVersion and GetVersionFile
read the saved comparison and exact listed path, even after the worker or checkout
is gone. Paths are database keys. Neither call accepts a checkout or revision
override. A missing file fails explicitly. An empty list is normal for a legacy
task. A client showing the live comparison for a legacy task must identify it as
live. Match a result by its receipt before presenting a saved version as current.

After resetting the mock, `mockPost("ember?enabled=true&versions=2")` completes
`t-1a2b3c4d` twice, with distinct Markdown and PNG comparisons. To supply your own,
use `mockPost("ember?enabled=true")` and POST to `/__mock/compare/fixture` with
an absolute mock path and base64 `base` and `working` before each
`ember.task.done`. The original release notes scenario stays legacy if first
completed before any comparison fixture, so the existing WebKit test can still
take its second screenshot after completion.
