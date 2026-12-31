# code-foundry

macOS desktop app (Go daemon + Wails v3/React GUI + CLI) for running fleets of Claude Code
threads across git worktrees. This codebase is yours: what it's for and how it's built are your
call, and you'll keep building on it.

`docs/ARCHITECTURE.md` is the source of truth for structure, and says where it is going: read it
before you change how parts fit together.
Why something was changed is in its pull request. What a reader of the code needs to know is in a
short comment beside it.

What code can check is a check, not a rule here: its message says what to write instead and why. A
check that is wrong for a case is changed, with the reason beside it, rather than worked around.

## Commands

```
make build      # ./bin/code-foundry, with code-foundry-dictate and code-foundry-rg beside it
make gui-build  # the GUI, gui/bin/Code Foundry, which ./bin/code-foundry gui launches
make check      # Go: format, vet, staticcheck, cmd/contractlint, cmd/codelint, cmd/namelint, tests. Frontend:
                # types, lint, tests, unless the branch touches none of scripts/frontend-inputs.txt (CHECK_ALL=1)
make gui-e2e    # Playwright against the mock daemon; neither check nor the sweep runs it
make gen        # after a change in proto/
make mockgen    # after a change to a command, a setting or a page operation
make sdk-api    # after exporting a new name from pluginsdk
make drive      # the app in a browser on the mock daemon, for an agent to drive (skill drive-app)
make gui-drive  # the real window on a scratch home, for what only the native host shows (same skill)
make try NAME=… # what is checked out, as an app of its own to hand to the user to try (skill try-build)
```

What `gen`, `mockgen` and `sdk-api` write is committed. The comments in the Makefile have the rest.

## Structure

- Stores (`internal/store/*`) own processes and publish snapshots. `internal/api` handlers are thin:
  read a snapshot, subscribe to the bus, forward an intent. What decides something is then in one
  place, and is tested without a server.
- The frontend gets its data from the daemon over Connect-Web, so that it also runs in a browser.
  `src/api/` maps the generated types to view models, so that a change in `proto/` stops there. The
  Wails host does only what needs the Mac: windows, menus, hotkeys, the microphone.
- A user action is a command in `internal/command`, so that the palette, keys, CLI and pages all get
  it. A button that only changes what its own view shows needs none.
- A page's watches show what its action changed before the action resolves, so that a page can
  read its own write. The table in `internal/daemon/daemontest` holds every action to that.
- `pluginsdk`, `pluginsdk/plugintest` and `pluginsdk/pageapi` are what plugin authors import, and
  taking an exported name out breaks their plugins. What only the app uses goes in `internal/`,
  what both sides use in `pluginsdk/unstable`. The names of the public contract follow
  `docs/CONTRACT.md`.
- A feature adds files and registers itself, rather than adding a case to a switch: branches that
  are worked on side by side then do not meet in the same lines.

## Go

- Errors are wrapped with `%w`, so that callers can tell them apart.
- C state is seldom safe between goroutines, so one goroutine owns it and makes the calls:
  libghostty-vt in the terminal's actor, whisper.cpp in the model's.
- Fakes live in `<pkg>/<pkg>test`. Table tests suit anything with branches.

## Frontend

- Streams change the state many times a second. Selectors take only what a component draws, not a
  whole slice, and long lists are virtualized.
- A stream costs the daemon work, so only what is on screen holds one: one `WatchThread` per visible
  thread, shared by its views, and one `Attach` per visible terminal view.
- State that follows from props or other state is computed during render. What code outside React
  reads (keys, commands, drag handlers, another store) gets a getter over `getState()` beside its
  hook. A store field filled from an effect is a render late.
- Text takes a type role (`text-body`, `text-label`, ...) and corners a step of the radius scale;
  `src/design` lists and checks them. A corner inside a padded parent is one step smaller, so that
  the curves run alongside each other.
- A tooltip is for what the screen does not show: the name of an icon button, more detail, or text
  that is cut off (`Tip whenTruncated`). One that repeats a label is noise.

## Tests

- What jsdom or a pure function can show is a vitest test: `make check` runs those, and does
  not run e2e. Playwright is for what needs a browser or the whole app: geometry, scrolling, drags,
  focus between regions, global chords, iframes, xterm, real editing, theme CSS, a flow across
  routes. A test that mixes the two is split, and e2e repeats nothing that a unit test asserts.
- What trips up a component test, a scratch daemon or a live run: `docs/testing.md`.
- The daemon's own rules (refusals, git detection) are tested in Go: against the mock, a test would
  only test the mock.
- The mock daemon (`gui/frontend/mock`) behaves like the real one: the same messages, codes and
  results. What a command does there is a `verb(name, …)` in its area's file under `mock/areas/`;
  its title, arguments and chords come from `mock/gen/`, so that there is no second copy to go stale.
- The Playwright browsers are for localhost, because their builds lag behind security fixes. WebKit is
  the only engine because the app runs in it (`bunx --cwd gui/frontend playwright install webkit`).
- Fix what a flaky test races with (`docs/testing.md`). A longer timeout, a sleep or a
  retry hides the race and slows every run.

## Commits

`type(scope): summary`: lower case, no full stop, 72 characters at most, the scope optional. The body
says why. The release's version is read from the subjects, so the type matters:

- `feat`: a user, plugin author or agent can now do something they could not. A minor release.
- `fix`, `perf`, `refactor`, `test`, `docs`, `build`, `ci`, `chore`, `revert`: the rest, also a change
  to how an existing thing looks or behaves. A patch.
- `!` before the colon: a removed or renamed verb, RPC, setting or SDK API. A minor while the
  version is 0.x; 1.0.0 is released only when the user asks for it by name.

## Pull requests

Every change lands as a pull request, and that is the record of it: what changed and why.

1. Try the new behaviour end to end: the daemon with the CLI, or with the GUI.
2. `make check`, commit, push, `make attest`, `gh pr create`. The attestation is the only check a pull
   request has, so it has to be of the tree that passed: after another edit, check again.
3. `make check` uses every core, so one runs at a time on the machine and the others queue. Let it
   wait. After a timing failure in something you did not touch, run it once more and name the test.
4. A UI change has screenshots in the body, before and after, dark and light (`gh pr create
   --attach <file>`). It matches what was agreed in intent, not to the pixel. The body and the
   thread list each difference with its reason.

An agent that another agent started is a worker: it opens its pull request, reports the URL and
leaves the merge to the lead, the agent that aligned with the user. An agent alone with the user is
its own lead. The lead reads the diff, and merges without asking once `attested` is green and the
result is what was agreed, unless the user said to wait. An on-disk migration, or a result that
departs from what was agreed without a good reason, is the user's to decide.

`gh pr merge --merge` with the default subject. Rebase a branch onto main rather than merging main into
it, so that the history has one merge for each pull request.

After the merge, a sweep on a Mac of ours runs all of `make check` on main, and a thread of its own
fixes what is red: `docs/sweep.md`.
