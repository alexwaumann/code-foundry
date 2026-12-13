# Dedicated WebKit views for HTML pages

A long task in an HTML file can stop the window that contains it from
responding. The Mac app gives each rendered file tab, page tab, expanded
conversation page and custom plugin page a dedicated WKWebView. The old
opt-in preference is ignored. Inline conversation cards still use a frame
in the scrolling timeline. The standalone development browser also uses
frames for HTML files because there is no native window.

A failed startup or terminated content process leaves a visible error.
Retry starts a fresh view and can lose unsaved page state. If the native
port is unavailable, HTML files still offer source. The shell never takes
over running a failed page.

## Who owns each pixel

The Wails web view stays in front. The window paints the canvas. A pane
paints its surface down to the page and below it, leaving an opening for
the page. The shell still paints the consent band, footer, menus, dialogs
and floating composer. NativePage measures the opening and reports changes
in CSS pixels. CFPageRouter converts through the shell's zoom and coordinate
system. A switch of tab or space disposes the native page with its slot.

An expanded thread page sits over the conversation. The shell clips just
the document rectangle out of that pane while the view is ready, preserving
the dimmed backdrop, title strip and thread info. Its pane-local dialog
doesn't block clicks in another pane. Window-level dialogs still do.

Transparent pixels still receive input. A non-drawing AppKit view above
the shell hit-tests the page underneath for points inside the opening.
It defers to the shell elsewhere, including outside clicks while a menu
is open. The decision uses the last layout received, with no synchronous
JavaScript in hit testing. New overlays crossing a page should mark
themselves with `data-page-input="cover"` to claim their rectangle, or
`data-page-input="block"` to claim the window during a drag or modal
interaction. Newly animated overlays and rapid window resizes are worth
checking on a real Mac since layout and native frames update asynchronously.

## Page contract

The dedicated file or conversation view has a trusted top document (pageframe.html), a separate
ephemeral WebKit data store shared by dedicated tabs for the app session,
and no Wails bindings. Browser storage is separate from the shell.
[Plugin documents](direct-plugin-webkit.md) load directly with their own store.
The file still loads at its granted URL inside the same sandbox. The wrapper
accepts postMessage only from that frame, forwarding its origin with the
JSON message. Only main documents may talk to their respective native ports.
The shell matches a fresh view ID, then HtmlFrame applies its usual origin,
nonce, permission and shortcut checks. The daemon still owns cf.storage.

A click focuses the page's pane. Keyboard entry requires a real Tab in
the shell. The wrapper returns focus at the edges of the file, after WebKit
finishes the Tab. A bridge delivery carries the native window and responder
state sampled for that message. A hidden or blocked view loses input.

## Manual regression check

Open two files side by side, one owned and one awaiting consent. Type and
click in each. Open the command palette from a page with Cmd-K and dismiss
it over a page button. The button should stay untouched. Tab back out, drag
a divider, change zoom, and use the floating composer in full screen.
Expand an inline card and click in it and a neighboring page. Check that
closing it restores the inline card. Run a deliberate long task in the
tab while interacting with the other pane. Check cf.storage across reloads. Synthetic DOM clicks
in the shell alone cannot exercise AppKit hit testing.
