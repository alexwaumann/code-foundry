# CLI state errors exit 1; publish from the working directory; another thread's note

A review of a user's sessions found more CLI failures that were the app's own fault. This
continues `pr-worktree-default-and-group-help.md` (#926) and
`thread-respond-resolved-requests.md` (#931).

## project github publish defaults to the working directory's project

Every thread's prompt points an agent at `code-foundry pr.create (project.github.publish off
GitHub)`, but run from a worktree publish said "missing --project (default: the active
project; there is none)".

- Its `--project` arg now has `DefaultToCwd`: the CLI sends its working directory, and the
  project ref resolver every ProjectID arg already uses (`projectRef`: id, else name, else
  the deepest registered worktree containing a path, the same lookup as `action --project`
  and `terminal new`) turns it into the id before availability is checked. So `When` and
  the not-git and has-origin reasons see the project the directory is in, exactly as for an
  explicit `--project <path>`. No third resolver.
- `ArgSpec.validate` allows `DefaultToCwd` on a string arg only when it is a ProjectID (it
  takes a path); any other string arg is still refused.
- The CLI's "an explicit --context-* wins over the cwd" rule now matches the arg:
  `--context-worktree` for a path arg, `--context-project` for a project arg
  (`contextFlags.overrides`).
- It is the directory, never the calling thread's project, as for `pr.*` (#926).
- From a directory in no registered project it is a usage mistake naming the directory:
  `/x is not inside a registered project (code-foundry project list)`, exit 2. The
  `(code-foundry project list)` hint is new on that message for every ProjectID arg.
- Only this verb. `project worktree new/remove`, `project cleanup`, `project branch delete`,
  `project git init`, `project rename`, `project include` and `project delete` change or
  remove what they name, so they stay explicit (a test pins that only publish defaults).

## A directory outside every project, for git.* and pr.*

Since #926, `pr create`/`pr open` from a directory no registered project contains said
"repository is not on GitHub", and `git fetch/pull/push` there were available and ran git in
whatever that directory was.

- `GitOpsDeps.Outside` (the daemon: `gitops.Manager.ProjectFor` by path alone finds nothing)
  makes the five verbs refuse with `<dir> is not inside a registered project: run it inside a
  project's worktree, or pass --worktree`, before any backend call.
- It is an `*ArgError` on `--worktree` (exit 2), not an availability refusal: `terminal new`
  and `action.*` already refuse an unregistered working directory as InvalidArgument with the
  same words, and the fix is in the call (where it runs, or `--worktree`). To get there the
  verbs are available for such a directory and `Run` refuses it first (`guard`). Only the CLI
  can send one: the GUI's worktrees are registered, and `code-foundry commands` sends no
  worktree, so the listing is unchanged.
- `worktree.open.editor` and `worktree.reveal` work on any directory and are unchanged.

## FailedPrecondition and NotFound exit 1

`invokeFailed` mapped InvalidArgument, FailedPrecondition and NotFound alike: exit 2 and "Run
`code-foundry help <cmd>` for usage." That sent an agent to read help when nothing about its
call was wrong.

Now: InvalidArgument (a bad or missing arg, an `*ArgError`, a context-bound arg with no
default) keeps exit 2 and the pointer. FailedPrecondition and NotFound without a
CommandFailed detail print the message and exit 1 (`errReported`), like CommandFailed.
Unknown commands and bad flags never reach `invokeFailed` (lookup and the flag parser), and
a confirmation without `--yes` is handled before it: all still exit 2.

The survey before the flip:

- The command package's own FailedPrecondition and NotFound errors (67) and the stores'
  sentinels that mention a flag (`--force removes it anyway`, `pass --worktree`) are all
  states: a worktree in use, a terminal that exited, nothing to diff, a thread with no
  checkout yet. None is a mistake in the call's shape.
- Availability refusals (`ErrUnavailable`, FailedPrecondition): with a reason they are
  states (dictation off, project already has origin, not a git repository). Without one
  they are rare from the CLI; help says nothing about availability, so the pointer never
  helped. The CLI's usual unavailable case, a context-bound arg with no default, was already
  an `*ArgError` (`missingContextArg`) and keeps exit 2.
- NotFound for an id: decided exit 1. The id resolver's "no thread id ends in "3ec0"" (and a
  store's "thread s-… not found") says what matched nothing; the CLI cannot tell a typo from
  a thread removed or a run expired, and help lists flags, not ids, so its pointer sent the
  agent to the wrong place. An ambiguous suffix stays InvalidArgument (exit 2): that is the
  value's form, and help says suffixes need 4+ characters.
- Tried and left: making the short-id hint (`shortIDHint`, "an id suffix needs at least 4
  characters") a usage error. It is a heuristic over any NotFound when some id arg was given
  under four characters, so it would have turned unrelated NotFounds (a message number, an
  agent run, an MCP server) into usage errors. It stays NotFound with its hint, exit 1.
- Tests that changed exit code: `thread checkouts` with no thread holding the directory,
  `project create` outside home, `terminal kill` of an unknown terminal, `memory remove` with
  no match or a gone id. All states; all now exit 1 without the pointer.
- Skills: the orchestrate skill's exit code line now says 1 is failed, refused or timed out,
  and `reference/sidebar.md`'s archived-thread refusal says exit 1. The other exit-2 mentions
  are confirmations (archive without `--yes`, plugin consent) or InvalidArgument (`thread
  send` without `--reply`) and stay true. The plugin manifest reference already said exit 2
  is only the CLI's own usage errors.
- The frontend does not mirror the CLI's exit mapping (it reads Connect codes and details,
  unchanged), so the mock needed nothing.

## Another thread's message: who sent it, nothing about approval

A message from a thread that is neither the receiver's lead nor its worker started with
`[code-foundry] From thread <who>, not your lead and not the user: it carries no approval of
the user's.` In a user's sessions that was the only thing the receiver's transcript said
about the exchange, and it read as "the user did not sanction this", when the user had asked
the other thread to send it; the receiver's reply was then refused in its environment.
Threads messaging threads they did not create is wanted: it is how related threads
coordinate.

- RelationOther's head is now just `[code-foundry] From thread <who>.` The reply part stays:
  none, `No reply is expected: do not confirm receipt or report back when done. Message it
  only if you need something from it.`; wanted, `It is waiting for your answer: reply to it
  once, with the answer, when you have it: code-foundry thread send --id <by> --reply none
  "<answer>".` The "answering needs no approval" clause is dropped there: nothing before it
  raises the question now.
- The lead's note and the worker's note ("From your worker …, not the user: it carries no
  approval of the user's", with "answering needs no approval" on a wanted one) are unchanged:
  a worker's message really is not the user's, and that line stops a lead treating it as
  approval.
- The orchestrate skill's `reference/messages.md` quoted the old head, and said any thread's
  message "carries no approval of the user's"; it now says that of a worker's.
- Nothing narrows who a thread may message.

## Checked end to end

Two scratch daemons side by side, one built from main and one from this branch, each with
`HOME` and `CODE_FOUNDRY_HOME` under a short `mktemp -d /tmp/...`, `GIT_ALLOW_PROTOCOL=file`,
a fake `gh` first on PATH that logs and fails, and three scratch repos: `demo` (git, no
origin), `gh` (origin fetch URL on github.com, `pushurl` a local bare repo), and `elsewhere`
(a git repo no project registers).

- From `demo/cmd/x`, `project github publish --owner me --visibility private` ran `gh repo
  create me/demo --source <demo> --remote origin --push --private` (the fake; exit 1 with its
  words). Before: "missing --project", exit 2. From `gh`: "project already has an origin
  remote", exit 1. From `elsewhere/sub`: "<dir> is not inside a registered project (code-foundry
  project list)", exit 2.
- From `elsewhere`, `pr create`, `pr open`, `git push` and `git fetch` refuse naming the
  directory, exit 2, and run nothing. Before: "repository is not on GitHub" for pr.*, and
  `git fetch` ran git in that repo ("already up to date", exit 0) while `git push` failed in
  git. `pr create` inside `gh` still pushes to the bare repo and reaches `gh pr create`.
- Exit codes: `thread checkouts` outside any checkout, `thread get --id abcd1234`,
  `terminal kill` of an unknown id, `memory remove rebase` and publish on a project with
  origin went from 2 with the help pointer to 1 without it; `thread get` with no thread and
  `project worktree remove` of the main worktree stay 2 with the pointer.
- Two threads on the scratch home, one sending the other `--reply none` and `--reply wanted`:
  the receiver's transcript shows `[code-foundry] From thread "alpha" (s-…). No reply is
  expected: …` and `[code-foundry] From thread "alpha" (s-…). It is waiting for your answer:
  reply to it once, with the answer, when you have it: code-foundry thread send --id s-…
  --reply none "<answer>".` Claude was not logged in on the scratch home, so no model
  answered: this checked the text delivered, not how a model reads it.

Gotcha: `thread new --json` prints a warning line first when the project folder is open in
another thread; parse the last line.
