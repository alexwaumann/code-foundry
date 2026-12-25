package command

import (
	"cmp"
	"context"
	"errors"
	"fmt"
	"maps"
	"os"
	"slices"
	"strconv"
	"strings"
	"sync"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/termlabel"
)

// The terminals of the shell window: a free shell that belongs to no thread or project
// (terminal.new --no-thread), a fresh shell in the owner's directory in place of another
// (terminal.new --replace), and typing a command line into a shell (terminal.send), as "Run
// again" does with the last one.

// commandCut is how the daemon ends a command line it cut at its cap (Terminal.foreground
// and last_command; terminal.CommandCut). A quoted line never ends in it.
const commandCut = "…"

// freeShell is terminal.new --no-thread: a shell of nobody in the home folder.
func freeShell(ctx context.Context, r *Registry, d TerminalDeps, c Context, a Args, argv []string, run string) (Result, error) {
	if a.Given("thread") || a.Path("cwd") != "" {
		return Result{}, InvalidArg("no-thread", "a shell of no thread starts in the home folder: leave out --thread and --cwd")
	}
	home, err := os.UserHomeDir()
	if err != nil {
		return Result{}, fmt.Errorf("terminal.new: home directory: %w", err)
	}
	t, err := d.Terminal.Create(ctx, CreateTerminalParams{Argv: argv, Cwd: home, Labels: termlabel.Free()})
	if err != nil {
		return Result{}, err
	}
	msg := "created terminal " + t.GetId() + " in " + home
	tab, err := openTerminalTab(ctx, d.Layout, c, "", t.GetId(), a.String("pane"), wantsFocus(c, a))
	if err != nil {
		return Result{}, err
	}
	msg += tab
	if run != "" {
		if err := typeRun(ctx, d, t.GetId(), run); err != nil {
			return Result{}, err
		}
		msg += " and ran the command in it"
	}
	return terminalResult(ctx, r, msg, t.GetId())
}

// replaceShell is terminal.new --replace: a fresh shell in place of shell old, in its owner's
// folder now, with its labels; argv, when given, runs instead of the old one's.
func replaceShell(ctx context.Context, r *Registry, d TerminalDeps, quick *sync.Mutex, a Args, old string, argv []string, run string) (Result, error) {
	if a.Bool("no-thread") || a.Path("cwd") != "" {
		return Result{}, InvalidArg("replace", "a shell in place of another starts where its owner works: leave out --no-thread and --cwd")
	}
	prev, err := findShell(ctx, d.Terminal, old, "new --replace")
	if err != nil {
		return Result{}, err
	}
	if termlabel.IsQuick(prev.GetLabels()) {
		quick.Lock()
		defer quick.Unlock()
	}
	cwd, labels, err := resetPlace(ctx, d.Thread, prev)
	if err != nil {
		return Result{}, err
	}
	labels[termlabel.Replaces] = prev.GetId()
	if len(argv) == 0 {
		argv = prev.GetArgv()
	}
	t, err := d.Terminal.Create(ctx, CreateTerminalParams{
		Argv: argv, Cwd: cwd, Labels: labels, Cols: prev.GetCols(), Rows: prev.GetRows(),
	})
	if err != nil {
		return Result{}, err
	}
	if err := d.Terminal.Close(ctx, prev.GetId()); err != nil &&
		connect.CodeOf(err) != connect.CodeNotFound {
		return Result{}, fmt.Errorf("started terminal %s in %s, but could not close %s: %w", t.GetId(), cwd, prev.GetId(), err)
	}
	msg := "replaced terminal " + prev.GetId() + ": " + t.GetId() + " starts in " + cwd
	if run != "" {
		if err := typeRun(ctx, d, t.GetId(), run); err != nil {
			return Result{}, err
		}
		msg += " and ran the command in it"
	}
	return terminalResult(ctx, r, msg, t.GetId())
}

// sendTerminalCommand is terminal.send: a command line typed into a shell of the app's, once it
// is at its prompt; without one, the shell's last command again ("Run Last Command Again").
// Or text or keys, typed into any terminal of the app's at once (terminal_keys.go).
func sendTerminalCommand(d TerminalDeps) Command {
	return Command{
		Name:  "terminal.send",
		Page:  &PageAction{Changes: []string{"terminal.text"}, HTMLPages: typesNothing},
		JSON:  NoJSON,
		Title: "Run Last Command Again",
		Description: "Type into a terminal. A command line into a shell, then Return: --run, else its last command again. " +
			"The last command is the last foreground job's command line as the process list gave it. " +
			"It is typed once the shell has printed its prompt, and refused while something runs in it. Nothing ever runs again by itself. " +
			"Or --text or --keys, into any terminal that runs, at once: what a program there reads, such as an answer to its prompt.",
		Category: "Terminal",
		Args: []ArgSpec{
			terminalArg(true),
			{Name: "run", Type: String, Description: "The command line to run instead of the last command " +
				"(a restored terminal's, which its new shell never ran)"},
			{Name: "text", Type: String, Description: "Text to type as it is, 4,096 bytes at most; a newline is Return. Not with --run or --keys"},
			{Name: "keys", Type: String, Description: "Keys to press, by name, separated by spaces: enter, tab, shift-tab, escape, backspace, delete, space, " +
				"up, down, left, right, home, end, pageup, pagedown, ctrl-a to ctrl-z. Not with --run or --text"},
		},
		// Text and keys go to any terminal; a line only to a shell, which Run says.
		When:     hasTerminal,
		CallWhen: activeShell(d),
		Asks:     sendAsk(d),
		Run: func(ctx context.Context, _ Context, a Args) (Result, error) {
			in, err := typedInput(a)
			if err != nil {
				return Result{}, err
			}
			if in.arg != "" {
				t, err := typeTarget(ctx, d.Terminal, a.String("terminal"))
				if err != nil {
					return Result{}, err
				}
				if _, err := d.Terminal.Write(ctx, connect.NewRequest(&v1.WriteTerminalRequest{Id: t.GetId(), Data: in.data})); err != nil {
					return Result{}, fmt.Errorf("terminal.send: %w", err)
				}
				return Result{Message: "typed into terminal " + t.GetId()}, nil
			}
			t, text, err := sendLine(ctx, d.Terminal, a)
			if err != nil {
				return Result{}, err
			}
			if err := typeRun(ctx, d, t.GetId(), text); err != nil {
				return Result{}, err
			}
			return Result{Message: "ran " + text + " in terminal " + t.GetId()}, nil
		},
	}
}

