# Transcript tailing: watch files, never folders

A fuzz pass found that every live thread in a new worktree held one file descriptor per
folder in Claude's `projects` root (about 2,150 on a long-used Mac) for its whole process
life, and that N threads in one checkout each held one per transcript in that checkout's
Claude project folder. About 64 such threads exhaust the daemon's fd limit, after which its
own `open`, `accept`, PTY and SQLite calls fail.

## Cause

On macOS fsnotify is kqueue. A kqueue watch on a directory opens an fd for the directory and
one for every entry in it. The transcript tailer (`internal/store/thread/transcript.go`) has a
watcher per live thread and watched `<claude dir>/projects` until the thread's project folder
appeared (never removed), then the project folder itself; each open subagent run added its
`subagents/` folder (never removed either).

## Decisions

- **Files only.** The tailer's watcher holds the thread's transcript once it is open and the
  `agent-<id>.jsonl` of each open subagent run. A live thread costs the watcher's kqueue fd
  (plus its close pipe), one watch fd for its transcript and one per open run, beside the read
  fds it already had. Nothing scales with `~/.claude/projects` or a folder's size.
- **Discovery is the tick, and the turn end.** A transcript not there yet (Claude makes it
  with the first message) is found by the runner's 1 s tick (`Options.Tick`), as before the
  watcher only made it sooner; and at every `result` the runner polls once, so a first turn
  ends with its name and usage folded without waiting for the tick. A new conversation's
  transcript (a new thread, `/clear`) is found up to about a second later than before at most.
- **A run's file is watched from `threadUsage.poll`, not `open`.** A run is often opened from
  its meta file before its `.jsonl` exists, so the add is retried on each poll until it works
  (a no-op once watched); a rescan's closed runs go through `drain`, not `poll`, so they are
  never watched. `close` and `closeAll` unwatch (a rescan's `closeAll` of the replaced usage
  may unwatch a path the new one shares: its next poll adds it again).
- **Removed or renamed files.** kqueue drops the watch of a file that is removed or renamed
  by itself; `tailer.forget` clears it from the tailer's record on that event, so a file made
  again at the same path is watched again by the next poll.
- **`tailer.close` drains `Events`** until fsnotify's reader ends, as `settings.Store.Close`
  does: v1.10.1's kqueue `Close` can close a watch's fd number a second time after it returned
  when the reader is dropping the watch of a removed file, exactly the case here
  (`docs/notes/flaky-ci-tests.md`). It runs after the runner's loop (or for a runner that never
  ran), so nothing else reads `Events`.

## Rejected

- Removing the root watch once the project folder appears: still opens thousands of fds at
  each new-worktree thread's start, and keeps the per-folder term.
- One daemon-wide fsnotify watcher shared by the tailers (a planner's design): it saves one
  kqueue fd per thread at the price of a new shared component (subscriber map, its own
  goroutine, Manager wiring, shutdown order). The per-tailer change meets the same bound.
- FSEvents (as the project store uses): no fd per file, but a second cgo owner and a fake
  stream for a hundred thread tests.
- Polling only: naming, usage, PR links and the agents panel would lag up to a second behind
  every write, where a file watch follows within milliseconds.

## Measured

A scratch dev daemon with a stand-in Claude (cmd/fakeclaude behind a script that writes its
transcript 2 s after spawn) and a scratch `CLAUDE_CONFIG_DIR` with 2,000 folders under
`projects/` and 50 old transcripts in the checkout's folder. `lsof -p <daemon> | wc -l`:

| | before | after |
|---|---|---|
| one `--new-worktree` thread | +2,016 | +11 |
| five more threads in the main checkout | +316 | +40 |
| all archived | | back to baseline + 9 |

## Gotchas

- `os.ReadDir("/dev/fd")` fails on macOS ("fstatat: bad file descriptor") because it stats
  kqueue fds; the fd-counting tests read names only (`Readdirnames`).
