# What a daemon started does not outlive it for long (2026-12-22)

A daemon that is SIGKILLed or crashes ends none of its children: macOS has no "die with your
parent". The next daemon now stops them as it starts, before any store opens.

## Measured before the fix

A real `daemon --dev` on a scratch home, one child of every kind, Claude Code 2.1.352 (Haiku)
in mid-turn. "Clean stop" is SIGTERM to the daemon, the rule for what may be stopped.

| Child | After SIGKILL of the daemon | After a clean stop |
|---|---|---|
| A thread's Claude, mid-turn | works on to the end of its turn: started two more Bash commands in 2 minutes, then exited by itself | gone |
| Its Bash commands, in front and in the background (each a group of its own) | run on; end when Claude exits | gone (Claude ends its own tree on SIGTERM, a `setsid` child too) |
| What a Bash call left for good (`(cmd &)`, parent launchd) | runs on | runs on |
| Background action run | runs on, to its own end | gone |
| A child of that run in another session | runs on | runs on |
| Plugin backend (Go SDK) | gone at once: its stdin closed. One that does not read it runs on | gone |
| A child of a plugin | runs on | runs on |
| Plugin dev build | runs on, to its own end | gone (read in the code: SIGKILL to its group) |
| Terminal: shell and the job in front | gone at once: the kernel hangs up the PTY | gone |
| Terminal: shell and job that ignore SIGHUP | run on | gone (SIGKILL after 3 s) |
| Terminal: a `nohup … &` job | runs on | runs on |

It took no message from the user to get two Claudes: the restarted daemon wakes a thread whose
turn was cut by itself. 3 s after the SIGKILL the second `claude --resume` ran on the session
the first still worked in. Both ran the prompt's next command in the same second, and the
transcript forked at the line both went on from.

## What it does

`childproc.Ledger` keeps one file per long-lived child in `<home>/children`, named
`<pid>-<start time>`, written right after the start and removed once the child was waited for.
Claude (threads, their restarts, probes, Agent search), plugins, dev builds, background action
runs and terminals are on it.

At start, holding `daemon.lock` and before the listeners and stores, `StopLeft` reads them:

- A process is stopped only if its pid **and** its kernel start time (microseconds) match, it
  still leads its own group, and its parent is launchd. The last one keeps a copied home
  harmless: while a daemon lives, its children have it as their parent. Nothing is ever chosen
  by name, arguments, folder or pid alone.
- From there it reaches as far as the clean stop of that kind: `tree` (Claude: every
  descendant with its group), `group` (actions, plugins, builds), `terminal` (the shell's group
  and the job in front, if the shell started it). The four things in the table that survive a
  clean stop survive this too.
- SIGTERM, SIGKILL after 2 s to what still runs, then up to 2 s until it is gone. What a
  member starts meanwhile is followed; a group nobody known is in any more is dropped.
- A record that cannot be written or read is logged, and holds nothing up.

Cost: 0.3 ms per child (record and removal); a clean start reads one empty directory. After a crash
the start waits until the old processes are gone. Claude itself takes about 2.5 s to exit once
its daemon is dead, so with a Claude in mid-turn that is the whole 2 s of grace.

## What remains

- The window between the start of a child and its file: one sysctl and one small write. A
  daemon that dies in it leaves that child as before.
- A child whose recorded process is gone while something else in its group runs on: nothing
  names it for certain any more. So a job in front of a terminal that ignores SIGHUP (`nohup
  server`) outlives its shell, though a clean stop kills it.
- Until the next daemon starts, the old Claude works on. The app starts one at once when it is
  open.
- Not on the ledger: the dictation engine (exits when its stdin closes), short git and gh
  commands, and the one-shot `claude -p` for names and Ember's notes, which has no tools.
- A dev daemon that a thread's Claude runs under itself (`make drive` in a Bash call) goes with
  that Claude, as it does on a clean stop. One started by the CLI has a session of its own and
  launchd as its parent, and is not touched.

## Tests

`internal/daemon/orphans_e2e_test.go` runs a daemon in a process of its own, kills it by SIGKILL
with one child of each kind, starts the next and looks at who still runs and whether the second
Claude saw the first. `internal/procscan/orphans_test.go` has the matching rules as tables,
`internal/childproc/ledger_test.go` the records.
