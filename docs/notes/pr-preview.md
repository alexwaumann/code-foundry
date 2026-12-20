# Pull Requests Preview: fixes from a day of real reviews (2026-12-20)

Five findings from two test runs of the plugin on real pull requests, and what was decided.

## A file without more lines, with all lines asked for

`Diff` (`@cf/view`) gave the library `loadDiffFiles` only when some file has `expand`, since the
library offers to expand lines wherever it has a loader. It passed `whole` on regardless, and the
library throws when it is asked for all lines without a loader. It now gets the loader for `whole`
too. The loader already had an answer for a file that does not say how to get its lines, which it
gives in a mixed list. The fix is in the SDK and not in the plugin: any page could do this.

## Optional checks

GitHub's `unstable` is not "a check failed". It is said of any check that is not required and does
not pass, also one that is queued or runs. `optionalChecks` (the plugin's `readiness.ts`) tells the
two apart by the checks themselves. When nothing there says what does not pass, it still warns. The
app's own merge menu had the same sentence (`components/pr/merge.ts`).

## What the last action said

The line ("Converted #22 to a draft") is kept with the tab. It shows only while the pull request is
as the action left it (`stands`). That is computed and the line is not deleted: an answer can come
before the new detail, and a line deleted then would never show.

## Closing a dialog

The host answers Cancel and Escape with `declined`, and `cancelled` only when the dialog went with
its page or `signal`. The preview, the diff viewer's Review and three examples of the plugin guide
took only the second for "no error". The answers stay as they are: they are the contract's codes,
the same for every question.

## An action whose page was left

Hiding a page ends what it waits for, and it hears `cancelled` (the contract). The window also cut
the call, though the daemon goes on with a merge once it has it. Now only the question and what the
window does itself end with the page. The call goes on, and `tellEnd` says how it ended in a toast,
as the app does for its own commands: that it failed, or the action's message, such as why a branch
was kept. It says nothing of a question that was taken back.

Not covered: a tab that is closed while its action runs. The daemon ends a call with its page, so
its answer says nothing about the merge. A trusted HTML page (`artifactResources.ts`) still ends its
calls when it is hidden, without a toast.

## Checking a plugin's page in a browser

`make drive` shows Original, as a browser has no native page port. `e2e/page-port.ts` is one, and
needs the package's own files served as well. A script for it that runs with `tsx` has to define
`__name` in the page first, or the port is silently absent.
