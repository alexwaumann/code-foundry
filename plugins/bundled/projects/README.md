# Projects

The app's Projects pages as a plugin: the index of every project and
workspace, a project's page and a workspace's page. It uses only the public
page SDK, and the packaged UI runs without a build step. It comes with the
app and starts disabled: enable it in Settings → Plugins, then choose it for
Projects under Default views.

The index lists projects and workspaces by last activity, with what their
threads are doing, the default branch's checks, the pull requests and
worktrees that need a look, and when each was last worked in. Press `/` to
filter by name, GitHub slug, branch or path. Navigate with the arrow keys or
J and K, Home and End, and press Enter to open a page. Right-click a row, or
press the ContextMenu key or Shift+F10, for its menu.

A project's page shows its checkouts (main and every worktree a thread is
on) with their threads, changes, sync state and pull request, the worktrees
without threads and why each stayed, its details and actions, and for a git
project the ignored files its searches include. The title says how old the
git state is: "fetched 3m ago" after the last fetch you asked for, or how
old a status read from the cache is; Refresh fetches and reads it again.

A workspace's page shows its projects and where new threads start, its
threads and where each runs, and the instructions and skills every thread in
it gets. Add project in a menu opens the list on the page.

In the app's Projects tab the page follows the tab, so that `project.open`
and the tab agree. In a tab of the plugin's own the page keeps its place
itself.

Run `bash scripts/bundled-plugins.sh --write` from the repository after a
change to `src`: it compiles `ui/lib` and runs the tests in `test`.
