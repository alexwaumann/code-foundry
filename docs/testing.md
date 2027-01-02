# Testing

How to write tests here that hold on a slow machine, what trips up a component test, and the
suites that `make check` does not run. What each `make` target does is in the Makefile.

## Flaky tests

A test that fails only sometimes, or only on a busy machine, waits for something with a time
instead of the thing itself. Find what it races with, then make it wait for that or control it. A
longer timeout, a sleep, a retry or a skip hides the race and slows every run. Now and then the race
is in the app: then the app is fixed.

To prove a fix, put a delay where the race is, only for the check: the old test fails with it, the
new one passes, and the delay is taken out again. To see the failure first, build the test binary
(`go test -race -c`) and run 12 to 24 processes of it at once, at `GOMAXPROCS` 1, 2 and the default.
`make starve` runs the whole check on a machine slowed on purpose, to find such tests; what it slows
and why is at the top of `scripts/starve-check.sh`.

### What the races were

- **Waiting for the near thing, reading the far one.** A thread is busy before Claude has its
  message, a snapshot runs ahead of its bus event, a fake's log trails the store's write. Wait for
  what the next line reads.
- **A real time window.** Three events "within 100 ms" is a race with the machine. Give the code a
  clock that the test moves, and do not mix it with real time.
- **"Nothing comes within 200 ms".** Wrong at any length. Wait for a later event that proves the
  first did not happen, or use a fake clock.
- **A state that is only passed through.** Subscribe before the step that causes it: a fast fake can
  be past busy before the wait begins.
- **Work the test did not ask for.** The GitHub store polls as it starts, and the daemon has timers of
  its own. Wait for the first poll, or put the timer off in the fixture.
- **A fake that replays too much or too little.** The fake Claude replays one turn of its capture per
  message, and a resumed one starts the capture over. What it can be told
  (`CF_FAKE_CLAUDE_INIT_GATE`, `CF_FAKE_CLAUDE_RESUME_FIXTURE` and more) is in
  `internal/claudestream/fakeclaude`.
- **State read from the wrong goroutine.** What belongs to a runner's goroutine is read on it, or
  under the lock the app's own readers take.
- **A speed limit.** A wall-clock bound measures the machine. Count the work that would blow up if the
  code regressed: git runs, allocations, characters read.
- **A process killed without its children.** They go on writing into the test's temporary folder. End
  the process group.

### Limits

- Go: no limit on a wait whose event is certain to come when the code is right. `go test`'s own
  timeout (`scripts/go-test.sh`) ends a hang with every goroutine's stack. Where nothing can be
  subscribed to, poll with a short sleep until `t.Context()` ends.
- A limit of the product that the test is not about may be lifted in its fixture, with a comment
  saying why. A test about a limit drives it with a fake clock.
- vitest: `testTimeout` (`vite.config.ts`) is the guard for a hang, and no test sets its own.
  `findBy` and `waitFor` wait 5 s (`src/test/setup.ts`), and no test gives one longer: one that took
  longer was waiting for something besides what the test is about, often the first import of a lazy
  module. Load that in a `beforeAll`.
- An FSEvents marker (write a file, wait for its event) does not prove that earlier writes were
  delivered: neither order nor event ids follow the writes when `fseventsd` is behind.

### Running Go tests outside make

libghostty-vt needs the `PKG_CONFIG_PATH`, `MACOSX_DEPLOYMENT_TARGET` and `CGO_*` flags that the
Makefile exports. Without them the build fails, or Go's cache reuses a link line that points into
another worktree. A small makefile with `include Makefile` and a target that runs `go test $(ARGS)`
has them all.

### AppKit and WebKit in the window's tests

A view tree is fine on a test's goroutine, but a web view wants the main thread with its run loop
turning. A test in `gui` that needs one names a function in `onMainThread` and calls
`runOnMainThread`, which runs it in a process of its own (`gui/mainthread_darwin_test.go`).

## Component tests

vitest with jsdom and React Testing Library, in `gui/frontend`. Each point names a test to copy from,
under `src/components` where no other place is given.

### jsdom

- jsdom costs a file about a third of a second of CPU. A file that touches no DOM starts with
  `// @vitest-environment node`.
- Every size is 0. Spy on `getBoundingClientRect` (`components/shell/PaneTabStrip.test.tsx`) or mock
  `@/lib/useWidth` (`projects/CheckoutsTable.test.tsx`).
- There is no `scrollIntoView` or `scrollTo`: stub them on `Element.prototype`
  (`compose/ProjectPicker.test.tsx`). `ResizeObserver` is stubbed in `src/test/setup.ts`, pointer
  capture is missing, and nothing ever intersects (`pagelib/markdownPaths.test.tsx` fakes
  `IntersectionObserver`).
- An image never fires `load`: set `naturalWidth` and `naturalHeight` and fire it. pdf.js does
  not run, for want of a canvas.
- ProseMirror asks for range rects: stub `Range.prototype.getBoundingClientRect`
  (`compose/hostFiles.test.tsx`). `fireEvent.keyDown` on `composer-input` reaches the editor's key
  handler, but typing does not: use the node's `.editor.commands` (`compose/ComposerSend.test.tsx`).
- @pierre/diffs renders only its sprite: assert the `diffs-container` element.
- `isContentEditable` and `:hover` do not work, and pseudo-elements have no styles. Those are e2e.

### Radix, dnd-kit, cmdk, TanStack Virtual

- Enter or Space on a button is not a click, and `fireEvent.doubleClick` fires no clicks.
- A dropdown menu opens on `fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false })`, a context
  menu on `fireEvent.contextMenu`. A picked item runs in `onCloseAutoFocus`: wait a tick after the
  click (`settle` in `actions/CheckoutActions.test.tsx`).
