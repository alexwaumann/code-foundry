# Plugin and artifact permission prompts

The dialogs share a catalog ordered by consequence. Full control is always first.
Unrecognized grants follow it with the original wording. Changes precede read
access, and more than three rows get section labels. Only the display order
changes. The confirmation digest and artifact review still refer to the original
daemon request.

Plugin enable and dev confirmations carry text, including executable details
and possible takeover warnings. Only replace exact known descriptions from
Permissions.Describe. Keep command patterns and event sources visible. When
updating a capability, update the catalog and the generated artifact fixture
together. An unfamiliar description falls back to the daemon text even if the
artifact group name is familiar.

The permission screenshot spec uses the mock daemon for both reviews. It
simulates the native page view delivery in WebKit because the browser lacks
the Wails message handler.
