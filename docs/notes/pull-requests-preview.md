# Pull Requests Preview

[Pull Requests Preview](../../plugins/bundled/pull-requests-preview) is the
first built-in package. It has no executable or private imports. It starts
disabled, and enabling it leaves both existing PR views selected.

## Try the preview

1. Enable **Pull Requests Preview** under Settings → Plugins. Read the grants.
   Version 0.2 adds [review and comment permissions](preview-reviews.md)
   and 0.3 adds [lifecycle actions](preview-lifecycle.md). Version 0.4 adds
   [thread and agent workflows](preview-threads.md). Version 0.5 adds
   [patch and file access](preview-files.md). Version 0.6 adds
   [project search navigation](preview-dashboard.md). Version 0.7 adds
   [detail links and branch copy](preview-detail-links.md). Each expansion
   needs fresh consent if you previously enabled the plugin.
2. Use **Show Pull Requests Preview** in the palette. A click in the standalone
   queue opens its own Review tab through `surface.open`. **Open in app**
   invokes `pr.show` for the normal PR tab.
3. Optionally select either or both [default views](plugin-view-defaults.md).
   When `snapshot.inHostTab` is true, the queue uses `pr.show`, which honors
   the user's separate choice for individual reviews. Use **Original** to
   compare views in one host tab, or reset either setting.
4. Choose **Create editable copy** to try a variation. TypeScript packages
   receive public SDK declarations and development dependencies just like
   new plugins. An independent identity receives no grants from the original.

## What this version covers

| Area | Implementation |
| --- | --- |
| Dashboard | Shared `pr.dashboard` watch with project results. Five groups, six months of activity when available, action priority and search by text, repository and status. |
| Navigation | No thread required. Keyboard navigation keeps the destination mounted across virtual list jumps. The pane and original resource tab still belong to the host. |
| Detail | Cached `pr.detail` watch, explicit refresh, branches, status, labels, reviewers, checks, Markdown, comments, review threads and commits. Description tasks use the public `pr.checkbox` action. |
| Feedback | Separate drafts for conversation comments and formal reviews, Markdown preview, verdicts, reviewer search, user and team requests. |
| Lifecycle | Requirements, allowed methods, merge and auto-merge, remote branch options, draft and ready, close and reopen, and a link to a newly created revert PR. |
| Files | Filter changed paths and renames, inspect unified or split changes, expand verified context or open a file in the full viewer. |
| Threads | Ask, explain, fix findings, link to a thread and send readiness tasks through guarded host dialogs. |
| Window operations | Separate grants to copy a PR link or open it on GitHub. The daemon validates links and derives the branch name. The window completes the gesture. |
| SDK | Lazy Markdown with task indices from the same parser as the app. Design capture waits for the parser. Virtual lists can mount a keyboard target outside the viewport. |

## Boundaries for the next pass

The queue uses compact activity bars and filterable rows. Measure these
against the original charts and tables. Unfiltered project counts now
include hidden results. See [dashboard testing](preview-dashboard.md) for
partial results, shortcuts, refresh and remaining comparisons. Markdown
links now route through the host. Images retain their alternative text.
The diff button opens the existing file viewer.

This release is for evaluation. Follow the [parity and benchmark
plan](../PLUGIN-ROADMAP.md#replacement-evidence) before any recommendation
about replacing the existing implementation.

## Verification

The package builds with the same TypeScript declarations a copy receives.
Run `make pagelib` after SDK edits, then `bash scripts/bundled-plugins.sh
--write` after TypeScript edits. The frontend check compiles a temporary
copy and compares the emitted modules with the embedded assets.

Exercise both standalone and selected views in a scratch macOS app.
Compare dashboard groups using a fixed sample, and inspect a live public PR,
switch to Activity, open its diff and return to the tab. Use a recording
GitHub service for checkbox tests. Check the exact Markdown text, index
zero, desired state and the target. Run design checks at 320 and 840 CSS
pixels in both themes, including a description that loads Markdown.
