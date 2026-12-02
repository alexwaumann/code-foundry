# pr create/open from the working directory; `<group> --help` exits 0

Two CLI failures found in a user's sessions that were the app's own fault.

## pr.create and pr.open default --worktree to the working directory

An agent running `code-foundry pr create` inside its worktree got "missing --worktree
(default: the active worktree; there is none)". git.* and worktree.* already sent the
CLI's working directory (`DefaultToCwd`); pr.* did not, on the grounds that pr.* matched
the worktree exactly, so a subdirectory would read as not on GitHub. That was stale:
`gitops.Manager.lookup` matches the longest containing worktree, and the backend runs git
and gh from the path it is given (`findGitDir` walks up for HEAD; git and gh find the top
level themselves; the post-op refresh uses the resolved worktree root).

Decisions:

- Both verbs now use the same cwd-default worktree arg as git.*. It is the directory, never
  the calling thread's worktree: a workspace thread that has moved into a second repo would
  otherwise act on the wrong one.
- The one exact match left in the way was the daemon's `NotGit` rule, which went through
  `project.Snapshot.Owner` (exact worktree path). From a subdirectory of a non-git project
  it found no project, so the reason fell through to "repository has no remote" / "not on
  GitHub". `NotGit` now resolves through `gitops.Manager.ProjectFor` (the old unexported
  `projectFor`, exported), the same resolver as `GitHubSlug` and `LocalOnly`, so the three
  reasons agree on which project a path is in, symlinks included. For a worktree root the
  result is identical to `Owner`'s.
- `Snapshot.Owner` itself is unchanged: its other callers (`HasOrigin`, `Deletable`) serve
  project verbs, which only ever get worktree roots and were out of scope.
- `project.github.publish` and the other project verbs are untouched.

Gotcha: from a directory in no registered project, pr.* now says "repository is not on
GitHub" (before: "missing --worktree"). Both refuse; a reason naming the unregistered
directory would be better and is left for later.

## `<group> --help` is stdout and exit 0

`code-foundry pr --help`, `thread --help`, `git -h` and every group without a `.show`
printed the listing to stderr and exited 2, because `lookupIn` only consulted `wantsHelp`
when a command had resolved. A group with help asked for now writes the listing to stdout
and returns `errHelp` (exit 0), like `pr create --help`. A bare group (`code-foundry
thread`) keeps stderr and the usage exit; `thread -- --help` is not a help request.

## Checked end to end

Scratch daemon (`HOME` and `CODE_FOUNDRY_HOME` both scratch), a scratch repo whose origin
fetch URL is `https://github.com/scratch/demo.git` (so the project has a GitHub slug) with a
local bare `pushurl`, `GIT_ALLOW_PROTOCOL=file` so no git command reaches the network, and
a fake `gh` first on PATH that logs and fails. From a `project worktree new` worktree root
and from `cmd/x` inside it, `pr create` pushed the branch to the local bare repo and ran
`gh pr create --head feat/x ... --repo scratch/demo` (the fake); `pr open` from the
subdirectory reached `gh pr view`. From a non-git project's root and a subdirectory,
`pr create`, `pr open` and `git push` said "project is not a git repository".
`pr --help`, `thread --help`, `git -h`, `worktree -help` exit 0 with the listing on stdout;
bare `thread` and `git` exit 2 with it on stderr.

The scratch `CODE_FOUNDRY_HOME` must be short (`mktemp -d /tmp/...`): the daemon refuses a
socket path over 103 bytes. The project store's direct `.git/config` reader applies
`url.*.insteadOf`, so rewriting the GitHub URL that way loses the slug; use `pushurl`.
