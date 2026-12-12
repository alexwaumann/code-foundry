# Parameterized plugin tabs

A plugin can have an independent dashboard, thread views and any number
of detail surfaces. The host owns the tab, focus, placement, restoration
and link to a thread. A plugin chooses the destination and its data key.

## Identity

The existing layout identity for a plugin is per space, installation,
surface and scope. UI 2 stores the canonical target in the existing
`scope` tab parameter. The layout can restore it without plugin code or
a database migration. On watch the daemon rechecks the enabled manifest,
scope, target and availability predicate. No tab parameter grants access
to data. The normal permissions still apply.

- A global tab needs no selection. A thread surface keeps one tab per
  thread. These retain their existing tab keys.
- A `pr` tab takes a repository and a positive 32-bit number. The saved
  scope is `pr:owner/name#42`. Opening it from a thread's Show shortcut
  pins the first linked PR at that moment. An explicit target works even
  if there is no thread or that PR has never been linked. Legacy surfaces
  keep their thread shortcut and existing context.
- An `item` tab takes an author-defined, case-sensitive ID, for example
  `item:Build-721`. Use 1–128 ASCII letters, digits, dots, hyphens or
  underscores starting with a letter or digit. Use a public identifier.
  The layout persists it and the title can display it.

The target is the instance's data key. A thread link governs tab placement
and lifetime. Opening an existing target again keeps its original link.
Use a separate thread surface for thread-specific data and operations.
The UI 2 model for an item or PR carries just the resource identifier.
Executable plugins receive the same fields in `SurfaceOpen.Context`.

## Navigation and deep links

Use `plugin open` to address a specific tab. The same target flags work
for `plugin surface` and `plugin act`. An explicit `--thread` links a new
targeted tab. An ambient thread never replaces an explicit target. Agent
calls retain the user's focus unless asked to bring up the tab. The existing
app intent can name a destination such as
`panel.plugin.reviews.detail?repo=owner%2Fname&number=42`. This is an
internal route. There is no new operating-system URL handler.

The frontend-only bridge exposes separately granted tab operations.
`surface.open` targets a declared surface in the same installation.
`pr.show` and `pr.diff.show` navigate to Code Foundry's existing PR and
diff tabs. The PR tab respects the [user's chosen view](plugin-view-defaults.md).
A relative file path selects a file in the native diff and
does not change tab identity. Both the CLI and page return whether a tab
already existed and whether focus was requested. The page cannot choose
a pane, a foreign installation, a thread ID or a focus override.

The interactive window also handles `pr.link.copy` and `pr.github.open`.
Both use the validated PR identity and require separate grants. The
daemon builds the link. No URL or clipboard payload comes from the page.

## Verification

The daemon tests use a layout store, serialize and restore its state,
switch spaces and check target validation, authorization and tab reuse.
The component tests cover selection changes, deep links and watch cleanup.
In an isolated macOS build a local test package opened two PRs and a build
from a queue using native input. After a full restart all four tabs and
the selected PR returned. A click opened the host PR page, and another
opened its 45-file diff. CLI inspection confirmed the same normalized
target, previous thread link and focus behavior. The package and native
input driver were test fixtures only.
