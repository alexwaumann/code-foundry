---
name: try-build
description: Hand the user a change to try as an app of its own beside their real one, a folder in ~/Code Foundry Builds with Start, Stop and Remove to double-click, already filled with sample projects, pull requests, threads and the rest (`make try NAME=…`). Use when the user should try a change in the app before it is merged: a new dialog, a flow, a look; or when they ask for a build to try. Covers seeding, the README, checking it hidden before handing it over, updating it after feedback and removing it.
---

# Try builds

A try build is what is checked out, built into `~/Code Foundry Builds/<name>/`:

```
Start.command  Stop.command  Remove.command  README.md
.try/          the build, its home, sample projects, stand-in Claude and GitHub, seeds
```

It runs beside the user's app: its own daemon, home, ports, Claude config and window (a bundle id of
its own, `dev.alexwaumann.codefoundry.try.<name>`; the space tab reads "Try: <name>"). Its GitHub is a
stand-in (the store tests' fake, the `cftry` build tag): sample pull requests, writes kept in
memory, nothing sent. Its `gh` is a stand-in too (`scripts/try/standin/gh`): it publishes to and
clones from bare repositories in `.try/remotes`, serves plugin releases from `.try/releases`, and
refuses the rest. Its Claude is `cmd/fakeclaude` playing captures: no tokens. Several run at once;
Start twice is harmless; Stop works after a crash.

Nothing in the branch is for the try: the machinery is `scripts/try`, the tag's files and the
Makefile, maintained on main. What is the try's own (its seeds beyond the named ones, its README)
is in its folder, so there is no code to clean up afterwards.

## When to offer one

When the user should see a change working before it is merged and a screenshot does not show it:
something to click through, a dialog's feel, a flow across pages, a change on data they do not
have. Not for a fix they cannot see, or one a screenshot settles. Offer it; do not make one unasked
beside a pull request, as each takes some 130 MB.

## Make it

```bash
make try NAME=release-dialog                    # every named seed
make try NAME=release-dialog SEED=projects,prs  # only these (and what they need)
make try NAME=release-dialog SEED_FILE=/tmp/my-seed.sh PR=1720
make try-list                                   # each try: size, branch, age, last run, state
```

- `NAME`: lower case, digits and `-`, at most 32. Name it after what is tried, not the branch.
- `PR=<n>`: the pull request it is for. `make try` then offers to remove the tries whose pull
  request is merged and that have not run for 3 days, and removes none by itself.
- `CLAUDE=real`: the real Claude, on purpose only (it spends tokens, and the try then shares the
  user's `~/.claude`). Haiku 5.5 or Opus 5.5 at medium effort.
- A make of a name that exists replaces its build and keeps its data; `FRESH=1` starts its data
  again (home, sample projects, the window's web storage).

`make try` builds from the checkout, uncommitted edits included: commit first, so that `info`'s
commit says what the user has.

## Seed it

`scripts/try/try.sh seeds` lists the named seeds. Each one makes its data once, at the try's first
start, and a seed's `start` makes at each start what lasts only while the try runs (a thread that
waits for a permission):

| seed     | makes                                                                           |
| -------- | ------------------------------------------------------------------------------- |
| base     | always: the space named "Try: <name>"                                           |
| projects | sample/app and sample/docs, branches, a worktree with uncommitted changes       |
| prs      | pull requests in every state, one asking for the user's review                  |
| threads  | a finished thread, one with agents, one waiting for a permission, one asking    |
| snoozed  | a snoozed thread and a saved one                                                |
| actions  | Test, which failed once, and Serve                                              |
| plugin   | the example plugin Checklist, enabled                                           |
| ember    | Ember on, with facts and tasks                                                  |
| dialogs  | all of the above, and what puts each dialog within reach (not in `all`: busy)   |

`dialogs` adds: worktrees to clean up and to remove; a workspace; a project of the app's own to
publish or delete; organizations to publish in (acme allows internal, sample has an app already so
publishing "app" there is refused, archive-team is closed); repositories to clone; pull requests
#147 blocked, #148 whose merge is refused, #149 behind with checks running, #150 stacked on #142;
a thread with threads under it, one in two projects, one without a project, one that failed, one
that works on, Ember's worker that works on (Reset Ember then says Ember is still working) and one
asking to run a command; a setup action that fails when a thread starts in
a new worktree of app; Hello (a skill, a secret) and Radar (from a release, not enabled, with an
update); a theme pair; a second space, memory, a saved page and a terminal that runs.

What the change needs beyond them goes in a seed file of the try's own (`SEED_FILE`), with the
helpers of `scripts/try/lib.sh`: `cf` (the try's CLI), `sample_repo`, `github` (a stand-in GitHub
seed, the shape of `gh.TrySeed` in `internal/store/gh/try.go`: pull requests with their review,
checks, merge state and a refusal; organizations; repositories), `claude_next` (the capture the
next thread plays, from `internal/claudestream/testdata`), `claude_stall` (a thread that works on),
`new_thread`, `thread_id`, `wait_status`. A seed's `# plugins:` line names example plugins
(`plugins/examples`) that `make try` copies, built, into `.try/plugins` for it to install. A seed
file:

```bash
# release-dialog: a pull request with a release to edit.
# needs: projects
once() {
	github release <<'JSON'
{"pulls": [{"repo": "sample/app", "number": 150, "title": "Cut 2.0", "head": "feat/sidebar-filter", "review": "approved"}]}
JSON
	cf settings set appearance.theme light >/dev/null
}
```

On a try that runs, `<try>/.try/run.sh seed <name or file>` runs a seed at once, and a GitHub seed
written while it runs is read at the next poll.

## Check it hidden before handing it over

Never hand over what you have not been through yourself, step by step, as the README tells it:

```bash
T="$HOME/Code Foundry Builds/<name>/.try"
"$T/run.sh" start --hidden        # no window: the daemon and the seeds
"$T/run.sh" cf thread list        # its CLI, aimed at its daemon
"$T/run.sh" stop
make drive TRY=<name>             # its daemon for headless WebKit (drive-app skill); stops it after
```

`make drive TRY=` draws this checkout's frontend, so drive a try from the checkout it was made
from. A real window only on the drive-app skill's terms. Look at a waiting thread and a pull request
page at least once: a seed that failed shows there first. Stop it before you hand it over.

## The README

`make try` writes a README with two empty sections once, and never overwrites it. Fill it in:

- one line on what the build is and that it is apart from their app (kept from the template);
- **What is new**: each change in a sentence, as the user sees it, not as the code does;
- **What to try**: numbered steps that start from what the window shows after Start ("Pull
  Requests, then #142, then Merge…"), each with what they should see;
- what is not real in it, where it shows (a merge goes to the stand-in; Claude's replies are
  canned; a capture's file paths are those of the machine that made it).

Then give the user the folder's path and say: Start.command to begin, Stop.command, Remove.command
when done.

## After feedback

Change the branch, then `make try NAME=<same>`: the build is replaced, the data and the window's
storage kept (`FRESH=1` to start again). Update the README's sections for what changed, and say
which steps to try again.

## Remove it

When its pull request is merged, or the user says they are done: `make try-remove NAME=<name>`.
It stops it by pid, then deletes its folder, the window's web storage, caches, preferences and
saved state under its bundle id, and its microphone answer. A try keeps plugin secrets in its home,
puts what the user deletes in a trash of its own (`.try/home/try-trash`, not the Mac's Trash) and
makes no login item, so there is nothing in the Keychain, the Trash or the login items. The last one
takes `~/Code Foundry Builds` with it. Never remove a try the user runs or started in the last
days unless they say so; `make try-list` shows both.

## Rules

- The user's app, daemon, `~/.code-foundry`, Keychain and `~/code-foundry-tries` are never touched.
- A try reaches no GitHub: its pull requests are the stand-in's, and its `gh` answers only from the
  try's folder.
- Its Add project dialog's On this Mac tab lists the user's home folder, as the app does (a project
  must be under it): say in the README to add only the try's own folders, so that the try does not
  make worktrees in a real repository.
- `run.sh` acts only in a try's `.try` folder: it refuses anywhere else, the checkout's
  `scripts/try` included.
- `run.sh cf` is the only way to call a try's CLI: a bare `code-foundry` reaches the user's daemon.
- A try is ~130 MB: dictation, ripgrep and fakeclaude are shared between tries (hard links), the
  daemon and the window are each try's own.
