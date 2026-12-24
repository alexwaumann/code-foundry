package command

import (
	"context"
	"os"
	"strings"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/store/request"
	"github.com/alexwaumann/code-foundry/internal/termlabel"
)

// What the commands that run a command line ask, for a thread in a sandbox: the daemon is in
// none, and neither is what it starts.

// denyLabel is the word for a no on a request's card.
const denyLabel = "Deny"

// newTerminalAsk is terminal.new's question, for a call with a command line. The command does
// not get a shell with the line typed into it, as the user's own does, but a terminal of its
// own: everything there is that command's, so the thread can have all of it, and nothing else
// can be typed into it. So --quick, --pane and --focus mean nothing to a request.
func newTerminalAsk(d TerminalDeps, free bool) func(context.Context, Context, Args) (*request.Ask, error) {
	return func(ctx context.Context, c Context, a Args) (*request.Ask, error) {
		argv, err := a.Words("argv")
		if err != nil {
			return nil, err
		}
		line, err := runInput(a.String("run"))
		if err != nil {
			return nil, err
		}
		arg := "run"
		switch {
		case len(argv) == 0 && line == "":
			return nil, nil // a shell for the user, with nothing in it
		case len(argv) > 0 && line != "":
			return nil, InvalidArg("argv", "pass --run or --argv, not both: the command that the user allows runs by itself, without a program to type into")
		case line != "":
			argv = []string{defaultShell()[0], "-lc", line}
		default:
			arg, line = "argv", quoteArgs(argv)
		}
		if err := shown(arg, line); err != nil {
			return nil, err
		}
		o := owner{}
		if free {
			if o.cwd, err = os.UserHomeDir(); err != nil {
				return nil, err
			}
		} else if o, err = shellOwner(ctx, d.Project, d.Thread, c, a.Path("cwd"), a.Path("here"),
			"terminal.new needs a thread, a worktree, or --cwd inside a registered project"); err != nil {
			return nil, err
		}
		o.cwd = realPath(o.cwd) // a link could lead somewhere else by the time the user reads it
		if err := shown("cwd", o.cwd); err != nil {
			return nil, err
		}
		return &request.Ask{
			Title: "Run this command outside the sandbox?", Summary: "Run " + line, Command: line,
			Note:  "Runs in " + tildePath(o.cwd) + ", in a terminal of its own.",
			Allow: "Run once", Deny: denyLabel, InThread: true,
			Run: &request.Run{Argv: argv, Cwd: o.cwd, Project: o.project, Worktree: o.worktree},
		}, nil
	}
}

// rerunAsk is terminal.rerun's question: the line goes into a shell of the user's, as if they
// had typed it.
func rerunAsk(d TerminalDeps) func(context.Context, Context, Args) (*request.Ask, error) {
	return func(ctx context.Context, _ Context, a Args) (*request.Ask, error) {
		t, text, err := rerunLine(ctx, d.Terminal, a)
		if err != nil {
			return nil, err
		}
		if err := shown("command", text); err != nil {
			return nil, err
		}
		return &request.Ask{
			Title: "Type this command into your terminal?", Summary: "Type " + text + " into a terminal", Command: text,
			Note:  "It runs outside the sandbox, in " + terminalPlace(t) + ". The thread does not get its output.",
			Allow: "Run once", Deny: denyLabel, InThread: true,
			Call: &request.Call{Command: "terminal.rerun", Args: map[string]string{"id": t.GetId(), "command": text}},
		}, nil
	}
}

// terminalPlace names a terminal by what the user knows it by: its thread's quick terminal, or
// the folder it is in.
func terminalPlace(t *v1.Terminal) string {
	cwd := t.GetLiveCwd()
	if cwd == "" {
		cwd = t.GetCwd()
	}
	if termlabel.IsQuick(t.GetLabels()) {
		return "a thread's quick terminal in " + tildePath(cwd)
	}
	return "the terminal in " + tildePath(cwd)
}

// quoteArgs is argv as a shell would be given it.
func quoteArgs(argv []string) string {
	out := make([]string, len(argv))
	for i, a := range argv {
		out[i] = quoteArg(a)
	}
	return strings.Join(out, " ")
}