// sendLine is the shell that terminal.send types into, and the line.
func sendLine(ctx context.Context, terms TerminalBackend, a Args) (*v1.Terminal, string, error) {
	t, err := findShell(ctx, terms, a.String("terminal"), "send")
	if err != nil {
		return nil, "", err
	}
	if t.GetState() == v1.TerminalState_TERMINAL_STATE_EXITED {
		return nil, "", connect.NewError(connect.CodeFailedPrecondition, fmt.Errorf("terminal %s has exited", t.GetId()))
	}
	if fg := t.GetForeground(); fg != "" {
		return nil, "", connect.NewError(connect.CodeFailedPrecondition, fmt.Errorf("terminal %s is running %s; run it again once that has ended", t.GetId(), fg))
	}
	line := cmp.Or(a.String("run"), t.GetLastCommand())
	switch {
	case strings.TrimSpace(line) == "":
		return nil, "", connect.NewError(connect.CodeFailedPrecondition, fmt.Errorf("terminal %s has no last command", t.GetId()))
	case strings.HasSuffix(line, commandCut):
		return nil, "", connect.NewError(connect.CodeFailedPrecondition, fmt.Errorf("terminal %s's last command is too long to run again", t.GetId()))
	}
	text, err := runInput(line)
	return t, text, err
}

// findShell returns terminal id (a whole id: the registry resolves a suffix first) when it
// is a shell; verb names the refusal.
func findShell(ctx context.Context, terms TerminalBackend, id, verb string) (*v1.Terminal, error) {
	if id == "" {
		return nil, InvalidArg("terminal", "name a terminal")
	}
	res, err := terms.List(ctx)
	if err != nil {
		return nil, err
	}
	for _, t := range res {
		if t.GetId() != id {
			continue
		}
		if !termlabel.IsShell(t.GetLabels()) {
			return nil, connect.NewError(connect.CodeFailedPrecondition, fmt.Errorf("terminal.%s: terminal %s is not a shell", verb, id))
		}
		return t, nil
	}
	return nil, connect.NewError(connect.CodeNotFound, fmt.Errorf("no terminal %s", id))
}

// resetPlace is where a shell in place of shell old starts and the labels it gets: a thread's
// shell in the thread's checkout now (its project and worktree as the thread has them),
// a worktree's shell in that worktree, a free shell in the home directory. The labels
// are a copy of old's (its slot kept), without replaces.
func resetPlace(ctx context.Context, threads ThreadBackend, old *v1.Terminal) (string, map[string]string, error) {
	labels := maps.Clone(old.GetLabels())
	delete(labels, termlabel.Replaces)
	switch {
	case termlabel.IsFree(labels):
		home, err := os.UserHomeDir()
		if err != nil {
			return "", nil, fmt.Errorf("terminal.new --replace: home directory: %w", err)
		}
		return home, labels, nil
	case labels[termlabel.Thread] != "" && threads != nil:
		th, err := threads.Get(ctx, labels[termlabel.Thread], false)
		if err != nil {
			return "", nil, err
		}
		if th.GetWorktreePath() == "" {
			return "", nil, connect.NewError(connect.CodeFailedPrecondition, fmt.Errorf("thread %s has no checkout yet", th.GetId()))
		}
		labels[termlabel.Project] = th.GetProjectId()
		labels[termlabel.Worktree] = th.GetWorktreePath()
		return th.GetWorktreePath(), labels, nil
	case labels[termlabel.Worktree] != "":
		return labels[termlabel.Worktree], labels, nil
	}
	return "", nil, connect.NewError(connect.CodeFailedPrecondition, errors.New("terminal "+old.GetId()+" has no directory to reset to"))
}

// quickTerminal returns thread's running quick terminal, or nil.
func quickTerminal(ctx context.Context, terms TerminalBackend, thread string) (*v1.Terminal, error) {
	res, err := terms.List(ctx)
	if err != nil {
		return nil, err
	}
	for _, t := range res {
		if termlabel.IsQuick(t.GetLabels()) && t.GetLabels()[termlabel.Thread] == thread && t.GetState() != v1.TerminalState_TERMINAL_STATE_EXITED {
			return t, nil
		}
	}
	return nil, nil
}

// resetDetail is the command line that a shell in place of terminal id starts again, when it is
// not the plain shell's.
func resetDetail(ctx context.Context, terms TerminalBackend, id string) (string, error) {
	old, err := findShell(ctx, terms, id, "new --replace")
	if err != nil {
		return "", err
	}
	argv := old.GetArgv()
	if len(argv) == 0 || slices.Equal(argv, defaultShell()) {
		return "", nil
	}
	words := make([]string, len(argv))
	for i, w := range argv {
		words[i] = strconv.Quote(w)
	}
	return "It starts again: " + strings.Join(words, " "), nil
}
