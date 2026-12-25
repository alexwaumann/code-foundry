package command

import (
	"context"
	"os"
	"slices"
	"strings"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/store/request"
	"github.com/alexwaumann/code-foundry/internal/termlabel"
)

// What the commands that run a command line ask, for a thread in a sandbox: the daemon is in
// none, and neither is what it starts.

// denyLabel is the word for a no on a request's card.
const denyLabel = "Deny"

// newTerminalAsk is terminal.new's question, for a call with a command line: --run, --argv, or a
// shell in place of another one whose own command line is given. The command does not get a
// shell with the line typed into it, as the user's own does, but a terminal of its own:
// everything there is that command's, so the thread can have all of it. The thread can also type
// into it without asking again (typeAsk), since some programs take commands: the card says so.
// So --pane and --focus mean nothing to a request, and --replace only says where
// it runs. A shell of no thread (--no-thread) runs it in the home folder. --replace alone starts
// the old shell's program again: a login shell asks nothing, and any other is a command line.
func newTerminalAsk(d TerminalDeps) func(context.Context, Context, Args) (*request.Ask, error) {
	return func(ctx context.Context, c Context, a Args) (*request.Ask, error) {
		argv, err := a.Words("argv")
		if err != nil {
			return nil, err
		}
		line, err := runInput(a.String("run"))
		if err != nil {
			return nil, err
		}
		if len(argv) == 0 && line == "" && a.String("replace") != "" {
			if argv, err = againArgv(ctx, d.Terminal, a.String("replace")); err != nil {
				return nil, err
			}
		}
		arg := "run"
		switch {
		case len(argv) == 0 && line == "":
			return nil, nil // a shell for the user, with nothing in it, or the same shell again
		case len(argv) > 0 && line != "":
			return nil, InvalidArg("argv", "pass --run or --argv, not both: the command that the user allows is the terminal's own program, not a line typed into another one")
		case line != "":
			argv = []string{defaultShell()[0], "-lc", line}
		default:
			arg, line = "argv", quoteArgs(argv)
		}
		if err := shown(arg, line); err != nil {
			return nil, err
		}
		o, err := askOwner(ctx, d, c, a)
		if err != nil {
			return nil, err
		}
		return runAsk(argv, line, o)
	}
}

// againArgv is what terminal.new --replace starts again of shell id: nil for a login shell, which
// runs no command line of its own. A shell that is not there, or a list that cannot be read,
// refuses the call.
func againArgv(ctx context.Context, terms TerminalBackend, id string) ([]string, error) {
	prev, err := findShell(ctx, terms, id, "new --replace")
	if err != nil {
		return nil, unworkable("the shell it replaces", err)
	}
	if slices.Equal(prev.GetArgv(), defaultShell()) {
		return nil, nil
	}
	return prev.GetArgv(), nil
}

// askOwner is who a command line that a thread asks to run belongs to, and where it runs: where
// terminal.new would start the shell.
func askOwner(ctx context.Context, d TerminalDeps, c Context, a Args) (owner, error) {
	switch {
	case a.String("replace") != "":
		prev, err := findShell(ctx, d.Terminal, a.String("replace"), "new --replace")
		if err != nil {
			return owner{}, err
		}
		cwd, labels, err := resetPlace(ctx, d.Thread, prev)
		if err != nil {
			return owner{}, err
		}
		return owner{thread: labels[termlabel.Thread], project: labels[termlabel.Project], worktree: labels[termlabel.Worktree], cwd: cwd}, nil
	case a.Bool("no-thread"):
		home, err := os.UserHomeDir()
		return owner{cwd: home}, err
	}
	return shellOwner(ctx, d.Project, d.Thread, c, a.Path("cwd"), a.Path("here"),
		"terminal.new needs a thread, a worktree, or --cwd inside a registered project")
}

// runAsk is the question before argv runs for o: line is what the user reads.
func runAsk(argv []string, line string, o owner) (*request.Ask, error) {
	o.cwd = realPath(o.cwd) // a link could lead somewhere else by the time the user reads it
	if err := shown("cwd", o.cwd); err != nil {
		return nil, err
	}
	return &request.Ask{
		Title: "Run this command outside the sandbox?", Summary: "Run " + line, Command: line,
		Note:  "Runs in " + tildePath(o.cwd) + ", in a terminal of its own, which the thread can type into.",
		Allow: "Run once", Deny: denyLabel, InThread: true,
		Run: &request.Run{Argv: argv, Cwd: o.cwd, Project: o.project, Worktree: o.worktree},
	}, nil
}

