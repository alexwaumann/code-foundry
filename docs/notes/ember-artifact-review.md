# Review from an Ember result

A completed result opens **Review** in the chat. The completed task is selected
first. The picker includes completed subtasks and their IDs, since two pieces
can have the same title or worker. It never switches tasks on a board update.
The outcome stays readable even without a worker, project or diff. A final
worker report fills in a missing outcome.

The dialog belongs to the timeline. Its trigger belongs to the virtual row,
which can go away during a resize. On close, the timeline can bring that row
back and return keyboard focus. The dialog uses the existing board and thread
index. Opening it starts no worker stream, runs no command and sends no message.

## What the files represent

The board records a worker and sometimes a branch. It has no commit for the
instant the task finished. Review uses the worker's recorded checkout paths
and the projects index, with a picker for multiple checkouts. A missing
checkout or a different branch stops the comparison. A removed worker leaves
only the board outcome. Review never substitutes the resident's checkout or
turns text in an outcome into a link or a file read.

ProjectService.CompareWorktree compares the merge base to the **current
working tree**, including local edits. Without a merge base the daemon uses
HEAD or the empty tree. The revision line shows that base and the checkout.
The list can include changes by others, especially in shared checkouts, and
can be empty after a merge. Refresh reads it again. GetWorktreeCompareFile
reads the selected row against the list's resolved base SHA. Its working
side can change between reads. Leaving the file, task or dialog cancels
outstanding reads. The file list and code view are shared with the Diff tab.

## Supplying screenshots

- Update an existing tracked screenshot in the worker checkout to compare its
  Git base and working versions.
- For two new captures, add both in the same folder, for example
  `docs/home.before.png` and `docs/home.after.png`. Use the same stem and
  extension, with a lowercase `before` or `after` token separated by a dot,
  hyphen or underscore. Plain `before.png` and `after.png` also work. Both
  must be listed as added or untracked. Choosing either shows both working
  files. A modified file always compares its own two sides.
- Use PNG, JPEG, GIF, WebP or AVIF, at most 1 MiB per side. Keep captures in
  the comparison while reviewing. Ignored files, external URLs and paths
  pasted into a report do not count. The comparison API already supplies the
  binary bytes. Only the review opts in to keeping those bytes for image
  rows. Truncated or undecodable images get an explanation.

The WebKit test in `e2e/ember-review.spec.ts` captures two states of a real
card and seeds them through the mock's `POST /__mock/compare/fixture` with
an absolute mock path and base64 `base` and `working` fields. The app reads
the resulting files through the normal comparison RPCs.
