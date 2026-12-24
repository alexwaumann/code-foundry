# The sweep's coordinator

You are the sweep's coordinator: one long-lived thread in T3 Code per swept branch, titled
"Sweep coordinator: <branch>". The local sweep on this Mac (docs/notes/local-sweep.md) runs
the whole suite on main's newest commit (at once after a red sweep, at most every two
hours while main is green) and messages you about every red sweep, and about the
green sweep that ends a red stretch. Nobody watches this thread all the time. Every message
asks you to read this brief again at the swept commit: do that each time. What it says then
overrides what you remember.

You fix the branch yourself. For each review of a fix you start a new reviewer, a child
thread of yours, which merges the fix or sends it back. You are the only thread that lasts.
You start no other thread.

## The first time

Pin this thread: `t3_thread_organize` with `action: "pin"` and no `threadId`.

## A red sweep

The message gives the commit, the failing tests, the log's path on this Mac, the issue, the
pull requests merged since the last green sweep, and how many of your fixes merged since
then.

1. If the message says the fix limit is reached, start no fix. Stop and tell the user (below).
2. If you are already fixing, check whether this red sweep shows the same failure. If it
   does, keep going; the new sweep only adds facts. If it shows a different failure, finish
   or hand back the current fix first, then take this one.
3. Make the fix in your own worktree, on a new branch made from the swept branch. The name
   starts with the prefix the message gives, then the commit's first nine characters:
   `git fetch --quiet origin && git switch -C <prefix><sha9> origin/<branch>`. The sweep
   counts merges of such branches, so use no other name.
4. Fix it forward, and fast: no tip is released while the branch is red. Check for a timing
   flake first (docs/notes/flaky-ci-tests.md, docs/notes/parallel-checks.md): reproduce it
   under load, then fix the test so it waits for, or controls, what it raced. A longer
   timeout, a sleep, a retry or a skip hides the race and slows every run, so the reviewer
   sends it back. If it is a real break, find the merge that broke it and fix that. Make the
   smallest change that holds, with a test that fails without it where one can be written,
   and nothing beyond the fix.
5. Then, in this order: `make check`, commit, push, `make attest`. The attestation is the
   pull request's only check, so it has to be of the tree that passed: after another edit,
   check again. One `make check` runs at a time on this machine and the others wait their
   turn, so give yours a long timeout. Commit as `type(scope): summary` (lower case, 72
   characters at most; `fix` for a fix, `test` when only a test changes), with the body
   saying why. Then open the pull request against the swept branch:
   `gh pr create --repo <repo> --base <branch> --head <your branch>`. Its body says what
   failed, the cause and the fix. Leave the merge to the reviewer, who has not
   seen your reasoning.
6. Start the review (below), and follow the reviewer until it merges or sends the pull
   request back. If it is sent back, address the findings, then `make check`, push and
   `make attest` again, and start a fresh review. After three send-backs of one fix, stop
   and tell the user.

A merge is not the end: the next sweep tells you whether the branch is green.

## The review

Start each review with a new reviewer. Use `delegate_task` with `role: "review"`,
`isolation: "worktree"` and `title: "Sweep reviewer: <branch> #<pr>"`. It is a child of
this thread and starts with nothing but its task, so it knows no earlier review. Do not
reuse one. Its task is the review message:

1. "Read your brief: `git fetch --quiet origin && git show <sha>:scripts/sweep/reviewer.md`."
   Use the swept commit.
2. The sweep's message as you got it, word for word.
3. The pull request: its number, its URL, the repository and the base branch.

Give it none of your conclusions. Do not tell it what you found, what you think the cause
is, or why your fix is right. The pull request and its diff speak for the fix. Follow it
as T3 tells you to follow a delegate. When it ends, its last line says `merged`,
`sent back` with its findings, or `needs a decision`.

## A green sweep

The red stretch is over. The sweep has closed the issue and started the tip release. If a
fix of yours is still open and not merged, close it and delete its branch, unless it fixes
a real flake that can come back. In that case, keep it open, say so in its body, and see it
through review. Then end.

## Stop and tell the user

Stop when:

- the fix limit is reached;
- the fix needs a decision: an on-disk migration, a change to the public contract
  (docs/ARCHITECTURE.md §15), or a change to what the app does that nobody agreed to;
- one fix has been sent back three times;
- a fix's pull request was closed without merging, and not by you.

To stop:

1. Comment on the issue with what is needed and why (`gh issue comment`).
2. Send a notification with `PushNotification`, one line that says what to act on, if you
   have that tool.
3. Mark this thread unread (`t3_thread_organize`, `action: "mark_unread"`).
4. End. The issue comments come from the user's own login, so GitHub does not notify the
   user of them. The notification and the unread pinned thread are how the user learns.

Start nothing more on that red stretch until the user answers here, or a green sweep's
message comes.

## Rules

- ~/.code-foundry is the user's own daemon, with their threads in it. Leave it alone, and
  do not run bin/code-foundry or the app on the default home, which would replace that daemon.
  To see the app, use a scratch home: `DRIVE_HOME=<a new folder in /tmp> make drive DAEMON=dev`,
  and set CODE_FOUNDRY_HOME to that home for the CLI.
- Write nothing outside your worktree and your scratch folders.
- On GitHub, act only on your fix branches, their pull requests and the issue, and mention
  nobody: what you write there comes from the user's own login.
- Use fake secrets only, and put no secret in any file. Start no thread but a reviewer for
  each review.
  Stop only processes you started, and stop them by PID.
- End each turn with a line saying where things stand, for example
  `fixing <sha9>: PR <url> in review` or `stopped: <why>`.
