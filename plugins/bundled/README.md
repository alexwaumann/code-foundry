# Bundled plugins

Each directory is a complete, frontend-only plugin. Its name must
match the manifest name. Include the runnable local assets under `ui/`
and editable sources alongside them. Keep dependencies, credentials,
private data and build caches out of this tree. The contents ship with
the app and are available through the editable copy command.

What two packages have in common is in both, so that a copy of either is
complete. List such files in the second one's `shared.txt`, and
`scripts/bundled-plugins.sh` keeps them as they are in `file-viewer`.

Use the same public SDK as independently installed plugins.
New packages start disabled. The user agrees to each before it first runs.
The package of a built-in view (`internal/store/plugin/builtin.go`) is the
exception: it is the app's own view, always on, and asks nothing.

## Design and review

Preinstalled views use the host’s React runtime, `@cf/ui` and its stylesheet.
Reuse the original feature’s controls, keyboard behavior and placement.
If a shared control is missing, extract it from the app into the public
library and use it in both places. Keep feature-specific layouts in the
package. Build menus, anchored pickers and panel navigation with the public
components. Ask a question with `ask` of `@cf/view`, open a dialog with
`openDialog` of `@cf/ui`, and use `view.setTabMenu` for tab actions. The host supplies fallback and recovery.

Compare the original view and the package in dark and light, including 320px and
840px panes, keyboard navigation, focus, menu dismissal and window overlays.
Test a copy as an ordinary installed plugin. Record the intentional differences.
Third-party packages may still use plain HTML, CSS and JavaScript.
