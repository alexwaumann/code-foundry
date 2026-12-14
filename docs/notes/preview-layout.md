# Pull Requests Preview 0.9.1

The plugin follows the visual hierarchy of the original dashboard and PR
tab. It remains an editable package built against the public SDK. It
requests the same four capability groups. The host retains the provider
switch and its confirmation dialogs. Neither default view changes.

- On the dashboard, six-month lines and five summary cards lead into
  compact tables. A single width measurement supplies both the headings
  and the virtualized rows. Each section drops its least important
  columns first. Search and extra filters open from the magnifier or `/`.
- The PR header uses a state tint, repository, title, branch pair and
  action row. The menu holds thread actions, Comment, links, Refresh,
  draft conversion and close. Method selection updates the repository
  preference. Merge still opens a dialog bound to the original head.
- Overview puts check runs, approvals and merge requirements before the
  description. The metadata column wraps above the body in narrow panes.
  Only verified images are available, so some avatars use initials.
  Activity keeps its own order, counts and event rail. Files remains
  available beside the two original tabs.

Compare both providers on the same data in light and dark. Exercise the
review, comment, reviewer and merge dialogs without submitting anything.
Check filter focus, table headings, narrow panes, loading a file and
returning to Overview. The plugin tests cover column selection, scale,
badges and mixed workflow states.
