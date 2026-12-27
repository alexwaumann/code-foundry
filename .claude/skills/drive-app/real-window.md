# The real window: how `make gui-drive` works, and what to check in it

`make gui-drive` builds the GUI with Wails's `mcp` tag, which compiles in an MCP server that listens on
loopback behind a token. No other build has it: `gui/drive_off.go` stands in for the input service, and
the bindings step drops the tag. `scripts/gui-drive.sh` posts one `tools/call` per command.

## What trips you up

- The GUI starts itself again as its own responsible process (`gui/responsible_darwin.go`), so the
  process the script started exits at once. The one to stop is the one that listens on the port.
- A thrown error in `eval` comes back as a stack without its message: return values instead.
- Under the window's zoom `devicePixelRatio` is multiplied by it (2 becomes 2.5 at 125%) and
  `innerWidth` divided.
- Under `focus real` with the screen locked or asleep, WebKit gives the window no animation frames, so a
  dialog stays in its closing animation and blocks what is under it, and `shot` fails with -3811.
  Simulated focus, which the drive starts with, has them.
- An alert of macOS itself (`UserNotificationCenter`) keeps every other app from the front until the
  user answers it. Leave it to them.
- Under `focus simulated` the window gets no more keys once a panel of ours with the keyboard (the
  dictation picker) has closed. Start the drive again. `call js_eval` takes
  `"window":"dictation-picker"` for that panel's page.
- An `eval` that imports `/wails/runtime.js` takes the place where the host hands its events to the app.
  Put the app's back, as `gui-drive.sh` does, or the app hears no event of the host's from then on.
- A chord that does nothing is not an error. The app takes its own chords (cmd+F, cmd+G) before a
  page's other listeners.
- Replay a Finder drop in `eval`: `window._wails.handleDragEnter()`, `window._wails.handleDragOver(x, y)`,
  then `window._wails.handlePlatformFileDrop([path], x, y)`, with x and y in view points (CSS px times
  the native zoom).

## Host checks

Before a stable release and after a Wails upgrade:

- Zoom at 80, 125 and 150%: the layout fills the window, with nothing clipped or doubled.
- The traffic lights sit centred on the title band at each zoom.
- A dropdown, a context menu, a tooltip and a dialog open where they should under zoom.
- A terminal's text is sharp under zoom.
- An HTML preview and a plugin surface have the right size.
- By hand: drop a file from Finder on a composer, and drag the window by its band.
