# Bundled plugins and editable copies

Code Foundry embeds a catalog of ordinary frontend-only UI 2 packages.
The app supplies the files. A plugin still has to declare its surfaces,
commands and permissions, get consent, and use the public page bridge.
A bundled page receives the same page context and asset limits as a local
page. There are no special data sources or permission grants.

## Distribution and updates

- Each directory under `plugins/bundled/` has a matching manifest name.
  Include runnable `ui/` assets and the files an author needs to change them.
  Everything in that directory ships with the app. Only `ui/` is served.
- The daemon reads each package once. Invalid entries are logged and skipped.
  The catalog test checks every shipped directory so a broken package fails CI.
- An existing local install keeps its name. A local folder that appears under
  a name carrying a bundled grant cannot start with that grant. A registry
  listing cannot update a bundled install, even if its version is higher.
- Packages appear disabled on first discovery. Enabling uses the usual
  permission review. App upgrades supply the new files. The normal startup
  checks disable a previously enabled package if its permissions grow.
- Disable keeps the package listed. Uninstall hides it across launches and
  upgrades. Purge also clears consent, settings and plugin data. A removal
  marker in `plugin_installs` remembers the choice in either case.
  Browse can restore it, as can `code-foundry plugin install NAME`. Restore
  uses the version in the app and leaves it disabled by default.

## Make an editable copy

In Settings → Plugins, open the ⋯ menu on a **Built-in** row and choose
**Create editable copy**. This works while the original is disabled. Give
the copy a new plugin ID and choose a parent folder. The dialog shows the
resulting folder. If that name already exists, the dialog keeps your input
and lets you try again. On success Settings filters to the new dev plugin
and expands its details. Copy the folder path to give your agent.

The CLI equivalent is `code-foundry plugin copy NAME`. It creates
`~/code-foundry-plugin-my-NAME`. Supply `--as NEW-NAME` to pick another id or
`--dir PARENT` to use an existing folder under your home directory. Both the
folder and identity must be new. An identity with saved state is occupied.

The copy keeps the original version, source and permission declarations.
The daemon rewrites the manifest name and display name and links the new
folder as a disabled dev package. Enable it independently. Restart it after
edits or opt into the usual `plugin dev --watch` workflow. App updates leave
the new folder alone. Uninstalling the copy removes the link and keeps the
source.

## Restore in Settings

Choose **Browse all** and use **Restore** on the built-in row. Return to the
installed list to enable it. Settings re-reads the catalog when installed
names change, including after a CLI operation in another window. An older
read cannot overwrite a newer result. This matters because restoring an
app package changes the installed list without touching a registry index.

## Verification

Use a disposable package and scratch home. Check initial consent, render a
page, copy and edit it, and enable both. Purge the bundled install, restart
the daemon and restore the original by name. Verify that the copy retained
its changes and the restored original requires consent. The store tests
also simulate app updates, added permissions, name collisions, and registry
versions that could otherwise appear as updates.
