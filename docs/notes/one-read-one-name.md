# One read has one name, and one word for one thing

Before the first stable release, what a page reads and what the CLI prints got the same name, and
the fields that said one thing in two words got one. `docs/ARCHITECTURE.md` §15 has the rules,
`cmd/contractlint` holds them: `read-twin`, `read-show`, `name-at`, `name-status`, `name-truncated` and
the word `warning`. The table of what changed is in the pull request, and for authors of pages in
`internal/skills/files/code-foundry-pages/reference/earlier-pages.md`.

## Decisions

- `<thing>.get` reads one, `<thing>.list` many. `show` takes somebody somewhere, so a command that
  only reads is never called that. The CLI no longer turns a bare domain into its `show`.
- A command that is a filter of a list is gone: `plugin threads` is `thread list --plugin X
  --archived include`, and `plugin terminals` is `terminal list --plugin X`, for which `terminal.list` got
  `plugin`. `thread items` was `thread read` without a limit.
- `thread read` and `thread.transcript` stay two: a log for an agent, and what a page draws, with
  other records.
- A command with a read's name prints that read (`readOnce`). A flag that only a command line needs
  is `CLIOnly` and does not reach it (`skill search --refresh`, `thread usage --all`).
- `state` is how far a thing is. `status` stays for a thread (its `state` is its process), a report,
  a changed file, a check and `mergeStatus`: `statuses` in `words.go`, with the reason.
- `at` stays where it is what something is set for: a follow-up, a change of one, a timer.
- `refAt` of a setup's step was said to be the age of the fetch. It is the date of the newest commit
  in the local copy, so it is `refCommittedAt`.
- A task's thread on Ember's board has its report as `thread.get` has it, with `data` and `stale`
  too, in place of three fields.

## What is stored

Nothing on disk was renamed. Protobuf messages, stores and the database keep their words
(`internal/publicrecord` converts). A plugin's log file is only written, never read back. One value is in a
file of the user's: `advanced.log_level = "warn"` reads as `warning`, and the next save writes that
(`respell` in `internal/store/settings/file.go`, as `do_nothing` before it).

## Gotchas

- A plugin built with an earlier SDK still runs: the level `warn` that it sends is no level any more
  and is logged as `info`, and its `NotifyResult.Status` is empty.
- The mock's `declaredResult` keeps only declared fields and gives a missing one its zero value, so
  a producer that still has the old name is not an error there. Look for the old name in `mock/`
  when a field is renamed.
