# Pull request facts that were not true

Three places said something about a pull request that GitHub does not.

## Checks: counted, and "no checks"

`pr checks` printed "no checks" while its `--json` had `pending: 1` and no `items`, for up to a
poll after a pull request was opened. A poll asks for the fingerprints first and then reads the
pull requests that need it, such as a new one whose mergeability GitHub is still computing. A
check that starts between the two is in the second answer only. `fetchDetails` put that answer
into the record and did not compare the cached details with it, so they counted as current:
the record's new counts beside the copy's old rows. It goes through `learn` now, as the
fingerprints do. The detail had the same gap and is fixed by the same line.

The counts may still be newer than the rows, when GitHub cannot be reached. So the text prints the
counts (`pending: 1 pending, 2 passed`) above the rows, and "(not listed yet)" without any.
"no checks" is only said when nothing is counted either.

## A review of one's own pull request

GitHub takes a comment review from a pull request's author and counts it in `reviews`, but
`latestReviews` never has the author. The store added them after its own write, to the detail's
reviewers and to the record, and the dashboard's status follows from those. `reviewerOf`
(`pr_review.go`) says who becomes a reviewer. The fake GitHub and the mock daemon do as GitHub does.

## Merged in the last 7 days

GitHub returns the first 50 of the viewer's merges with the count of all. Both dashboards counted
the rows.

- "involving you" is GitHub's count (`recentlyMergedTotal`).
- A merge that only the project list has is the viewer's if they wrote it: it is one of those
  that their own search counted and did not return.
- When both lists are cut, what neither returned may be the same pull requests, and nobody
  knows. They are counted once, so the sum may be too low. One that the viewer only reviewed, is
  in the project list and was cut from their own is counted as "more" as well as "involving you".
- The last line says "Showing 50 of 163". It links to GitHub only when the project list is the
  one cut: no search there has the union, and the viewer's own search has no URL in the API.
