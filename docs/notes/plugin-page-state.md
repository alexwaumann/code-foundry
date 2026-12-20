# Plugin page state

Pulse pins now survive a restart. Its filter and the document scroll position
survive hiding the tab. They disappear on close. Both executable pages and
packaged pages use the same client. The author contract is in
`internal/skills/files/code-foundry-plugin/reference/pages.md`.

The daemon gives the shell an opaque page ID on WatchSurface. The ID binds
the plugin run to the instance, active view tab and page key or entry path.
Model changes keep the ID. A new plugin run gets a new ID even if it renders
identical HTML. The document only sees its values. GetSurface leaves the
binding out. PagePreferences checks the current binding again under the
lock that serializes installation changes, so a late save cannot undo a purge.

The disk key uses the install origin and the stable part of the binding.
The existing plugin data directory owns `.cf-view/storage.json`, created on
first save. The usual uninstall, purge and source replacement rules apply.
There is no migration. The file uses pagestorage's atomic replacement and
256 KiB limit. Each page stores up to 8 KiB of JSON and a schema number.
Changing the surface's preferenceVersion discards incompatible records
on read. Sending null clears just the bound record.

The shell starts a read alongside WebKit and delivers the first snapshot
once both are ready. A read failure offers Retry. During a write, the shell
holds only the latest replacement for that binding and supplies it to quick
remounts. A rejected write leaves the old disk value intact and shows a
notice. Separate open documents do not receive each other's live edits.
Drafts are explicit. The shell never copies form fields. It keeps at most
64 temporary entries by layout tab, instance and page key, pruning closed tabs.
The page ID is not in that key: it changes with each run of the plugin, and the
drafts must not ([plugin-page-restarts.md](plugin-page-restarts.md)).
Each temporary draft can hold 800 KiB of JSON, enough for two full
[feedback drafts](preview-reviews.md) and tab controls. Avoid sending
large objects unnecessarily. Each update replaces the whole draft.

For the app check, pin three threads in Pulse, reorder the last to the top,
and scroll down. Open another Pulse tab and switch back. Check the same
row is visible. Select Working and switch away and back again. Restart
the app and daemon. All should be selected and the pins still in order.
