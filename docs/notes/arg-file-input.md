# Long-text args from a file: `@<path>` wording, `@file:` accepted, more args

A review of an agent's sessions found CLI failures that were the app's own fault. Long text
is best written to a file and passed as `@<path>`, but the help said "(@file: from a file,
-: stdin)", which agents read as a prefix: they typed `@file:/tmp/msg.txt` and got
"open <cwd>/file:/tmp/msg.txt: no such file". And several long-text args read no file.

## Decisions

- **One constant, `command.FileInput`** (`" (@<path>: read from that file, -: stdin)"`),
  concatenated into every `FileOrStdin` arg's description, including the two that put it
  mid-sentence (`theme.save --data`, `view.panel.gallery --images`). There were 14, not
  11: one said "(@file, -: stdin)" and two "(-: stdin, @file: a file)".
  `TestFileOrStdinArgsSayFileInput` fails when an arg has `FileOrStdin` without the
  constant (or the constant without `FileOrStdin`), or any description says `@file`. A
  derived description (appending the hint at List time) was the other option; it would
  have changed the two mid-sentence ones and every proto description, so the constant it
  is.
- **`@file:<path>` is accepted.** `readArgSource` tries `<path>` when `file:<path>` does
  not exist, with the same `~/` and cwd handling (`openArgFile`). A real file named
  `file:<path>` still wins. When neither exists the error names the path without the
  prefix and adds "(pass @<path>, with no file: before the path)". The whitespace rule
  is unchanged and comes after both tries: `@file:x explain this` with no such file is text.
  `@file:` alone stays an ordinary missing file.
- **New `FileOrStdin` args**: `thread.report` summary, `thread.ask` question and assuming,
  `pr.create`/`pr.comment`/`pr.review` body, `memory.add` text. All could take it:
  `FileOrStdin` is read in the CLI after positionals are assigned (`registry.go`), so a
  positional arg works as `thread.send`'s text already did, and `memory.add`'s `Rest`
  joins the words first, so `memory add @alice likes tea` (spaces, no file) is still text.
  Length limits are the daemon's and unchanged: the CLI reads at most 1 MiB, then the
  summary is cut at 1000 characters, an ask part refused over 4000, a memory entry over
  500 or with a second line (a file's trailing newline is trimmed by `memory.Clean`).
- **What changes for a value without spaces**: `thread report done @foo`, `memory add
  @foo` or `pr comment ... -` used to send the literal text; now they read a file or stdin
  (and `@foo` with no such file is an error). A one-word summary or preference starting
  with `@` is unlikely; `--` does not help (the value is still read), quoting a space does.
- **`thread.respond` untouched**: another change adds file input to its `--message`.
- **Orchestrate skill**: one Conventions line ("Long or multi-line text: write a file
  (Write tool), pass `@<path>`"), and the two examples now pass files (`--prompt
  @/abs/task.md`, `thread send --id <id> @/abs/msg.md`). The body was 1 byte under its
  budget, so it pays for itself: the example's inline prompt went (the paragraph under it
  says what a prompt holds), "A timed-out wait exits 1" went (Conventions has the exit
  codes), and two odd line breaks were joined.

## Gotchas

- A scratch daemon's `CODE_FOUNDRY_HOME` must be short: the socket path is limited to 103
  bytes on macOS, and the scratchpad's path is longer than that.
- The guide topic `thread` prints Thread args in full; it grew by the longer wording and is
  well inside its budget (`internal/skills/budget_test.go`).

## Seen end to end

Built `bin/code-foundry`, a `--dev` daemon on a scratch `HOME` and `CODE_FOUNDRY_HOME`,
`cmd/fakeclaude` on `PATH` as `claude`: `thread new --no-project --prompt @file:/abs/task.md`
started a thread with the file's text; `thread report done @summary.md` (two lines, quotes,
`$HOME`) showed verbatim in `thread reports`; `thread report progress -` read stdin; a child's
`thread ask @file:q.md --assuming @a.md` was accepted; `thread send --id <child>
@file:/abs/msg.md` sent the file; `memory add @mem.txt` remembered it and `@file:mem.txt`
found it already remembered; `memory add @file:nope.md` printed the hint;
`memory add @alice likes tea` remembered the text. `help` for `pr.comment`, `pr.create`,
`theme.save`, `view.panel.gallery` printed the new wording. No pull request commands were
run against GitHub.
