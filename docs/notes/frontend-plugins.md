# Frontend-only plugins

Pulse in `plugins/examples/pulse` is also the template for
`code-foundry plugin new my-board "$HOME" --frontend`. Its manifest and static
files are the entire plugin. Run `code-foundry plugin dev "$PWD" --watch --follow=false`
in the new directory, review the grants, then repeat with `--yes` to enable.
Open **Show My Board** from a thread. Editing a file reloads the page. A build
command only runs if the developer supplies one.

* Omit `exec` and give every panel an HTML `entry`. The plugin actor holds an
  immutable snapshot of `ui/` while enabled. It starts no child process.
  The saved grant records this runtime so an update that adds an executable
  needs consent even when its permission list stays the same.
* Treat all of `ui/` as public. Packaging, installation and startup use the same
  checks for supported files, paths and size (4 MiB, 256 entries including
  directories). WatchSurface carries the snapshot separately from the ordinary
  view. GetSurface and older clients get the host's **Details** view.
* Each native view resolves relative asset URLs from its own in-memory map.
  The custom scheme never reads the filesystem. The page uses the same opaque
  frame, input routing and theme variables as executable-backed custom views.
* `cfView.on` subscribes to a **whole** granted EventService source. One stream
  serves all listeners for that source in a document. It ends on unsubscribe,
  unmount, loss of scope or plugin restart. A slow reader reconnects for a
  fresh snapshot. Keep background jobs in an executable.
* `cfView.open` on a thread surface goes through the existing action path.
  The host supplies the linked thread for `thread.open` and `terminal.new`.
  The page cannot choose another thread, supply shell input or dictate pane
  placement. This keeps native terminals and threads in the normal tab layout.

The authoring guide in `internal/skills/files/code-foundry-plugin/reference/pages.md`
has examples for both runtimes. Test the document in the macOS app. A CLI
surface shot renders the host view.
