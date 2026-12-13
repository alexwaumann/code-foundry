# Plugin capability groups

A plugin declares the access it needs once in its manifest. For a dashboard
that also submits reviews, the complete permission block can be this small.

```json
{
  "permissions": { "capabilities": ["pr.read", "pr.review"] }
}
```

An installation can request several independent groups. Reading PRs
includes changed files, checks, the GitHub event feed and related links.
Reviewing includes comments and reviewer requests. Managing PR state
and opening host dialogs for thread workflows each need their own group.
The dashboard above cannot merge a PR or start an agent task.

The [SDK catalog](../../pluginsdk/capabilities.go) also covers reading
threads, managing threads, reading projects, opening companion terminals
and reading application events. A UI 2 frontend-only plugin can also ask
for [Keep active while open](active-plugin-tabs.md) with `background.active`.
The authoring skill generates its table from `pluginsdk.Capabilities()`. Choose the smallest set of groups that
covers the feature. For a UI 2 frontend-only plugin, opening another of
its own surfaces is standard. The host chooses the installation and
validates the destination, parameters and gesture.

## Consent and dispatch

- Store and compare declared group names, legacy command and event lists,
  runtime and existing flags. Groups compare by identity. Old grants,
  including wildcards, cannot imply approval of a group. A new group,
  added explicit grant or change of runtime requires consent. Unknown
  groups fail validation in both packages and registry entries.
- Expand only the running manifest into exact operations. The manager
  retains the original declaration. Removing a group from the manifest
  takes its operations away even if an older consent covered them.
  Additions that introduce new authority need a new group.
- Page-only operations never become command globs or raw executable
  invocations. A linked page can open the host's terminal for its thread.
  Giving a Go plugin the companion group does not authorize arbitrary
  `terminal.new` arguments. Existing executable permissions for independent
  processes, credentials and full daemon access remain separate.
- The mounted context, data validation, confirmation and gesture rules
  still apply. Event access covers the entire source. Subscriptions start
  only when requested. The host exposes the available operations on the
  SDK snapshot and through `plugin surface --model --json`.

## Upgrade check

In a scratch macOS app, enable Pull Requests Preview 0.7 and restart with
0.8. The existing consent covers 31 operations. Version 0.8 asks for four
groups. It additionally covers branch lookup, checks and the GitHub event
source. The host disables Preview until the user reviews that change.
Cancelling kept the old grant and left Preview disabled. Enabling and
restarting restored the grouped grant without a second prompt. The CLI
reported eight reads and 25 actions in the global queue. The original
PR provider remains the default.

Artifact permission prompts, the shared budget for continued background
subscriptions, and credential sharing are tracked in the
[roadmap](../PLUGIN-ROADMAP.md#shared-sdk-and-rendering-roadmap).