// quickRunAsk is terminal.quick's question, for --run: the line runs as terminal.new --run would
// run it for the thread.
func quickRunAsk(d TerminalDeps) func(context.Context, Context, Args) (*request.Ask, error) {
	return func(ctx context.Context, c Context, a Args) (*request.Ask, error) {
		line, err := runInput(a.String("run"))
		if err != nil || line == "" {
			return nil, err
		}
		if err := shown("run", line); err != nil {
			return nil, err
		}
		if t := a.String("thread"); t != "" {
			c = c.With(ContextThread, t)
		}
		o, err := shellOwner(ctx, d.Project, d.Thread, c, "", "", "the quick terminal belongs to a thread: name one")
		if err != nil {
			return nil, err
		}
		return runAsk([]string{defaultShell()[0], "-lc", line}, line, o)
	}
}

// sendAsk is terminal.send's question: the line goes into a shell of the user's, as if they had
// typed it. Text and keys can run a command line too, in a shell or in what runs there, so they
// are asked the same way, unless the terminal is the caller's own command's (terminal.new --run
// or --argv for its thread): what is typed there goes only to the command that the user allowed.
func sendAsk(d TerminalDeps) func(context.Context, Context, Args) (*request.Ask, error) {
	return func(ctx context.Context, c Context, a Args) (*request.Ask, error) {
		in, err := typedInput(a)
		if err != nil {
			return nil, err
		}
		if in.arg != "" {
			return typeAsk(ctx, d, c, a, in)
		}
		t, text, err := sendLine(ctx, d.Terminal, a)
		if err != nil {
			return nil, err
		}
		if err := shown("run", text); err != nil {
			return nil, err
		}
		return &request.Ask{
			Title: "Type this command into your terminal?", Summary: "Type " + text + " into a terminal", Command: text,
			Note:  "It runs outside the sandbox, in " + terminalPlace(t) + ". The thread does not get its output.",
			Allow: "Run once", Deny: denyLabel, InThread: true,
			Call: &request.Call{Command: "terminal.send", Args: map[string]string{"terminal": t.GetId(), "run": text}},
		}, nil
	}
}

// typeAsk is terminal.send's question for --text and --keys.
func typeAsk(ctx context.Context, d TerminalDeps, c Context, a Args, in typed) (*request.Ask, error) {
	t, err := typeTarget(ctx, d.Terminal, a.String("terminal"))
	if err != nil {
		return nil, err
	}
	if c.CallerThreadID != "" && termlabel.IsCommand(t.GetLabels()) && t.GetLabels()[termlabel.Thread] == c.CallerThreadID {
		return nil, nil
	}
	if err := shown(in.arg, in.shown); err != nil {
		return nil, err
	}
	what := "this text"
	if in.arg == "keys" {
		what = "these keys"
	}
	return &request.Ask{
		Title: "Type " + what + " into your terminal?", Summary: "Type " + in.shown + " into a terminal", Command: in.shown,
		Note:  "It goes to " + terminalPlace(t) + ". What is typed there can run a command, outside the sandbox. The thread does not get its output.",
		Allow: "Type once", Deny: denyLabel, InThread: true,
		Call: &request.Call{Command: "terminal.send", Args: map[string]string{"terminal": t.GetId(), in.arg: a.String(in.arg)}},
	}, nil
}

// terminalPlace names a terminal by what the user knows it by: its thread's quick terminal or the
// title its program set, the folder it is in, and what runs there now, which is what gets what
// is typed: the job in a shell's foreground, or else its own program.
func terminalPlace(t *v1.Terminal) string {
	cwd := t.GetLiveCwd()
	if cwd == "" {
		cwd = t.GetCwd()
	}
	name := "the terminal"
	switch {
	case termlabel.IsQuick(t.GetLabels()):
		name = "a thread's quick terminal"
	case t.GetTitle() != "":
		name = "the terminal \u201c" + cardWords(t.GetTitle()) + "\u201d"
	}
	running := t.GetForeground()
	if running == "" {
		running = quoteArgs(t.GetArgv())
	}
	return name + " in " + legible(tildePath(cwd)) + ", where " + cardWords(running) + " runs"
}

// cardWords is s as a card shows what the call did not give: legible, and cut at 80 characters.
func cardWords(s string) string {
	if r := []rune(s); len(r) > 80 {
		s = string(r[:79]) + "\u2026"
	}
	return legible(s)
}

// quoteArgs is argv as a shell would be given it.
func quoteArgs(argv []string) string {
	out := make([]string, len(argv))
	for i, a := range argv {
		out[i] = quoteArg(a)
	}
	return strings.Join(out, " ")
}
