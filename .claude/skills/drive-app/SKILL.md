---
name: drive-app
description: Drive the Code Foundry GUI in a headless WebKit browser with `playwright cli` to check a change while making it, explore a flow, or render a sketch inside the real app; or drive the real Wails window (`make gui-drive`) for what only the native host shows (native zoom, traffic lights, the system webview). Use instead of one-off Playwright scripts. Not for PR screenshots (the SHOTS-gated e2e specs make those) and never for public web pages.
---

# Drive the app

`playwright cli` ships inside the repo's `@playwright/test`, so it uses the same WebKit build as
the e2e suite (the engine of the Wails window). `gui/frontend/.playwright/cli.config.json` is
picked up automatically when the CLI runs from `gui/frontend`: WebKit, headless, in-memory
profile, dark, 1280×800, and only `127.0.0.1` / `localhost` / `*.localhost` origins (a page in a
File tab is framed at its grant's own `<grant>.localhost`).

## Start

Run in the background (it stays up until stopped):

```bash
make drive               # mock daemon: scripted data, no real state (the default)
make drive DAEMON=dev    # real `daemon --dev` on a scratch home under /tmp (or DRIVE_HOME=/tmp/x)
make drive TRY=<name>    # a try build's own daemon and seeded data (skill try-build), stopped after
```

It prints the URL and writes `gui/frontend/.playwright/drive.env` (`DRIVE_URL`,
`DRIVE_DAEMON_PORT`, `DRIVE_VITE_PORT`, and in dev mode exports of `CODE_FOUNDRY_HOME`,
`CODE_FOUNDRY_ENDPOINT` and `CODE_FOUNDRY_TOKEN`). Ports are free
ones, so other worktrees and the e2e suite are unaffected. Vite is the dev server, so edits
hot-reload into the open page.

## Drive

```bash
cd gui/frontend && . .playwright/drive.env
P=./node_modules/.bin/playwright
$P cli open "$DRIVE_URL"
$P cli snapshot                      # element refs (e12); prefer this to screenshots
$P cli click e12
$P cli fill e30 "hello"; $P cli press Enter
$P cli screenshot --filename=.playwright/out/x.png   # read the PNG to look at it
$P cli eval '() => window.__cfModule("/src/stores/ui.ts").then((m) => m.useUiStore.getState().zoom)'
```

- Snapshots go stale after the DOM changes: snapshot again before reusing refs.
- An HTML page in React (`/cf/v1/jsx.js`, not a plugin's page) imports each script from a `blob:` URL,
  which the origin allowlist blocks ("Importing a module script failed"). Once per `open`, before showing one:
  `$P cli run-code "async page => page.context().route(u => u.protocol === 'blob:', r => r.continue())"`.
- A plugin's page (the built-in views too) and an artifact draw in an iframe over their tab, as in
  the window: the drive's URL has `pages` (`src/components/page/browserPageViews.ts`). Reach one
  with `$P cli run-code "async page => page.frameLocator('[data-testid=native-page]').…"`. A page
  acts only after real input in it, as in the window: click in the frame, do not script it.
- A toast with a button closes 8 s after it comes up unless the pointer or the keyboard is on it
  (`src/lib/notify.ts`), sooner than a screenshot, a look and a click take as separate commands: find
  its button and click it in one `run-code` (a locator click waits for the slide to end). A toast
  behind another shows only its card until the pointer opens the stack: hover the toasts first.
- `window.__cfModule(path)` gives `src/stores/*.ts` and `src/api/*.ts` (dev builds only).
- Mock mode: script state through the mock's `/__mock/*` endpoints (see `mock/server.ts`),
  e.g. `curl -X POST "http://127.0.0.1:$DRIVE_DAEMON_PORT/__mock/thread/status?id=s-1&status=attention"`
  (the mock checks no token on these).
- Dev mode: run `bin/code-foundry` only in a shell that sourced `drive.env` (or ran the printed
  `export` line). A bare call reaches the daemon the environment names, which inside a thread
  is the user's real one, or starts a daemon on the real home and replaces the user's.
- The GUI speaks binary protobuf. Add `&json=1` to `$DRIVE_URL` to read its RPCs as JSON in network
  captures; the app behaves the same, but do not take timings that way.
- Sketching inside the real app: inject DOM/CSS with `eval`, using `var(--cf-*)` tokens and
  the type-role classes, then screenshot each variant.
- Full command reference (same version as the binary):
  `node_modules/.bun/playwright-core@*/node_modules/playwright-core/lib/tools/skills/playwright-cli/SKILL.md`.

## Mock controls

The mock's `/__mock/*` controls (POST unless marked GET; the full list heads `mock/server.ts`)
that help most when driving by hand:

- `thread?state=permission|question|streaming|idle|agents|waiting|html|long|…`: the scripted
  thread s-r1 in that state; `thread/delta?text=…` and `thread/finish` stream a reply into it.
- `thread/status?id=s-1&status=busy|idle|attention[&reason=…]`, `thread/stop?id=…&reason=crashed`:
  a sidebar thread's status or end.
- `thread-info?scenario=single|ws9|archived|home|child-server|lists`: the thread info card's fixtures (`lists`: nine PRs and ten finished agents, for the Merged and closed and Previous agents folds).
- `threads?project=repo-cf&count=30&status=idle`, `lineage`, `status-kinds`, `welcome`, `empty`:
  more threads, a lineage, one thread per status, a first run, a fresh install.
- `workspace?name=login&projects=repo-cf,repo-gp`, `leftovers?project=repo-cf`: workspaces and
  cleanable worktrees.
- `settings/external?appearance.theme=light` (a hand edit of the settings file), `ember?enabled=true`,
  `dictation?state=ready`, `gh/many-prs?count=150`.
- `reset` puts everything back; GET `invocations` lists the commands the GUI ran.

A control the session needs and the mock lacks is added in `mock/server.ts` (its `control`
function and the header list), with the World method it calls.

## Live e2e suite

The opt-in `gui/frontend/e2e/live.spec.ts` runs on the same dev drive, with real Claude threads (Haiku
5.5, a few short turns). It is not part of `make check`. How to run it: "Live e2e" in
`docs/testing.md`.

## The real window

Headless first: the browser drive (parallel, real input events, no build), a unit test, or an
AppKit program that orders no window on screen. A real window is for what the native host alone
shows: native zoom, the traffic lights and title band, the system WKWebView's own behaviour, the
host's bound methods, a check before a release. Then as little of it as possible: one short run
that covers every such check, not a launch per check, while the user's screen is locked, because
a window that comes up while they work takes their screen. The drive build opens its window behind
the others and drives it with simulated focus, so that it takes nothing from the app in front.
A check that needs real focus, or that cannot wait for the lock, is the user's to allow first.

```bash
make gui-drive           # background; builds gui/bin/drive/Code Foundry and opens it on a scratch home
G=scripts/gui-drive.sh
$G eval 'return { w: innerWidth, dpr: devicePixelRatio }'      # a function body; `return` the value
$G eval 'return mcp.snapshot(8)'                                # the visible DOM as a tree
$G click 'button[aria-label=Settings]'                          # a selector, text=Save or a point 120,80
$G click 400,300 right                                          # also double, cmd, shift, alt, ctrl
$G move 'text=Projects'                                         # hover
$G scroll 400,300 0 600                                         # DX DY of the wheel, in CSS px
$G type 'hello'; $G press cmd+shift+k escape                    # where the keyboard is, a page too
$G pages                                                        # the page views, and who has the keyboard
$G page - eval 'return document.title'                          # in the page on screen; else its name or id
$G page long.go click 'text=Edit'; $G page - scroll 200,200 0 300
$G shot /tmp/x.png                                              # the window's pixels: title bar, pages, sheet
$G frames /tmp/f 0,600,440,170 2.5                              # the window server's frames of a region for 2.5 s: a transition
$G quit rlgo                                                    # the quit macOS sends at a log out (rest, shut, quia; none: the Dock's)
$G call window_control '{"action":"set_zoom","zoom":1.25}'      # native zoom (WKWebView pageZoom)
```

- Plugin pages, the bundled viewers and HTML pages in a tab are web views of their own under the
  app's: `eval` and the server's `dom_*` tools do not see them, `page` does. A page that the app
  blocks (a menu or a dialog is open) refuses input, as it does a user's. A page's own dialog is a
  view over the whole app: `pages` lists it under `dialogs`, and `page -` is it while it is on screen.
- `click`, `move`, `scroll`, `type` and `press` are the app's own AppKit events (`gui/drive_darwin.go`):
  they take the way of a user's, through the menus, the page router and the native text system,
  and under real focus bring the window to the front. They reach no other app. `cmd+c` writes the user's clipboard, and
  `cmd+q` quits the window. Under simulated focus `move` reaches no web view (WebKit follows the real
  cursor): no hover, and nothing held by the pointer, such as a toast's time.
- **The drive starts with simulated focus**: the window, behind the user's or a locked screen, says
  that it is the key window of an active app, WebKit draws it unseen, and `shot` puts WebKit's own
  pictures together (no title bar, sheet or native menu in them). Neither the launch nor a
  command activates the app or orders the window to the front. `$G focus real`, asked for by name,
  lets it come to the front and take the keyboard from the app there; input then needs the window
  in front, and so an unlocked screen with no system alert on it, and a command that macOS does not
  let there fails and says so. `$G focus simulated` goes back, and `pages` says which it is.
- **A command fails when its click or keys did not arrive** in the page, so one that passed was
  received. Read its exit code: do not go on after `the input did not arrive`.
- **Name the focus a check was made under.** Under simulated focus trust layout, page content, text
  editing, scrolling, what is drawn over a page, and data and streams. Do not trust it for what the
  window does when it comes to the front or goes, the keyboard between the app and others, native
  menus and dialogs, or whether a page may act after real input: check those with `focus real`.
- `frames` is what the screen showed, views put together, frame by frame: for what comes and goes
  across views (a toast over a page's dialog). Start it in the background a moment before the
  action. Only frames that changed come, up to 120 a second, with their times in ms.
- `shot` and `frames` ask for no permission: an app may have the pictures of its own windows. Never ask the
  user for Accessibility or Screen Recording for this.
- The build carries Wails's `mcp` tag: a loopback HTTP server inside the app, behind a token in
  `gui/frontend/.playwright/gui-drive.env`. `call` takes any of its tools, such as `windows_list`,
  `window_control`, `emit_event` and `wait_for_event`. Its `mouse_*` and `keyboard_*` are synthetic
  DOM events, which the commands above replace. Arguments: the tool's schema in Wails's
  `pkg/application/mcp_tools_enabled.go`.
- It is a production frontend: no `window.__cfModule`, no hot reload. Rebuild to see an edit.
  Change state through the page, or the CLI with `CODE_FOUNDRY_HOME` set to the drive's home
  (printed at start) on every call.
- Out of reach, and a check by hand: a file dropped from Finder, and drags (the window by its title
  band, pane gutters, the sidebar's edge). A Finder drop can be replayed from where AppKit hands it
  over (`real-window.md`, beside this file, with what else trips you up).
- Do not leave it up: stop the background task as soon as the run is done (it stops the GUI and
  its daemon by PID).

Host checks worth a pass in the real window before a stable release, and after a Wails upgrade
(`real-window.md` has the list): zoom at 80/125/150%, the traffic lights on the title
band, popovers and menus under zoom, a terminal's sharpness, an HTML preview, a plugin surface.

## Stop

Stop the background `make drive` task (or send it SIGTERM) when done. It kills the daemon and
Vite, closes this checkout's `playwright cli` browsers and removes `drive.env`. One drive runs
per checkout; a second refuses while the first answers. After a SIGKILL: `$P cli kill-all`.

## Rules

- Localhost only. Never `goto` a public site; the allowlist blocks it, but it is a backstop, not
  a boundary. Public pages go through web fetch or a real browser.
- Never point it at the user's real daemon or token, and never run a dev daemon on
  `~/.code-foundry` or a home whose daemon is live (`scripts/drive.sh` refuses both).
- Never use `--persistent`, `--profile`, `--browser=…`, `--config` with another file, the `show`
  dashboard, `PLAYWRIGHT_MCP_ALLOW_UNRESTRICTED_FILE_ACCESS`, or a secrets file.
- Never install another browser (`playwright install chromium`); WebKit is the only engine.
- Output stays in `gui/frontend/.playwright/` (gitignored). Copy a PNG out to show it.
