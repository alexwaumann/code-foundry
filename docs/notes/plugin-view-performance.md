# Large plugin views and recovery

## Long lists

Pulse used to discard everything after the first 50 recent threads. Its
overview now groups IDs once per change to the list or pins. Switching
filters reuses the groups. The SDK's `VirtualList` uses TanStack Virtual with
the document as its scroll container, so the existing tab scroll restoration
works across a page switch. Up to 40 items render as an ordinary list. Longer
lists measure rows as they mount and keep five extra rows on either side
plus the focused row. Stable IDs preserve measurements and focus on reorder.
Use a filter for full-list search. Browser find sees only mounted rows.

Virtualization bounds DOM work. Each open document with a thread subscription
still holds one index of the full source. The injected client owns it because
a plain JavaScript listener may already have consumed the initial snapshot
when React mounts. Raw events stay ordered. The hooks share a notification
per frame for deltas and publish a replacement snapshot immediately.
Only `useThreads()` materializes the array. `useThread(id)` reads one entry,
so it does not narrow the grant or change what the daemon sends. The last
unsubscribe drops the index and cached array.

## Failures

WebKit reports a terminated content process through the existing native
failure callback. A blocked event loop needs a separate check after startup.
The shell pings the injected client every three seconds with at most one
outstanding probe. Nine seconds without its matching reply triggers the
fallback. The timer resets on visibility changes and scheduling gaps longer
than six seconds. Offscreen captures keep their separate paint deadline.
Incoming model updates cannot postpone recovery.

Retry mounts a new document. Unmount closes the native view, cancels reads
and releases event streams. A fresh mount can recover the tab draft, scroll
and saved preferences. It cannot recover unsent edits. Never replay a command
automatically. An old action may have succeeded even if its result arrived
after the watch closed. A per-request token keeps such a reply from settling
a replacement request or submitting its draft.

## Checks

- Feed 10,000 synthetic summaries into Pulse and jump to the bottom at
  both design widths. The last record should be reachable without horizontal
  overflow. A 1,000-update burst through the native bridge should update
  the filter counts without losing deltas.
- With 13 plugin tabs in one pane, two passes through 12 of the tabs gave
  24 mounts, 24 ready messages and 24 closes. One document remained active.
  The GUI process RSS went from 220,816 to 221,040 KiB in that run. This
  excludes separate WebKit processes and is not a total memory budget.
- Block a scratch document after its handshake for 22 seconds. The shell
  should switch to Details while the document is still blocked. The component
  tests inject a native termination and exercise Retry, stale replies, a
  hidden window and teardown.
