# Plugin UI 2

A plugin owns its page. Code Foundry owns where it opens, what the user
granted it and what it can do. Use `"uiVersion": 2` on packages with new
views. Keep `"protocol": 1`. The latter describes executable RPC. A worker
without surfaces needs no UI version. The plugin release version, minimum
host version and each surface's preference version have separate jobs.

## Two ways to build a view

- A [plain HTML checklist](../../plugins/examples/checklist) and a
  [React activity board](../../plugins/examples/pulse) show frontend-only
  plugins. A general board and a thread-linked detail can coexist in the
  same plugin. Grant only the data and commands each package needs.
- [Minimal](../../plugins/examples/minimal) adds an executable that owns
  data and publishes revisions. A backend is useful for credentials, work
  that continues while the page is hidden, or an external integration.

Both paths declare an HTML entry under `ui/` on every surface. Use the theme
tokens and the design checks. React, TypeScript and the component library are
optional. Keep credentials out of the document and the public asset tree.

## A revision with no layout

A UI 2 executable calls `Host.UpdatePage` with a stable key, title, optional
plain summary, JSON model and the named operations currently available.
The model is limited by the 256 KiB revision budget. Public assets share a
separate 4 MiB budget. A key change identifies a new document. Updating
the model alone preserves the mounted document.

The host advertises `view.page.v2`. It checks the wire version against the
manifest's surface before decoding. It binds the installed entry, builds
the action index from the new declarations and projects the labels and
summary to Details and `plugin surface --model --json`. Each action has
only a key and a label. A document invokes the key with `cfView.act` and
the backend receives it in `SurfaceAct.Action` and `SurfaceAct.Key`. The
daemon rejects a superseded revision even during UI 1's click grace period.
The backend should still verify that the operation makes sense at execution.
The CLI and Details use the same index. Backend pages continue to call
host services through the backend. A page action grants no host permissions.

## Migration

The unversioned schema and UI 1 are deprecated. They continue to work.
Settings and `plugin list` explain the migration. A newer, unknown UI
version requires a host update. Leave the Go renderer in place until all
four published plugins have upgraded and local installations have a
[graceful disable path](../PLUGIN-ROADMAP.md#retiring-the-declarative-go-layout).

From this repository run the following with a source package directory.
From another checkout use the SDK pin in the installed Code Foundry plugin
skill. The checker validates the manifest and assets without running code.

```sh
cd pluginsdk
go run ./cmd/pluginui check /path/to/plugin
go run ./cmd/pluginui migrate /path/to/frontend-only-plugin
```

The migrator updates a valid legacy frontend manifest and preserves extension
fields. For Go layouts it leaves the package untouched and reports what each
surface needs. Move layout and local input into HTML, convert each view to a
model with independent operations, then set the UI version. Preserve IDs,
permissions and preference versions. Test the working installation with
`plugin dev`, `plugin surface` and `plugin act`. See the
[author guide](../../internal/skills/files/code-foundry-plugin/reference/pages.md#migrate-an-existing-plugin).
