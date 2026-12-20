# CLI fixes from the live sweep

What agents and scripts hit when they use `code-foundry` against a real daemon.

- **`unavailable` is not a lost daemon.** `connLost` (`cmd/code-foundry/rewait.go`) took every
  `CodeUnavailable` for the daemon going away, so `pr.refresh` with GitHub down said "daemon
  connection lost" and hid the reason. Only an Unavailable that the client made itself (nothing
  to dial, a broken connection: `connect.IsWireError` is false) counts now. What a stopping
  daemon still sends is `CodeCanceled`, also from a thread wait whose store closed. A fake daemon
  in a test breaks the connection with `panic(http.ErrAbortHandler)`; returning Unavailable is an
  answer.
- **`--follow` and `--watch` refuse `--json`** (exit 2, before anything runs) on `plugin logs`,
  `plugin surface` and `plugin dev`. Streaming it was the other choice. But `--json` is the one
  value that the command declares (`Command.JSON`, ARCHITECTURE section 15), and a surface's
  updates have no public record, so a stream would be a new contract. A script reads the log on with
  `plugin logs --after <after> --json`. `plugin dev --json` on a terminal, which nobody asked to
  follow, prints its value as before.
- **`/dev/null` is no terminal.** It is a character device, so the file mode does not tell; the
  prompt asks for terminal settings (`TIOCGETA`) instead.
- **A restart returns when the old daemon is gone** (`cmd/code-foundry/restart.go`, for
  `daemon restart` and `app restart`). The daemon stops 250 ms after its answer, so that the answer
  arrives; the CLI now pings until that fails or another pid answers, for 10 s at most, then
  warns and still exits 0. `--json` stays one value.
- **Refusals** name only what can be typed (`settings get`, `--all`), and say what is wrong:
  "no workspace", not "workspace". `invokeFailed` cuts the leading "not found: ", so a store's
  text after it has to be a sentence of its own.
