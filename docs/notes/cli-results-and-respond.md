# thread respond assumes nothing, and what the CLI answers has room to grow

Breaking changes before 1.0 (docs/ARCHITECTURE.md §15).

- **`thread respond` has no defaults.** It allowed the oldest pending request when told nothing, so
  `thread respond --message "wait, not yet"` approved a command. Now the decision (or `--answer`)
  is always given, and `--request` while several are pending. Its refusals are usage errors (exit
  2) that list each pending request with the line that answers it. `--message` and `--interrupt` go only with
  deny, `--answer` never with it, and a permission takes no `--answer`. `--answer` alone is enough
  for a question: choosing an option is the answer.
- **One pending request still needs no `--request`** when typed by a person, but every line that
  the app prints names it: another request can take its place before the answer comes.
- **`thread wait` gives `{thread, ended, asked?, pending, lastMessage?}`.** `ended` is `reached`, or
  `asked` when a worker's question ended the wait: before, a script saw only the thread and took
  it for settled. `thread send --wait` gives the same fields beside `item`. The exit status stays 0 for
  `asked`: nothing failed.
- After a daemon restart during `thread send --wait` the CLI waits again with `thread wait`, so
  that result has no `item`.
- **`thread new` gives `{thread, reused}`**: whether `--key` found an earlier thread was only in the
  text. `thread new-like`, `thread fork` and the `pr` verbs that start a thread have nothing to
  add to it and still give the thread.
- **No bare arrays** (contractlint `list-bare`, for commands and page operations). An array can gain nothing.
  `thread reports --limit` was cut without saying so; it has `more` and `total` now, and a line in
  the text. `data read` prints the value of the resource it is asked for, whatever that is.
- The mock's `thread.new` read `request-id`, an argument that is long named `key`, so a repeated key
  made a second thread there.