- A popover renders a tick after its click: `findByTestId`. Roving focus moves on a timer: wait a
  `setTimeout(0)` after each key (`actions/ActionDialog.test.tsx`).
- A tooltip opens on focus only when a navigation key brought it (`tooltipText` in
  `src/test/tooltip.ts`), and on a span only after a pointer move and the delay (`hoverTooltipText`).
- dnd-kit swallows clicks on the document for 50 ms after a drag, the next test's too.
- A cmdk item picks on click; a group's heading is `[cmdk-group-heading]`.
- TanStack Virtual sizes from `offsetHeight`, which is 0, so it renders no rows: mock
  `useVirtualizer` (`search/SearchDialog.test.tsx`) or stub `offsetHeight`.

### vitest

- A `vi.mock` factory that imports a module importing stores hangs the file before its first test,
  with no output. Keep fakes free of stores (`src/test/daemonFakes.ts`), and import the component
  after the mocks with a top-level `await import(...)`.
- `refreshCommands` runs after every command and replaces the commands store from the fake's
  `daemon.commands`: set both.
- Module state outlives a test. Reset the panel store (`resetPanels()` in
  `src/test/projectsWorld.ts`), and give a test that leaves state per thread a thread id of its own.
- A debounce under fake timers needs `vi.useFakeTimers({ shouldAdvanceTime: true })` and
  `advanceTimersByTimeAsync` (`src/stores/composeSend.test.ts`).
- Mock `@/lib/notify` and assert on its calls. To see a toast itself, mount the `Toaster` and call
  `dropToasterTimers()` (`src/test/toaster.ts`) before the file's own hooks.
- A timer that a library left behind can fire after the file's jsdom is gone, as an unhandled
  "ReferenceError: window is not defined" that fails a run in which every test passed. It shows only
  where the worker lives on for a moment. To check a file, append an `afterAll` that deletes
  `globalThis.window` and waits 300 ms.

## End to end with Playwright

`make gui-e2e` runs in WebKit against the mock daemon.

- WebKit does not focus a button on click, and its Tab skips buttons unless they have a `tabindex`:
  press Alt+Tab.
- Headless WebKit computes `backdrop-filter` but does not paint it, and never held back a stream's
  last bytes as the real window's WebView does. Only `make gui-drive` shows these.
- `playwright install webkit` deletes the browsers that no live Playwright installation links to, so
  a checkout on another version has to install its own again.
- What the mock throws outside a call (a timer, a promise left alone) no longer ends it: it keeps the
  error under the test that ran, and the next `resetMock` fails with that test's name, or the run
  does at its end (`mock/faults.ts`). Fix what threw there, in the mock or the app: a test that
  fails for another test's fault is the messenger. What the mock scripts for a thread (a reply, a
  steer Claude is to read) ends with the thread, as the daemon's runner does.

## Scratch daemons

- macOS allows a socket path of 103 bytes, so `CODE_FOUNDRY_HOME` has to be short: a folder in `/tmp`,
  not a session's scratch folder.
- Every CLI call starts a daemon on its home when none runs. Set `CODE_FOUNDRY_HOME` on each call, or
  it is the user's.
- Start the daemon without the calling session's `CLAUDE*` and `CODE_FOUNDRY_*` variables, which it
  would hand to its threads.
- The daemon reads `advanced.claude_path` once, at its start: a fake Claude set later runs the real
  `claude` on the PATH. Write it to the home's `settings.toml` before the start, and leave the real
  `claude` out of the daemon's PATH.
- Threads write transcripts, trust entries and memory files under the user's `~/.claude`, whatever
  the home: delete the scratch folder's under `~/.claude/projects` afterwards.
- Claude Code refuses or backgrounds a `sleep` in the foreground. To keep a thread busy, ask for a long
  answer.
- Copying a build over an executable that has run gets the next start killed (exit 137, no log):
  macOS keeps the signature by inode. Remove the old file first.

## Live e2e

`gui/frontend/e2e/live.spec.ts` drives the GUI against a real daemon and real Claude Code. Nothing runs
it for you. It needs `make build`, `claude` logged in and Playwright's WebKit, and works on a scratch
home: `requireLive` (`e2e/live.ts`) refuses `~/.code-foundry`.

```bash
# 1. A scratch project (a project must be under home).
S=~/cf-live-scratch; mkdir -p $S/home $S/alpha && cd $S/alpha && git init -q -b main &&
  echo '# alpha' > README.md && git add . && git -c user.name=live -c user.email=live@example.invalid commit -qm init

# 2. In the checkout: a scratch daemon and Vite, in the background.
DRIVE_HOME=~/cf-live-scratch/home make drive DAEMON=dev

# 3. In another shell: register the project, make threads cheap, run the spec.
cd gui/frontend && . .playwright/drive.env     # CODE_FOUNDRY_HOME and the rest, for the scratch daemon
B=../../bin/code-foundry
$B project add --path ~/cf-live-scratch/alpha
$B settings set threads.default_model 'claude-haiku-5-5[1m]'; $B settings set models.utility 'claude-haiku-5-5[1m]'
LIVE_DAEMON=1 bun run e2e:live e2e/live.spec.ts
```

It starts two threads and spends three short turns on `LIVE_MODEL` (Haiku 5.5 unless set).
`LIVE_PROJECT` names another project, and `LIVE_SHOTS=<dir>` saves screenshots. Stop the `make drive`
task when done, and delete `~/cf-live-scratch`.

A thread reads idle before its first turn starts: wait with `waitThread`, not on the status.
