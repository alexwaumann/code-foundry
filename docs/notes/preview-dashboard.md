# Pull Requests Preview dashboard

Version 0.6 remains an optional frontend-only plugin. It uses the same
[public navigation and cache hints](../../internal/skills/files/code-foundry-plugin/reference/navigation.md)
as an editable copy. No PR view selection changes.

## Queue semantics

- A requested PR or a stale or dismissed review belongs in Needs review.
  A reviewed PR can also be authored by the viewer. Exclude all personal
  rows from Other open. Keep the original action-first ordering.
- Group other open PRs and recent merges by repository in order of the
  newest result in each group. The virtual list and keyboard use one
  flattened sequence. Headings are skipped. A capped search with a link
  contributes one final keyboard target.
- Start with the deduplicated rows. For project counts add the results
  GitHub omitted. A viewer's own merge outside the returned page may
  already be counted in the tracked project total. Subtract that overlap
  only for tracked repositories. A filter counts loaded matches only.
- The dashboard subscription re-reads the shared local snapshot after
  a poll even without a content change. Use the older successful time
  when both lists have one. Keep cached rows alongside failed refreshes
  or lost authentication. A disabled dashboard hides its rows.
- The new `pr.search.open` grant requires renewed consent. Resolve only
  the current open or merged project query in the daemon. No page URL
  crosses the command boundary. A window opens the returned GitHub
  search only for a live interactive request.
- A live dashboard watch plus `pr.detail` allows an optional cache hint.
  The shell indexes keys from actual responses, drops them on disconnect
  and rejects unrelated targets. Use the existing dwell, budget and
  failure backoff. A capture cannot warm details.

## Comparison and verification

The plugin retains search, repository and action filters, compact rows
and paired bars. Compared with the original tables and line plots, this
uses a shared readout, a hatched current month and keyboard selection.
Select a group again or clear filters to restore all five sections.
Narrow panes hide summary subtitles and row check and change counts.
PR details and the full GitHub searches remain accessible.

Use the same scratch macOS app for both views. Check the two newest
month labels, move one month with the keyboard while the pointer is
still, filter by PR number and press Down then Enter. Return to the
queue and check that the filter persists. Exercise empty, disabled,
failed, disconnected and capped snapshots. With 1,000 project rows,
End then Home should prefetch the last and first targets without
warming the row that scrolled beneath the pointer. Test both themes
at 320 and 840 CSS pixels. Test external launches with a recording
opener and the daemon's authorization tests.

These are functional checks. A detail prefetch and the subsequent
subscription can each read the local service. Measure local reads
separately from calls to GitHub. Compare the two views with matched
fixtures and cache states before making any replacement decision.
