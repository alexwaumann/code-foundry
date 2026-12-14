# Plugin views, artifacts and Pull Requests Preview

A bundled feature must be possible to build, install, modify and run independently
using the public SDK and the same permissions available to any other author.
Distribution can be special. Access to data, actions and navigation follows
the same rules for every installation.

## Decisions and sequence

This is a plan. [Architecture](ARCHITECTURE.md#10-plugins) describes what ships.
The existing [SDK](notes/plugin-view-sdk.md), [state](notes/plugin-page-state.md),
[host commands](notes/plugin-page-host-api.md), [packaging](notes/plugin-hybrid-pages.md),
[companion terminals](notes/plugin-companion-panes.md), [inspection](notes/plugin-page-inspection.md),
[design checks](notes/plugin-authoring.md) and [large-list support](notes/plugin-view-performance.md)
are the starting point.

| Step | Deliverable | Evidence for completion |
| --- | --- | --- |
| 1 | Dedicated WebKit | Full HTML file and page tabs, expanded thread pages and custom plugin pages use dedicated views on macOS. Verify focus, typing, zoom, drag, overlays, consent, reload and recovery. |
| 2 | UI contract and migration | Declare a UI version. Separate data, actions and fallback metadata from layout. Deprecate the Go component schema. Ship working examples, author guidance, a compatibility check and migration tooling. |
| 3 | Public data and actions | Shared, typed resources, cancellable reads, subscriptions, confirmation outcomes and validated requests to an optional backend. Exercise headless parity. |
| 4 | Navigation | Parameterized tabs, stable identity, deep links, restoration, focus and explicit operations for opening related views. |
| 5 | Preinstalled packages | Ordinary plugin grants, update and removal behavior, editable copies and a user-selected default for each supported view. |
| 6 | Pull Requests Preview | Ship an opt-in frontend-only package alongside the current implementation. Start with a useful live dashboard and detail flow. |
| 7 | Close parity gaps | Test the dashboard, detail, diff, review controls and entry points against the existing workflows below. Record every remaining difference. |
| 8 | Benchmark and report | Compare both implementations in the same macOS app. **Stop for the product owner's decision before changing the default or removing the original.** |
| 9 | Other features | **Separate decision.** Even if a PR migration is approved, pause again before converting any other feature. |

Keep inline conversation cards on their existing renderer for now. Explore
different ways of presenting HTML in the conversation as a separate design
experiment. Dedicated views embedded throughout a scrolling timeline are
outside this plan. Keep host terminals and threads in companion tabs.

## Implementation record

The [UI 2 contract](notes/plugin-ui-contract.md),
[public resources](notes/plugin-resources.md),
[page actions](notes/plugin-page-actions.md),
[backend requests](notes/plugin-backend-requests.md) and
[tab navigation](notes/plugin-navigation.md) document the work through step 4.
[Bundled package lifecycle and editable copies](notes/plugin-bundles.md)
and [independent dashboard and detail defaults](notes/plugin-view-defaults.md)
complete step 5. [Pull Requests Preview](notes/pull-requests-preview.md)
is the first opt-in package (step 6). The step 7 work covers
[Reviews, comments and reviewer requests](notes/preview-reviews.md),
[merge readiness and lifecycle actions](notes/preview-lifecycle.md),
[thread links and agent workflows](notes/preview-threads.md),
[file inspection and navigation](notes/preview-files.md),
[dashboard navigation and counts](notes/preview-dashboard.md) and
[detail links and conversations](notes/preview-detail-links.md).
[Tab actions, shared controls](notes/plugin-window-controls.md) and
[window dialogs](notes/plugin-window-dialogs.md) bring the opt-in preview
closer to Original. Preinstalled views use React and the public UI library.
The public avatar service and broader subscription work remain separate.

**Paused at the step 8 decision.** The [native comparison](notes/preview-benchmark.md)
and [measurements](benchmarks/preview-0.7.csv) cover Preview 0.7. Keep
Original as the default pending the product owner's decision. The
[WebKit retention experiment](notes/preview-webview-cache.md) reduced
Preview's median PR return from 234 ms to 71 ms in a new comparison.
Original took 52 ms. Three extra PR documents added about 359 MiB of
physical footprint. Cold loads and the other usability differences remain.
Moving any other feature still needs a separate decision.

## Shared SDK and rendering roadmap

The [artifact and plugin design](notes/artifact-capabilities.md) records the
agreed experience, the shared background permission and the scope
of the future artifact library. These are plans for the public SDK.

1. Document two rendering modes and one capability model for trusted HTML
   artifacts and installed plugins. Keep page trust separate from API access.
2. Prototype loading a plugin as the main document of its dedicated WebKit
   view. Preserve the SDK, host checks, focus and input routing.
3. Compare direct rendering with the existing wrapper and iframe under
   matching conditions, including warm returns after interaction.
4. **Adopted for plugins.** The [native readiness pass](notes/direct-plugin-webkit.md)
   covers the private channel, accessibility, keyboard, input methods, recovery
   and repeat timings. The default PR provider remains a separate decision.
5. [Compatible WebKit reuse](notes/plugin-view-reuse.md) preserves the
   three shared hidden slots. A displaced view can load one more document
   from the same running frontend installation with a new binding.
6. [Plugin capability groups](notes/plugin-capabilities.md) are available
   for installations. Pull Requests Preview 0.8 and the Pulse starter use
   them. Frontend-only plugins can request [Keep active while
   open](notes/active-plugin-tabs.md) under a measured, shared budget.
   [Generated HTML identity](notes/artifact-identity.md) now distinguishes
   a verified creation from opening a file. The daemon can now
   [review a batch and remember Allow or Deny](notes/artifact-permissions.md).
   Users can review and edit saved decisions in the [Permissions
   panel](notes/artifact-permissions-panel.md). The host can now read the
   [verified HTML entry](notes/artifact-document.md) by document ID.
   [Self-contained SDK artifacts](notes/artifact-requests.md) can request
   groups in one prompt and observe changes across open views. The host
   enforces `pr.read` for [PR resources and subscriptions](notes/artifact-resources.md).
   [Thread, project, workspace and PR check reads](notes/artifact-reads.md)
   and [live events](notes/artifact-events.md) use the same SDK with
   independent grants. [Artifact actions](notes/artifact-actions.md) support
   explicit thread targets and PR commands with host confirmations.
   [PR navigation and task dialogs](notes/artifact-navigation.md) share
   the host's tab placement, links, clipboard and thread chooser with
   installed plugins. [HTML artifact tabs](notes/active-artifact-tabs.md)
   now share the **Keep active while open** budget with plugins.
7. Build on [private plugin credentials](notes/private-credentials.md).
   [UI 2 plugin pages](notes/page-credentials.md) and [verified HTML
   artifacts](notes/artifact-credentials.md) share a native editor and can
   check for their own saved keys. Plugin backends can now [request
   separate read and replacement grants](notes/credential-sharing.md).
   Both page types can now [read JSON APIs](notes/credential-services.md)
   using a token entered for one HTTPS service. Service use is separate
   from raw access.
8. [Verified generated HTML](notes/trusted-html-rendering.md) now opens
   directly in WebKit in full tabs and expanded thread pages on macOS.
   Ordinary pages keep their preview origin and relative assets. Only
   self-contained SDK documents can request artifact capabilities.
   Inline cards retain the existing renderer.
9. Arbitrary HTML stays sandboxed. [Trust this page](notes/trust-this-page.md)
   enables direct rendering of the reviewed file. Opening, linking or
   showing a file grants no access. Users can withdraw trust in Permissions.

**Prototype evidence for step 4.** In the native PR fixture, direct rendering
reduced median physical footprint from 738 to 541 MiB with one visible PR
and three hidden (four sessions per mode). Both modes met all 76 rapid
switch deadlines. After a click inside each document, median PR returns
took 35 ms with the wrapper and 32 ms direct. Dashboard returns took 32 and
35 ms respectively (20 returns per case). Faster animation callbacks before
interaction account for much of the apparent initial advantage. The prototype
kept a response-level sandbox. The readiness pass retained this boundary.

The searchable artifact library and enterprise registry policies are separate
future initiatives. Neither is required to decide how to render plugin pages.

## Author experience

- A frontend-only plugin packages a manifest and local assets. Vanilla HTML,
  CSS and JavaScript are sufficient. React, TypeScript, icons, UI components,
  bundlers and the design system are optional. Encourage consistent interfaces
  through starters, the authoring skill, accessible defaults and design checks.
  Authors control their CSS.
- Frontend-only code can persist data across visits. Add an executable for
  work that must continue independently of open tabs or integrations that
  need native code. Keep Go SDK support for backend work, commands, events
  and background tasks. A backend-only plugin needs no UI.
- Scope belongs to each surface. A plugin can have a general view, linked views
  and several different views of one resource. A thread is optional.
- Keep conversation and composition, agent orchestration, the terminal engine,
  panes and tabs, permissions, credentials, confirmations, plugin management,
  the command registry and the event infrastructure in core. Host operations
  remain authoritative. Plugins build views and workflows around them.

## Retiring the declarative Go layout

Use a separate manifest field, `uiVersion`. Keep the executable communication
`protocol`, plugin release `version`, `minHostVersion` and preference schema
independent. The [page contract](notes/plugin-ui-contract.md) is UI 2.
The host validates supported versions and the actual contract.
Changing a number alone cannot convert a legacy layout.

1. Introduce the new contract and mark the old authoring path deprecated.
   Keep legacy plugins working during migration. Declare typed actions
   independently of buttons. Preserve validation, version checks, cancellation,
   headless inspection, CLI invocation, host-owned Details, errors and Retry.
   Make forms, dynamic arguments and backend replies possible without a second
   layout. Update scaffolding and the agent skill for both authoring paths.
2. Track migration of **all four published plugins**. Verify released packages
   on the new contract, permissions, data retention and upgrade behavior.
   Keep the legacy renderer until all four have migrated. The removal gate is
   independent of the PR benchmark and is not tied to a release date.
3. At retirement, gracefully disable incompatible UI plugins, including local
   and dev installs missing the field or below the supported minimum. Leave
   backend-only plugins alone. Keep the installation and data. Check before
   starting an executable or registering its commands. Show **Plugin update
   required**, the detected version or missing field, the minimum supported
   version and an actionable explanation in Settings and the CLI. Offer an
   update when available. Otherwise link to migration instructions for an
   author or agent. Distinguish a plugin requiring a newer host. Preserve a
   user's explicit disabled choice and review changed permissions on upgrade.
4. Remove the legacy renderer, layout builders, validators and obsolete
   authoring references. Keep the version check, useful diagnostics and the
   migration guide. Test a local unversioned plugin after removal.

## What the PR audit found

The source audit covered the implementation at `26361e630` (the tree merged
in #1114). It establishes gaps, not measured performance.

| Area | Present behavior and work required |
| --- | --- |
| Data | The plugin `gh` feed gives change notifications. Its initial events cannot populate the dashboard. `pr.checks` works for a known target. An executable can force `pr.refresh`, which loses cached-first behavior. Expose viewer, dashboard, branch, detail and reviewer resources with explicit grants, stable keys, loading, freshness, partial errors and truncation. Reuse host polling, caching, watch leases and invalidation. |
| Identity | Today's PR scope resolves the first linked PR of a thread. Pass a typed repository and number independently of selection. Keep dashboard identity per space, detail and diff identities per space and case-normalized repo/number, and file selection independent of tab identity. |
| Actions | Executable pages activate fixed button keys. Editable review text and search require validated inputs. Confirmation handoff currently tells the caller that a question was asked. Return correlated completion, refusal, cancellation and failure. Recheck current head, revision and permissions in the host. Never replay a mutation on remount. |
| Scale | A standard view is capped at 256 KiB. Frontend arguments and drafts each have 8 KiB limits. The 2 MiB result limit is smaller than a 4 MiB diff. Use paged or bounded reads, file identity by commit, cancellation and appropriate draft storage. The first description task has index zero, which the current positive-integer bridge rejects. |
| Shell | Provide permissioned navigation to native PR and diff views, links and clipboard. Support keyboard reveal, shortcuts, sidebar counts, palette and composer discovery, tab icons, focus and restoration. Keep worktree creation, agent routing, destructive prompts and GitHub access in the host. |
| Distribution | Embedded starter sources are not an installation lifecycle. Give bundled packages a stable identity. Preserve consent, disablement, explicit removal and user-owned installations across upgrades. Keep editable copies independent. |

Useful starting points include the [frontend grants](../pluginsdk/frontend.go),
[bridge validation](../internal/store/plugin/frontend_call.go), [page actions](../pluginsdk/ui/page.go),
[scope resolution](../internal/store/plugin/surface.go), [GitHub resources](../gui/frontend/src/stores/gh.ts),
[dashboard](../gui/frontend/src/components/prs/PullRequestsPage.tsx),
[detail](../gui/frontend/src/components/pr/PullRequestSurface.tsx) and
[diff](../gui/frontend/src/components/diff/PrDiffView.tsx).

## A plugin anyone can fork

Expose the bundled source in Settings → Plugins. **Create editable copy**
should create an independent package with its own identity, grants and
development path. Updates must never overwrite it. Let users choose a
compatible implementation for each supported view. Retain the user's choice
across upgrades and provide a working fallback if it becomes unavailable.
Opening the same resource from different entry points must honor the same
selection. Keep Preview opt-in throughout evaluation.

The first working slice is a live needs-review and authored queue with
filters, keyboard navigation, virtualized rows, cached detail, description,
checks, reviewers and activity. Include explicit refresh, open in app,
open diff, open on GitHub, copy link and a real mutation such as the first
description checkbox. Initially the plugin can hand off review and diff to
existing host views. Identify each handoff in the results. No private store
imports, unrestricted daemon access, duplicate GitHub polling or bundled-only
permissions.

## Replacement evidence

Use the existing [dashboard](../gui/frontend/e2e/prs.spec.ts),
[detail](../gui/frontend/e2e/pr-panel.spec.ts),
[cache](../gui/frontend/e2e/pr-stale-first.spec.ts) and
[diff](../gui/frontend/e2e/pr-diff-tab.spec.ts) tests as behavioral references.
Run the same cases against both versions and distinguish verified parity,
host handoffs, missing behavior and untested risks.

- Exercise all dashboard groups, charts, filters, counts, stale/partial data,
  authentication loss, reconnects and disabled dashboards.
- Cover Overview and Activity, Markdown and links, readiness, conversations,
  reviewer search and requests, review drafts, verdicts and submission,
  task boxes, merge and auto-merge, close/reopen, draft/ready and revert.
  Test head changes, duplicate clicks, refusal, failure and cancellation.
- Verify file navigation, split/unified diff, context expansion, renames,
  binary and truncated files, linking, Ask, Explain, Fix and task routing.
- Compare restored tabs, multiple spaces, keyboard-only paths, focus, IME,
  dictation, screen-reader labels, narrow layouts, both themes and crash
  recovery. Test install, fork, grants, upgrades, disable and removal.
- Use matched fixtures, build settings, hardware, window sizes and cache
  states. Separate cold open, cached open, refresh and rapid switching.
  Report sample counts, median and tail latency, scroll frame times, memory
  including WebKit children, cleanup after repeated tab changes, request
  counts and duplicate polling. Include large queues, long timelines and
  large diffs. Clearly separate mock results from native Wails runs.
- Report regressions, usability differences and missing coverage. Matching
  or improving on real workflows and performance earns a recommendation.
  The replacement decision belongs to the product owner.

## Candidates for later evaluation

After a separate go-ahead, consider usage and activity dashboards, image
gallery, projects and workspaces, Git worktree tools, diff views, MCP
management, theme editing and file browsing. Each should justify its own
migration and expand public capabilities useful to other authors.
