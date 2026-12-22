# gui-drive: an agent drives the real Wails window

`make drive` serves the frontend to a headless WebKit, which is the same engine as the Wails
window but not the same host: no native zoom, no traffic lights, no bound methods, no system
WKWebView settings. `make gui-drive` runs the real GUI so an agent can look at those.

## How

- Wails 3.1.0 has an MCP server in `pkg/application/mcp_*.go`, compiled in only with the
  `mcp` build tag and started inside `App.Run()`. `make gui-drive` builds
  `gui/bin/drive/Code Foundry` with `EXTRA_TAGS=mcp`; `make gui-build` and `scripts/package.sh`
  pass no extra tag, so the installed and released GUI never has the server.
- `scripts/gui-drive.sh` starts that build on a scratch `CODE_FOUNDRY_HOME` (the GUI starts its
  own daemon there with this checkout's CLI), on a free loopback port with a random bearer
  token, and writes both to `gui/frontend/.playwright/gui-drive.env`, which its other commands
  read.
- The server speaks MCP over HTTP; the script posts one `tools/call` with curl, so no MCP
  client is needed. `eval` is `js_eval`: a function body with the server's helper library as
  `mcp` (`mcp.snapshot`, `mcp.query`, `mcp.click`, ...).
- Input, pages and pixels are the app's own (`gui/drive_darwin.go`, `.m`, `drive_keys.go`), behind
  the same `mcp` tag: a bound service, `DriveService`, which the script calls through `js_eval`.
  `gui/drive_off.go` is what every other build has in its place, an empty function. The bindings
  step drops the tag, so the service never gets into the committed bindings.

### Input

- Events are made with `NSEvent` and posted on the app's own queue (`postEvent:atStart:`). They go
  where a user's go: local event monitors (a page's right to act comes from one), `hitTest:`, menu
  key equivalents, the text input system. It needs no Accessibility, which is for events to others.
- AppKit makes no wheel events, so one is made as a `CGEvent` and turned into an `NSEvent`. It needs
  its window (field 51) and its place there (`CGEventSetWindowLocation`), neither of which is
  public: without them the event has no window and is dropped. It is never posted to the system.
- A command returns once its input has arrived, so an `eval` next sees the result, and fails when it
  has not (`gui/drive_arrive.go`). AppKit and WebKit drop input without a word, so each document
  counts the clicks, wheel turns and keys it gets. WebKit gives a page its keys one by one, so a long
  text is in the page well after the app has taken the last event. Not counted, so not checked: a
  frame inside a page, a page whose scripts are off, a native sheet, and a `move`.
- The app takes its own chords (cmd+F, cmd+G) before any other listener of a page, which so counts
  only their modifiers. These go down before the key and up after it, so for a chord, held or not,
  they are what is waited for. A chord that does nothing is therefore not an error.
- The window is first brought to the front and made the key window, as a page may act only there.
- A target is found by script in its own document, scrolled into view and refused when something
  covers it. A page that the app blocks refuses too, or the click would land on the app.
- Keys are those of a US keyboard. A character without one (`é`) goes as text with no key.

### Simulated focus

`gui-drive.sh focus simulated` is for a locked screen, or a system alert that keeps the front. It is
off at start, and `pages` says `"focus": "simulated"` while it is on.

- The window and `NSApp` answer `isKeyWindow`, `isMainWindow`, `isActive`, `keyWindow` and
  `mainWindow` as if the window were in front, by overriding these in the running app. WebKit and
  the page router ask them, and a menu's key equivalent (Select All) goes to `NSApp.keyWindow`.
- WebKit's occlusion detection is off for the app's view and every page, as in the shot window
  (`plugin-surface-shot-host.md`), so they get animation frames unseen. WebKit looks at that switch
  only when the window's occlusion changes, so it is told that it did. Without that a window started
  behind a locked screen stayed `hidden` with no frames: a dialog never ended its closing animation
  and the page under it took no input. `focus simulated` fails if the app's document is not visible.
