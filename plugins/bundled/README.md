# Bundled plugins

Each directory is a complete, frontend-only UI 2 plugin. Its name must
match the manifest name. Include the runnable local assets under `ui/`
and editable sources alongside them. Keep dependencies, credentials,
private data and build caches out of this tree. The contents ship with
the app and are available through the editable copy command.

Use the same public SDK and permissions as independently installed plugins.
New packages start disabled. The user reviews access before enabling them.
