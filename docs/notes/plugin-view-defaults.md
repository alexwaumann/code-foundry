# Choosing the default pull request views

In Settings → Plugins → Default views, choose the dashboard and individual
pull requests independently. Code Foundry starts with its original pages.
Installing, enabling or copying a package never selects it. Only supported
views with a candidate or a saved choice appear in this section.

## Offering a view

Offer either or both roles on unconditional UI 2 panels. Each surface keeps
its own ID. For example, include these fields in a plugin manifest.

```json
{
  "uiVersion": 2,
  "surfaces": [
    { "id": "queue", "title": "Queue", "entry": "ui/queue.html", "scope": "global", "provides": "pull-requests" },
    { "id": "detail", "title": "Review", "entry": "ui/detail.html", "scope": "pr", "provides": "pull-request" }
  ]
}
```

| Role | Input | User setting |
| --- | --- | --- |
| `pull-requests` | Global, with no selection | `plugins.pull_requests_view` |
| `pull-request` | The tab's pinned PR, e.g. `pr:owner/repo#42` | `plugins.pull_request_view` |

Each value is empty for Code Foundry or names one surface such as
`plugin.reviews.detail`. The host verifies the role and scope even for a
manually edited setting. A surface with a `when` predicate cannot serve
every tab. No current thread or project is passed to either role. The
ordinary page permissions still govern [resources](plugin-resources.md),
[actions](plugin-page-actions.md) and [navigation](plugin-navigation.md).

## Tab behavior and recovery

The host still opens, links, focuses, moves and restores the same tab.
Changing the choice replaces the content in place. Use `pr.show` to
respect the user's preferred detail view. Use `surface.open` or
`plugin open` for a separate, explicit plugin tab. Diff navigation still
uses the host diff viewer, including file selection.

Right-click the tab and choose **Switch to Original** to see the existing implementation in this tab.
Use the tab menu again to switch back. Reset the setting to change all
tabs. A missing or disabled package, pending consent, an incompatible
update or a failed page leaves the original available. The saved setting
survives so an enabled, compatible package can take over again.

## Verification

A local UI 2 test plugin supplied both views in a scratch macOS app. Both
choices survived a restart. Opening the same PR with different repository
capitalization reused its tab. Switching to Original and back, disabling
and re-enabling the package, and resetting only the dashboard kept the
same PR tab. Tests also cover pending consent, a changed role, a lost
watch, page failure and cleanup. The test package is separate from the
planned Pull Requests Preview.
