# Custom bodies for plugin tabs

A surface still has one watch and one version. The plugin can send a
`ui.Page` for the active tab when the daemon advertises `view.page.v1`.
The GUI can show that document or the standard nodes. A page never owns
the pane or hosts a native child inside the document. The existing
toolbar and footer keep working in either mode.

Hello's Runs tab builds the comparison model and standard table together.
A card and its row share a Rerun key. Hello simulates a queue by counting
requests. A real plugin can publish changing data the same way. See
[the author guide](../../internal/skills/files/code-foundry-plugin/reference/pages.md).

## Transport and lifetime

The plugin embeds one HTML document. It travels with the validated view
under the existing size limit, so it costs bytes on every update. This
keeps the first contract compatible with executable plugins and avoids a
file server. It suits small documents. Large asset bundles and installations
without an executable need separate packaging work.

WebKit keeps a document mounted across model updates. A different instance,
tab, page key or HTML creates a new document. Messages and async results
belong to that mount. For saved preferences and drafts see [page state](plugin-page-state.md).
The renderer switch is outside the document. A failed load, an exception
or a missing handshake brings back the nodes and offers a retry. Shots and
clients without the native router use the standard view.

## Input

The plugin uses the dedicated HTML viewer's geometry, focus, overlay and
drag routing independently of the HTML file preference. The only top-level
document in that WebKit view is the app's wrapper. It places the page in
a scripts-only sandbox with a host-supplied content policy. The wrapper
checks the sending window. The shell checks the mount and opaque origin.

A plugin action or forwarded shortcut consumes a recent native input while
the page has focus. This is a presence check. The plugin still supplies its
own UI and runs as an installed executable. The daemon validates the list of
button references with the view. At dispatch the shell checks the current
watch, instance, version, pending state and key. It uses the usual surface
act path. Page code cannot provide the event payload, invoke a command,
submit a form or choose a different thread through this interface.

Exercise Hello → Runs beside a thread in the macOS app. Select a range,
reorder the baseline with the grip or arrow keys, rerun a failed build,
open the command palette and switch to Standard and back. Confirm that
selection survives and the queue count changes without a reload.
