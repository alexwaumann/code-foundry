# Screenshots of custom plugin pages

`plugin surface --shot` uses the app's existing offscreen window. The CLI
still prints the standard view and its addressable elements. The PNG shows
the default custom view when the live surface offers one, including inline
HTML, packaged executable pages and frontend-only plugins. A renderer
failure fails the shot so authors can distinguish a broken page from a
successful render. Standard-only views and thread page checks keep their
single-view capture paths.

## Two WebKit views

The shell draws the surface header, toolbar, tabs, renderer switch and
footer. The document lives in a sibling WKWebView, so taking a snapshot of
the shell alone omits it. Reuse the app's page router, sandbox and package
loader in the offscreen window. The capture router only accepts plugin
documents and never monitors input or grants presence. Both views need
the same WebKit occlusion switch to draw outside the displays.

The renderer reports the native mount ID along with the height. The host
looks it up only in that window and checks again after the snapshots. A
missing, hidden, blocked, moved or replaced document fails the request.
Core Graphics places the body in the shell's coordinates at the shell's
device scale. The two WebKit snapshots do not require screen recording
permission. Animations can advance between them.

## Readiness and state

Each shot is a fresh mount in the published theme. It receives the model,
saved preferences and the usual permission-checked reads. Commands, actions,
keyboard forwarding and preference writes are disabled in the host. Drafts,
scroll positions and the interactive tab's renderer selection stay local.

A live feed has no end-of-snapshot marker. The screenshot requests the same
bounded initial batch as the CLI's `--snapshot`, bound to the current page,
version and source. Even an empty batch completes. The client waits for load,
initial events, pending calls, fonts and animation frames. The shell requires
a paint for its current version and counts the document's scroll overflow
in the CLI height hint. The normal shot deadline applies. Arbitrary timers,
nested scroll areas and future live events are outside this guarantee.

On completion the host releases the watch and closes the child webview.
The shell remains available for another request until its idle timeout.

## Verification

Ran the macOS app and daemon on a scratch home. Captured Pulse in both
themes, globally and linked to a thread, and Hello with standard nodes,
packaged assets and a temporary inline page. A 310 by 330 shot reported
463 px of content and a repeat at 463 px fit. A fixture read the thread,
attempted to pin it and wrote preferences. The pin was refused and a
second mount saw no saved write. A script error returned a failure with
no PNG. Six queued shots matched byte for byte, including a repeat after
a thread page check and another while the interactive view was mounted.
