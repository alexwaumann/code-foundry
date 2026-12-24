# Threads and terminals of its own

{{cf.provenance}}

## Show them

A plugin has Claude threads (`h.CreateThread`) and terminals (`h.CreateTerminal`) of its own.
Its page does not draw one live: it opens it in a tab, where the user gets the app's own
thread or terminal view. The page does it with the page operations "thread.open" and
"terminal.open", from a click, with the id its backend put in the model:

```js
helper.onclick = () => cfView.invoke("thread.open", { thread: model.helperThread })
shell.onclick = () => cfView.invoke("terminal.open", { terminal: model.shellTerminal })
```

Each opens the tab, or shows the one that is open (`existing` in the result), and takes the
user there. Any thread or terminal of the app opens this way, not only the plugin's own. A
backend opens one from a command or an action with `Host.Invoke` of the commands of the same
names, in the context of the tab that asked (`act.Context`), so that the tab opens beside it:

```go
_, err := s.h.Invoke(ctx, pluginsdk.InvokeParams{
	Command: "terminal.open",
	Args:    map[string]string{"terminal": s.terminalID, "focus": "true"},
	Context: act.Context,
})
```

An archived thread opens too, and a message to it (`SendThread`) unarchives it. To show some of either in the page
itself, put the id in the model and watch `thread.transcript` or `terminal.text` (`reads.md`).

## The calls

```go
// A skill for the thread: Claude Code loads <add-dir>/.claude/skills/<skill>/SKILL.md.
skillDir := filepath.Join(h.DataDir(), "claude")
_ = os.MkdirAll(filepath.Join(skillDir, ".claude", "skills", "deploy-helper"), 0o755)
_ = os.WriteFile(filepath.Join(skillDir, ".claude", "skills", "deploy-helper", "SKILL.md"), skillMD, 0o644)
thread, err := h.CreateThread(ctx, pluginsdk.ThreadCreateParams{Name: "Deploy helper",
	AddDirs: []string{skillDir}, Env: map[string]string{"DEPLOYBOT_URL": url}})
err = h.SendThread(ctx, pluginsdk.ThreadSendParams{ID: thread.ThreadID, Text: "Summarize the last failed deploy in one line."})
term, err := h.CreateTerminal(ctx, pluginsdk.TerminalCreateParams{Argv: []string{"make", "test"}, Name: "tests"})
// term.TerminalID
```

`CreateThread` makes a Claude thread the plugin owns: hidden from the sidebar, `thread
list`, attention counts and the dock (`code-foundry thread list --plugin <name> --archived include` lists them),
opened in a tab as above. `Cwd` defaults to the plugin's data dir (with `Project`, the
project's main worktree; a `cwd` must be under home); `Env` and `AddDirs` follow the
session environment's rules, but a bad one refuses the call, and they replace the
plugin's own session environment for this thread; `Model` and `Effort` default to the
user's settings (`Model` a model id, `Effort` a reasoning level `low` … `xhigh`: the
values `code-foundry help thread.new` lists for `--model` and `--effort`; a retired model,
or the retired level `max`, is taken as its replacement); `PermissionMode` is `supervised`,
`accept-edits` or `auto` (`--permission`'s values; default `auto`);
`Prompt` is an optional first message.
An `AddDirs` entry (here or in `SetEnvironment`) is a directory Claude Code may read and
loads skills from: a skill is `<dir>/.claude/skills/<skill>/SKILL.md` (with `name` and
`description` front matter), as above; `<dir>` itself is passed. It runs like any thread: a
message starts its Claude, which stops at cache expiry, and it costs what it costs (the
Usage page counts it). `SendThread` and `ArchiveThread` reach only the plugin's own
threads (-32004 otherwise); `Threads` lists them. To write to the
user's thread, `Invoke` `thread.send` with the id from `act.Context`. `CreateTerminal`
starts a terminal the plugin owns (cwd the data dir unless given, under home; env checked
like a thread's; `$SHELL -lc` for the user's tools), opened in a terminal tab as above; `CloseTerminal` and `Terminals` as for threads, and an exited
terminal stays until closed. At most 32 live threads and 16 terminals. Disabling the
plugin archives its threads (enabling it again finds them with `Threads`; a send
unarchives one) and closes its terminals. Uninstalling it (with or without `--purge`), or
another source taking its name with `--force`, removes its threads for good, as `thread
remove` does (Claude stops first; the user is told how many), and closes its terminals.
Terminals end with the daemon, threads do not (find them again with `Threads` in Init).
plugintest keeps both
in memory (`CreatedThreads`, `ThreadSends`, `PluginTerminals`, `ExitTerminal`,
`SetTerminalText`).

A terminal's output is readable: `h.ReadTerminal(ctx, pluginsdk.TerminalReadParams{ID: id})` returns the text on
its screen, plain (no escape sequences), one line per row with trailing spaces trimmed:
the rows the terminal shows (24 by default, more when a viewer made it taller), not the
scrollback above them, and at most `MaxBytes` of it (0: 64 KiB, at most 256 KiB; its end,
from a line start, with `Truncated`). Blank rows below the text are dropped and no read
ends with a newline; `Lines` counts the text's lines. When its process exits the plugin gets
`terminal/exited` `{terminalId, exitCode}` (`Plugin.OnTerminalExit`; 128+n when signal n
killed it), once; read the screen then rather than polling `Terminals`. For a run whose
whole output matters, read it with `Scrollback: true`, which returns
everything the terminal kept, the scrollback then the screen, oldest line first, plain
like the screen but with a soft-wrapped line as one line, and `Lines`, how many lines
that is; at most `MaxBytes` (0 and at most: 1 MiB), its end from a line start with
`Truncated` when longer. A terminal keeps its last 30,000 rows (the user's *Scrollback
rows* setting, 1,000 to 100,000; a full-screen program on the alternate screen has none),
so there is no need to `tee` or `script(1)` the run into a file; do that only for output
beyond those bounds. plugintest answers it with
`SetTerminalScrollback` and records every read (`TerminalReads`).
