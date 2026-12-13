# Artifacts and plugins

Design for the [shared SDK roadmap](../PLUGIN-ROADMAP.md#shared-sdk-and-rendering-roadmap).
An HTML artifact is an interactive document a user can keep. A plugin
extends Code Foundry. A release dashboard can read PRs and submit reviews
as an artifact. Registering it as the default PR view requires a plugin.

## One SDK

Use the same typed resources and actions in both. The host classifies every
operation and rejects unclassified operations. Authors request groups.

| Category | Examples | Approval |
| --- | --- | --- |
| Standard | Theme, navigation, opening related tabs, own state and private credential storage | Built into a trusted page or enabled plugin |
| Permission required | Read PRs, change PRs, read conversations, manage threads, use external services | Artifact request or plugin installation |
| Plugin only | Register commands, menus, multiple surfaces or default providers, run a Go backend | Installed and enabled plugin with the applicable grants |

Review a plugin's publisher, source and requested groups at install and
enable time. Review newly requested access on upgrade. Keep existing host
confirmations for consequential actions. Group grants govern the host API.
An executable [runs as the user](plugins-8-secrets-hardening.md#threat-model).

## Trust and permissions

Show **Trusted** or **Untrusted**. Code Foundry now records
[verified HTML creation](artifact-identity.md) separately from ownership. An external file starts untrusted even if an agent opened it in a
thread. **Trust this page** grants only the standard baseline. Preserve
identity across tabs, threads, app restarts and WebKit replacements. A path
alone must never transfer trust to an unrelated replacement.

The [daemon and CLI](artifact-permissions.md) support saved decisions.
The [Permissions panel](artifact-permissions-panel.md) edits them in the
app. [SDK requests](artifact-requests.md) now return and observe those
decisions in self-contained HTML. [PR resources](artifact-resources.md),
[one-time reads](artifact-reads.md), [live events](artifact-events.md),
[thread and PR actions](artifact-actions.md) and
[PR navigation and task dialogs](artifact-navigation.md) enforce the
saved group for each operation.

- A trusted artifact can request all required groups together on first open,
  even across services. Code Foundry presents one list with **Allow** and
  **Deny**. Remember each decision until the user changes it or deletes the
  artifact. Only previously undecided groups can trigger a new prompt.
- Keep **Permissions** in the host's artifact toolbar. Show allowed and
  denied groups and let the user change each directly. Revocation stops
  affected subscriptions and blocks further calls across all open copies
  of that identity. Return the decision to the SDK. When a required group
  is denied, explain what is unavailable and link to Permissions.
- [Private artifact credentials](artifact-credentials.md) use the same
  native Keychain editor as plugins. The artifact can check for a saved key.
  Users remove keys from the artifact's Permissions panel.
- Planned work lets the host authenticate a request for an approved service and account
  without exposing the credential to page code. Sharing another owner's
  credential requires an explicit, revocable grant for that key. Distinguish
  permission to use a credential from permission to read or replace it.
  See [private plugin credentials](private-credentials.md) for the current
  backend boundary and the remaining work for pages.

## While a tab is open

Persistent data survives the document. The [current plugin cache](preview-webview-cache.md)
keeps existing data feeds for 15 seconds after hiding and can retain the
document for three minutes. Pausing feeds does not terminate JavaScript.
On resume, reconcile with the latest snapshot before relying on old state.

[Keep active while open](active-plugin-tabs.md) lets a frontend-only
plugin or [verified artifact tab](active-artifact-tabs.md) request continued
subscriptions and reads while hidden. Both share one budget and host
controls. The grant persists across sessions. Work ends when the tab
closes. There is no refresh guarantee during sleep or memory pressure.
A Go backend remains the path for independent jobs.

## Future artifact library

Save the work independently of its conversation, including the assets and
state needed to reopen it. A user can delete the originating thread, search
for a saved dashboard by title and use it again. Saving the same artifact
keeps its identity. Duplicating it or promoting it to a plugin creates a
new identity with its own permission review.

Start with HTML and Markdown. Consider reports, diagrams, images and data
files. Support opening, editing with an agent, duplicating, exporting and
deleting saved work. Promotion to an installable plugin is optional.