- AppKit still knows that the window is not in front, and gives a click there only to a view that
  takes the one which brings a window forward (`acceptsFirstMouse:`), so the web views say yes.
- The picture is made of each view's `takeSnapshot`: the pages, then the app's transparent view
  over them. It is the same as the real one but for the title bar, sheets and native menus.
- It changes nothing outside the app: no wake, no unlock, no activation.

| | Simulated | Real |
| --- | --- | --- |
| Layout, text, scrolling, menus and dialogs of the app, over a page too | yes | yes |
| Data, watches, saving, restarts of the daemon | yes | yes |
| Coming to the front, going behind another app, the keyboard after that | no | yes |
| Native menus, sheets and alerts, the title bar | no | yes |
| Whether a page may act after a click, and not without one | no | yes |

### Pages

- A page view is found by `CFPageView`'s `pageID`; its name is the `aria-label` of the place the app
  keeps for it. A page that is not trusted is a frame in its view's document, and script gets into
  that frame through WebKit's private `_frames:`.

### Pixels

- The server's `screenshot_dom` is a DOM tree. `shot` uses ScreenCaptureKit on the app's own window:
  `getCurrentProcessShareableContent` is there for that, with no user consent (macOS 14.4).

### Not in a release

`strings` finds `DriveService` and `cfDrive` in `gui/bin/drive/Code Foundry` and not in a build
without the tag, and `otool -L` shows ScreenCaptureKit linked only in the first.

## Gotchas

- The GUI starts itself again as its own responsible process (`gui/responsible_darwin.go`), so
  the process started by the script exits at once. The PID to drive and stop is the one
  listening on the port.
- Stopping is by PID: the GUI's, then the daemon named in the scratch home's `daemon.lock`,
  and only while that PID still runs this checkout's `bin/code-foundry`.
- With the screen locked or asleep the window cannot be the key window, WebKit gives it no animation
  frames (a dialog stays in its closing animation, and blocks the page under it) and
  ScreenCaptureKit fails with -3811: simulated focus.
- An alert of macOS itself (`UserNotificationCenter`) keeps every other app from the front until the
  user answers it. Leave it to them.
- Out of reach: a Finder file drop and drags (the window by the title band, pane gutters).
- A native file drop can be replayed from the point where AppKit hands it to the page, which
  covers everything but AppKit's own delivery: `window._wails.handleDragEnter()`,
  `window._wails.handleDragOver(x, y)`, then `window._wails.handlePlatformFileDrop([path], x, y)`
  in `eval`, with x and y in view points (CSS px times the native zoom).
- `gui-drive.sh` calls the host through a second Wails runtime (`/wails/runtime.js`), which on
  loading takes the place where the host hands its events over. The script puts the app's back; an
  `eval` that imports it has to as well, or the app hears no event of the host's from then on.
- Under simulated focus the window gets no more keys once a panel of ours with the keyboard (the
  dictation picker) has closed: AppKit does not hand the keyboard to a window that says it has it.
  Start the drive again. `call js_eval` takes `"window":"dictation-picker"` for its page.
- A thrown error in `eval` comes back as a stack without the message; return values instead.
- Under the window zoom `devicePixelRatio` is multiplied by the zoom (2 becomes 2.5 at 125%
  on a Retina screen) and `innerWidth` is divided by it (`native-zoom.md`).
- `WAILS_MCP_HIDE_CURSOR=1` is set: the server's animated cursor would be in every shot.

## Host checks

What only the real window shows; a pass before a stable release and after a Wails upgrade:

- Zoom at 80, 125 and 150%: layout fills the window, nothing clipped or doubled.
- The traffic lights sit centred on the title band at each zoom.
- A dropdown, a context menu, a tooltip and a dialog open where they should under zoom.
- A terminal's text is sharp under zoom.
- An HTML preview and a plugin surface render at the right size.
- By hand (AppKit input): drop a file from Finder on a composer; drag the window by the band.
