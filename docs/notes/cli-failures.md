# How a call of the CLI fails

* **One form.** A failed call with `--json` prints `{"error", "code", "data"?}` on stdout, and stderr
  has the words as it does without. Before, most failures printed nothing there, a timeout
  `{"timedOut", "error"}` and a read `{"error", "code"}`. `cli.finish` prints every failure, so no
  verb can have its own.
* **Stdout holds the declared result if and only if the exit code is 0.** A command that fails and has
  a result all the same (threads archived in part, a page with problems, an action that ended with 2)
  gives it as `data`, as a page's `cf.run` does. A script reads `.data.failed` in place of `.failed`.
  For an action's program, `error` is the last line of the text; its output is in `data`.
* **`confirmation-required` is the one new code.** Its words are those of the plugin protocol
  (`CodeConfirmationRequired`) and of the RPC. A page never gets it, since its user is asked.
* **Exit codes:** 3 (it asks first, nothing was done) and 124 (timed out) are split off 2 and 1. A second
  question that `--yes` does not answer is 3 too. Where the first yes has done something and the command
  has a result for a no, that result stands and the exit code is 0, as before.
* **125 is every failure of the CLI itself in `action run --wait` and `action wait`**, bad usage,
  confirmations and a daemon that is away included, since any other number may be the action's. So
  which verb was typed is read from the words, before the daemon has said which verbs there are
  (`passes`). A run whose terminal was closed has no exit code to pass on: 125, before 1.
* **A plugin's command may exit with any code.** It is not one of those verbs: its `ExitCode` is its own
  result. The manifest reference tells its author to keep off the CLI's, and stderr says so if it does not.
* **Why a command's own failure was one** is in `CommandFailed.code`. A plugin that is not running was
  `failed` to `cf.run`, against what the plugin reference says; it is `unavailable`, and one that does
  not answer in time is `timeout`.
* **`code-foundry daemon` exits 75** (was 3) when another daemon has the lock. Only `internal/client` reads
  it, from the binary that it starts itself.

Gotchas:

* `--json` is looked for in the words as typed only until the flags are read: in `--text --json` it is a text.
* An error of what the CLI does after the answer (a screenshot it cannot write) comes with the answer as
  `data`, so with `--json` the result is printed last.
* `project clone --json` printed the protobuf message, not the project that it declares, and
  `search agent --json` exited 0 when the search had failed. Both had a printer of their own.
