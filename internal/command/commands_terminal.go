package command

import (
	"cmp"
	"context"
	"errors"
	"fmt"
	"log/slog"
	"os"
	"path/filepath"
	"reflect"
	"runtime"
	"slices"
	"strings"
	"sync"
	"text/tabwriter"
	"time"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	core "github.com/alexwaumann/code-foundry/internal/layout"
	layoutstore "github.com/alexwaumann/code-foundry/internal/store/layout"
	"github.com/alexwaumann/code-foundry/internal/termlabel"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// CreateTerminalParams is what Terminal.Create takes.
type CreateTerminalParams struct {
	Argv []string
	Cwd  string
	// Extra environment entries "KEY=VALUE" merged over the daemon's environment.
	Env    []string
	Cols   uint32
	Rows   uint32
	Labels map[string]string
}

// TerminalBackend is what the terminal.* commands need of internal/api's Terminal. A method that
// only the daemon calls takes ordinary parameters, here and in the other backends, so an action
// needs no RPC. One that a client calls too is that RPC, in its generated signature.
type TerminalBackend interface {
	Create(context.Context, CreateTerminalParams) (*v1.Terminal, error)
	Kill(ctx context.Context, id string) error
	Remove(ctx context.Context, id string) error
	Close(ctx context.Context, id string) error
	List(context.Context) ([]*v1.Terminal, error)
	Write(context.Context, *connect.Request[v1.WriteTerminalRequest]) (*connect.Response[v1.WriteTerminalResponse], error)
}

// TerminalDeps are the terminal.* commands' dependencies. terminal.new reads the
// thread (Thread) or the registered worktrees (Project) to find who owns a new shell.
type TerminalDeps struct {
	Terminal TerminalBackend
	Project  ProjectLister
	Thread   ThreadBackend
	// Workspace finds the workspace whose folder terminal.new --workspace starts in. Nil: that
	// fails with Unimplemented.
	Workspace WorkspaceLister
	// IsShell reports whether terminal id is a shell terminal.new started or an action
	// run (termlabel.IsPanel). It gates terminal.remove, which refuses other terminals
	// (those without labels) anyway. Nil: any terminal (the
	// refusal then comes from Close).
	IsShell func(id string) bool
	// AwaitOutput blocks until terminal id has printed its first output (a shell's
	// prompt; terminal.AwaitOutput) or ctx ends. terminal.new --run waits with it before
	// typing, so the line is not echoed ahead of the prompt. Nil: it types at once.
	AwaitOutput func(ctx context.Context, id string) error
	// BracketedPaste reports whether terminal id's line editor has turned on bracketed
	// paste (terminal.Store.BracketedPaste). When it has, terminal.new --run sends the
	// command as one paste and then Return, so tabs are not completion and a multi-line
	// block lands in the editor whole. Nil, or an error: the keys are typed one by one.
	BracketedPaste func(ctx context.Context, id string) (bool, error)
	// AtPrompt reports whether terminal id's shell is in its PTY's foreground now, at its
	// prompt with no job running (terminal.Store.AtPrompt). terminal.quick --run types
	// into a running quick terminal only then; otherwise, and when it fails (the
	// foreground cannot be read), a new terminal linked to the thread runs the command
	// instead. Nil: not checked, the command is typed into the quick terminal.
	AtPrompt func(ctx context.Context, id string) (bool, error)
	// Layout is the window shell's layout: a new shell gets a tab in it, and terminal.quick
	// and terminal.cycle act on it (commands_terminal_quick.go). Nil: no tab, and those two
	// fail with Unimplemented.
	Layout layoutstore.Store
	// RunWait caps that wait (0: DefaultRunWait). When it passes, the command is typed
	// anyway: a shell that has printed nothing yet still runs it, only echoed twice.
	RunWait time.Duration
}

// DefaultRunWait is how long terminal.new --run waits for a new shell's first output
// before it types the command anyway. A login shell with heavy startup files (nvm,
// conda) can take a second or two.
const DefaultRunWait = 5 * time.Second

func hasTerminal(c Context) bool { return c.ActiveTerminalID != "" }

// activeShell is whether the terminal with the keyboard is a shell of the app's: what Reset
// Terminal and Run Last Command Again act on.
func activeShell(d TerminalDeps) func(Context) bool {
	return func(c Context) bool { return hasTerminal(c) && (d.IsShell == nil || d.IsShell(c.ActiveTerminalID)) }
}

// canStartShell is terminal.new's availability: a thread or a worktree to own the shell
// (the GUI passes the selected one), or the CLI (ActiveView is empty only there), which
// sends its working directory as --here and is refused outside every registered project.
// The composer and the Pull Requests page never offer it.
func canStartShell(c Context) bool {
	return hasThread(c) || c.ActiveWorktreePath != "" || c.ActiveView == ""
}

// notInProject is how terminal.new refuses a cwd outside every registered worktree:
// "<path> is not inside a registered project" (InvalidArgument).
const notInProject = "is not inside a registered project"

// RegisterTerminal registers terminal.new, terminal.list, terminal.remove and terminal.send
// (commands_terminal_shell.go), and terminal.quick and terminal.cycle
// (commands_terminal_quick.go).
func RegisterTerminal(r *Registry, d TerminalDeps) error {
	r.SetIDLister(TerminalID, terminalIDs(d.Terminal))
	// quick serializes finding and starting a thread's quick terminal (terminal.quick, terminal.new
	// --replace of one), so a thread never gets two.
	quick := &sync.Mutex{}
	return r.RegisterAll(needs(d.Terminal, append([]Command{
		newTerminalCommand(r, d, quick),
		Command{
			Name:      "terminal.list",
			JSON:      reflect.TypeFor[pageapi.TerminalListResult](),
			NoPalette: true,
			ReadOnly:  true,
			Title:     "List Terminals",
			Description: "List every terminal with its state, working directory now, what runs in it, and labels (who it belongs to); " +
				"with a terminal, that one.",
			Category:     "Terminal",
			NoKeybinding: true,
			Args: []ArgSpec{
				{Name: "terminal", Type: String, Positional: true, ID: TerminalID, Description: "Only this terminal" + IDHelp},
				{Name: "key", Type: String, Description: "A plugin's own key for a terminal it opened: only that plugin's page reads by it"},
				{Name: "thread", Type: String, ID: ThreadID, Description: "Only the terminals of this thread" + IDHelp},
				{Name: "plugin", Type: String, Description: "Only the terminals this plugin owns"},
			},
			Run: func(ctx context.Context, uctx Context, a Args) (Result, error) {
				// One read, which the text shows and --json is. It has no command lines (what runs
				// in a terminal), so the text says only whether something runs.
				list, err := readOnce[pageapi.TerminalListResult](ctx, r, uctx, "terminal.list", a, nil)
				if err != nil {
					return Result{}, err
				}
				var sb strings.Builder
				tw := tabwriter.NewWriter(&sb, 0, 4, 2, ' ', 0)
				_, _ = fmt.Fprintln(tw, "ID\tSTATE\tCWD\tBUSY\tLABELS")
				for _, t := range list.Items {
					busy := "-"
					if t.Busy {
						busy = "yes"
					}
					_, _ = fmt.Fprintf(tw, "%s\t%s\t%s\t%s\t%s\n", t.ID, pageTerminalState(t, "exited %d"), cmp.Or(t.LiveCwd, t.Cwd), busy, pageLabels(t.Labels))
				}
				_ = tw.Flush()
				return Result{Message: strings.TrimRight(sb.String(), "\n"), JSON: list}, nil
			},
		},
		removeTerminalCommand(d),
		sendTerminalCommand(d),
	}, terminalLayoutCommands(d, quick)...)...)...)
}

// terminalArg is the terminal a verb acts on: the active one in the app.
func terminalArg(required bool) ArgSpec {
	return ArgSpec{Name: "terminal", Type: String, Required: required, Positional: true, Context: ContextTerminal, ID: TerminalID, Description: "Terminal id" + IDHelp}
}

// newTerminalCommand is terminal.new: a shell of a thread or a worktree, of nobody (--no-thread),
// or in place of another one (--replace). A plugin's page opens one of its own by a key, which
// the plugin store answers (internal/store/plugin companion.go); the command refuses it.
func newTerminalCommand(r *Registry, d TerminalDeps, quick *sync.Mutex) Command {
	return Command{
		Name:  "terminal.new",
		JSON:  terminalJSON,
		Title: "New Terminal",
		Description: "Start a shell (or argv) that belongs to the active thread (--thread: that one), else to the active worktree, " +
			"else to the registered worktree containing --cwd (from the CLI: the working directory). " +
			"It starts in --cwd, else in the CLI's working directory when that chose the owner, else in the thread's or worktree's directory. " +
			"With --workspace it starts in that workspace's folder (its root, else the folder the app keeps for it), and without a thread it belongs to the main checkout of the workspace's first registered project. " +
			"With --no-thread it belongs to nothing and starts in the home folder: it ends when it exits or is closed, never because a thread or project goes. " +
			"With --replace it takes the place of a shell: a fresh one in its owner's folder (the thread's checkout, the worktree, or the home folder), " +
			"with the old one's labels (a quick terminal stays the thread's quick terminal) and replaces=<old id>, so a tab showing the old one follows it; the old one is closed. " +
			"With --run, a command line is typed into it once it has printed its prompt (the shell stays open).",
		Category:    "Terminal",
		Keybindings: []string{"cmd+t"},
		Rows: []Row{{
			Args: map[string]string{"no-thread": "true"}, Title: "New Terminal in Home Folder",
			// No key of its own: cmd+t opens one where no thread is in context (the app's presenter),
			// and cmd+shift+t reopens a closed tab.
		}, {
			Args: map[string]string{"replace": activeWord}, Title: "Reset Terminal", When: activeShell(d),
			Description: "Close the shell with the keyboard and start a fresh one in its place, in its owner's folder.",
		}},
		Args: []ArgSpec{
			{Name: "key", Type: String, Description: "A plugin's own key for its terminal: only the plugin's page opens one by it, and gets the one it opened before"},
			{Name: "thread", Type: String, Context: ContextThread, ID: ThreadID, Description: "The thread it belongs to (default: the thread this runs in, $CODE_FOUNDRY_THREAD; in the app: the active one)" + IDHelp},
			{Name: "no-thread", Type: Bool, Description: "A shell of nobody, in the home folder"},
			{Name: "cwd", Type: Path, Description: "Working directory; without a thread or worktree context, its registered worktree owns the shell"},
			{Name: "workspace", Type: String, Description: "A workspace's id or name: the shell starts in its folder, and without a thread belongs to the main checkout of its first registered project"},
			notForPages(ArgSpec{Name: "argv", Type: String, Description: `Command line, split like a shell would (e.g. "claude --model opus")`}),
			{Name: "run", Type: String, Description: "A command line typed into the new shell once it has printed its prompt, then Return; " +
				"the shell stays open after it. A multi-line value is pasted whole where the shell supports bracketed paste, else typed line by line"},
			notForPages(ArgSpec{Name: "replace", Type: String, ID: TerminalID, Description: "The shell it takes the place of" + IDHelp}),
			{Name: "here", Type: Path, DefaultToCwd: true, CLIOnly: true, Description: "Where the CLI runs: without a thread, worktree or --cwd, " +
				"the registered worktree containing it owns the shell, which starts there (CLI default: the working directory)"},
			notForPages(terminalPaneArg),
			focusArg,
		},
		// Its rows need no thread (--no-thread) or are a shell's (--replace): only the call
		// without arguments needs a thread or a worktree to own the shell.
		CallWhen: canStartShell,
		CallDetail: func(ctx context.Context, _ Context, a Args) (string, error) {
			if a.String("replace") == "" {
				return "", nil
			}
			return resetDetail(ctx, d.Terminal, a.String("replace"))
		},
		Asks: newTerminalAsk(d),
		Run: func(ctx context.Context, c Context, a Args) (Result, error) {
			if a.String("key") != "" {
				return Result{}, InvalidArg("key", "a key names a plugin's own terminal: only that plugin's page opens one by it")
			}
			if err := workspaceAlone(a); err != nil {
				return Result{}, err
			}
			argv, err := a.Words("argv")
			if err != nil {
				return Result{}, err
			}
			run, err := runInput(a.String("run"))
			if err != nil {
				return Result{}, err
			}
			if old := a.String("replace"); old != "" {
				return replaceShell(ctx, r, d, quick, a, old, argv, run)
			}
			if len(argv) == 0 {
				argv = defaultShell()
			}
			if a.Bool("no-thread") {
				return freeShell(ctx, r, d, c, a, argv, run)
			}
			owner, err := newShellOwner(ctx, d, c, a)
			if err != nil {
				return Result{}, err
			}
			t, err := d.Terminal.Create(ctx, CreateTerminalParams{
				Argv: argv, Cwd: owner.cwd, Labels: termlabel.Shell(owner.thread, owner.project, owner.worktree),
			})
			if err != nil {
				return Result{}, err
			}
			msg := "created terminal " + t.GetId()
			tab, err := openTerminalTab(ctx, d.Layout, c, owner.thread, t.GetId(), a.String("pane"), wantsFocus(c, a))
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
		},
	}
}

// removeTerminalCommand is terminal.remove: a terminal goes, its process ended first if it runs.
// A shell or an action's run is closed as its tab's close does (SIGHUP, then SIGKILL); any other
// terminal that still runs is killed, which asks first, as Kill Terminal did.
func removeTerminalCommand(d TerminalDeps) Command {
	return Command{
		Name: "terminal.remove",
		// worktree.list: a terminal that runs holds its checkout from cleanup (cleanup.heldBy).
		Page:  &PageAction{Changes: []string{"layout.get", "terminal.list", "terminal.text", "worktree.list"}},
		JSON:  NoJSON,
		Title: "Close Terminal",
		Description: "Remove a terminal, ending its process first if it runs (SIGHUP, then SIGKILL after a grace period). " +
			"A terminal that is neither a shell nor an action's run asks first while it runs.",
		Category:      "Terminal",
		Args:          []ArgSpec{terminalArg(true)},
		When:          hasTerminal,
		Confirm:       "End {terminal}?",
		ConfirmDetail: "Its program is still running in it.",
		ConfirmIf: func(ctx context.Context, _ Context, a Args) bool {
			t, err := findTerminal(ctx, d.Terminal, a.String("terminal"))
			return err == nil && t.GetState() != v1.TerminalState_TERMINAL_STATE_EXITED && !closable(d, t)
		},
		DynamicConfirm: func(ctx context.Context, _ Context, a Args) (string, string) {
			name, running := killTerminalName(ctx, d.Terminal, a.String("terminal"))
			return "End " + name + "?", cmp.Or(running, "Its program") + " is still running in it."
		},
		ConfirmLabel: "End terminal",
		Run: func(ctx context.Context, _ Context, a Args) (Result, error) {
			id := a.String("terminal")
			t, err := findTerminal(ctx, d.Terminal, id)
			if err != nil {
				return Result{}, err
			}
			var msg string
			switch {
			case t.GetState() == v1.TerminalState_TERMINAL_STATE_EXITED:
				if err := d.Terminal.Remove(ctx, id); err != nil {
					return Result{}, err
				}
				msg = "removed terminal " + id
			case closable(d, t):
				if err := d.Terminal.Close(ctx, id); err != nil {
					return Result{}, err
				}
				msg = "closed terminal " + id
			default:
				if err := d.Terminal.Kill(ctx, id); err != nil {
					return Result{}, err
				}
				if err := d.Terminal.Remove(ctx, id); err != nil && connect.CodeOf(err) != connect.CodeNotFound {
					return Result{}, fmt.Errorf("killed terminal %s, but could not remove it: %w", id, err)
				}
				msg = "killed and removed terminal " + id
			}
			if err := dropTerminalTab(ctx, d, t); err != nil {
				return Result{}, fmt.Errorf("%s, but its tab is still open: %w", msg, err)
			}
			return Result{Message: msg}, nil
		},
	}
}

// dropTerminalTab closes the tab of terminal t, which is gone, so that the reply comes after the
// layout has it closed. The daemon's layout glue closes it too once it hears of the removal, but
// later, and then finds nothing to do. A quick terminal has no tab, and a shell that replaced t
// (terminal.new --replace) takes its tab over: both are the glue's.
func dropTerminalTab(ctx context.Context, d TerminalDeps, t *v1.Terminal) error {
	if d.Layout == nil || termlabel.IsQuick(t.GetLabels()) {
		return nil
	}
	all, err := d.Terminal.List(ctx)
	if err != nil {
		return err
	}
	for _, o := range all {
		if o.GetLabels()[termlabel.Replaces] == t.GetId() {
			return nil
		}
	}
	_, err = d.Layout.Apply(ctx, &core.DropTerminal{Terminal: t.GetId()}, layoutstore.ApplyOptions{})
	return err
}

// closable is whether terminal t ends as a tab's close ends it: a shell or an action's run.
func closable(d TerminalDeps, t *v1.Terminal) bool {
	if d.IsShell != nil {
		return d.IsShell(t.GetId())
	}
	return termlabel.IsPanel(t.GetLabels())
}

// RunningIn is the command line that runs in terminal t, "" for none: a shell's job (none at its
// prompt), or the program of a terminal that is no shell, until it ends. isShell says which.
func RunningIn(t *v1.Terminal, isShell bool) string {
	switch {
	case t.GetState() == v1.TerminalState_TERMINAL_STATE_EXITED:
		return ""
	case isShell:
		return strings.TrimSpace(t.GetForeground())
	}
	return cmp.Or(strings.TrimSpace(t.GetForeground()), strings.Join(t.GetArgv(), " "))
}

// atPrompt is whether running quick terminal id may be typed into: its shell is at its
// prompt (TerminalDeps.AtPrompt). A failed read is busy: the safe side.
func atPrompt(ctx context.Context, d TerminalDeps, id string) bool {
	if d.AtPrompt == nil {
		return true
	}
	at, err := d.AtPrompt(ctx, id)
	if err != nil {
		slog.WarnContext(ctx, "terminal.quick --run: could not read the quick terminal's foreground job, running in a new terminal", "terminal", id, "err", err)
		return false
	}
	return at
}

// runInput is terminal.new --run's value as the text to enter: CRLF becomes LF and
// trailing blank lines and spaces are dropped. Control characters other than tab and
// newline are refused (a code block has none, and an ESC or ^C typed into a shell does
// things; an ESC could also end a bracketed paste early). Empty or blank: nothing to type.
func runInput(s string) (string, error) {
	s = strings.ReplaceAll(s, "\r\n", "\n")
	s = strings.TrimRight(s, "\n\t ")
	if strings.TrimSpace(s) == "" {
		return "", nil
	}
	for _, r := range s {
		if (r < 0x20 && r != '\t' && r != '\n') || r == 0x7f {
			return "", InvalidArg("run", "the command has a control character (%U)", r)
		}
	}
	return s, nil
}

// Bracketed paste's start and end (mode 2004).
const (
	pasteStart = "\x1b[200~"
	pasteEnd   = "\x1b[201~"
)

// runKeys is the bytes that enter text (runInput's) into a shell. With bracketed paste
// on, one paste and Return: the line editor inserts it as is, tabs and newlines
// included, and Return runs the whole buffer. Without it, typed: each newline becomes
// Return (CR, what the Enter key sends) and one Return ends it; a tab is the Tab key
// there (completion), which only bracketed paste avoids.
func runKeys(text string, bracketed bool) []byte {
	if bracketed {
		return []byte(pasteStart + text + pasteEnd + "\r")
	}
	return []byte(strings.ReplaceAll(text, "\n", "\r") + "\r")
}

// typeRun waits (up to RunWait) for shell id's first output, then enters text into it
// (runKeys: pasted when the shell reads bracketed pastes). When the wait times out the
// text is typed anyway; any other failure of the wait (the shell exited, the caller went
// away) is an error, and the shell stays.
func typeRun(ctx context.Context, d TerminalDeps, id, text string) error {
	if d.AwaitOutput != nil {
		wait := cmp.Or(d.RunWait, DefaultRunWait)
		wctx, cancel := context.WithTimeout(ctx, wait)
		err := d.AwaitOutput(wctx, id)
		cancel()
		switch {
		case err == nil:
		case errors.Is(err, context.DeadlineExceeded) && ctx.Err() == nil:
			slog.WarnContext(ctx, "terminal.new --run: no output from the shell in time, typing anyway", "terminal", id, "wait", wait)
		default:
			return fmt.Errorf("created terminal %s, but could not run the command: %w", id, err)
		}
	}
	bracketed := false
	if d.BracketedPaste != nil {
		on, err := d.BracketedPaste(ctx, id)
		bracketed = err == nil && on
	}
	if _, err := d.Terminal.Write(ctx, connect.NewRequest(&v1.WriteTerminalRequest{Id: id, Data: runKeys(text, bracketed)})); err != nil {
		return fmt.Errorf("created terminal %s, but could not run the command: %w", id, err)
	}
	return nil
}

// pageTerminalState is "running", or exited with its code in exited's words.
func pageTerminalState(t pageapi.Terminal, exited string) string {
	if t.State == "exited" && t.ExitCode != nil {
		return fmt.Sprintf(exited, *t.ExitCode)
	}
	return string(t.State)
}

// pageLabels is "k=v" pairs in the read's order (sorted by name), or "-".
func pageLabels(l []pageapi.TerminalLabel) string {
	if len(l) == 0 {
		return "-"
	}
	parts := make([]string, len(l))
	for i, x := range l {
		parts[i] = x.Name + "=" + x.Value
	}
	return strings.Join(parts, " ")
}

// newShellOwner is who owns the shell terminal.new starts without --no-thread or --replace, and
// where it starts: in a workspace's folder with --workspace, else as shellOwner decides.
func newShellOwner(ctx context.Context, d TerminalDeps, c Context, a Args) (owner, error) {
	ref := strings.TrimSpace(a.String("workspace"))
	if ref == "" {
		return shellOwner(ctx, d.Project, d.Thread, c, a.Path("cwd"), a.Path("here"),
			"terminal.new needs a thread, a worktree, or --cwd inside a registered project")
	}
	return workspaceShellOwner(ctx, d, c, ref)
}

// workspaceAlone refuses terminal.new --workspace with another place for the shell.
func workspaceAlone(a Args) error {
	if strings.TrimSpace(a.String("workspace")) == "" {
		return nil
	}
	for _, other := range []string{"cwd", "no-thread", "replace", "key"} {
		if a.Given(other) {
			return InvalidArg("workspace", "the workspace's folder is where it starts: not with --%s", other)
		}
	}
	return nil
}

// workspaceShellOwner is who owns a shell in the folder of workspace ref (terminal.new
// --workspace): the thread that asks for it, else the main checkout of the workspace's first
// registered project. A shell belongs to a thread or a checkout, so that it goes with them, and
// a workspace's folder is neither. The folder is the workspace's, never a path the caller names.
func workspaceShellOwner(ctx context.Context, d TerminalDeps, c Context, ref string) (owner, error) {
	if d.Workspace == nil {
		return owner{}, connect.NewError(connect.CodeUnimplemented, errors.New("terminal.new --workspace is not available here"))
	}
	w, err := findWorkspace(ctx, d.Workspace, ref)
	if err != nil {
		return owner{}, err
	}
	dir := workspaceFolder(w)
	switch {
	case dir == "":
		return owner{}, connect.NewError(connect.CodeFailedPrecondition, fmt.Errorf("workspace %s has no folder", w.GetName()))
	case w.GetRootMissing():
		return owner{}, connect.NewError(connect.CodeFailedPrecondition, fmt.Errorf("workspace %s's folder %s is missing: workspace edit --root sets where it went", w.GetName(), dir))
	}
	if c.ActiveThreadID != "" {
		return shellOwner(ctx, d.Project, d.Thread, c, dir, "", "")
	}
	projects, err := d.Project.List(ctx)
	if err != nil {
		return owner{}, err
	}
	for _, id := range w.GetMembers() {
		if i := slices.IndexFunc(projects, func(p *v1.Project) bool { return p.GetId() == id }); i >= 0 {
			return owner{project: id, worktree: mainCheckout(projects[i]), cwd: dir}, nil
		}
	}
	return owner{}, connect.NewError(connect.CodeFailedPrecondition, fmt.Errorf("workspace %s has no registered project to own a shell", w.GetName()))
}

// mainCheckout is the path of project p's main checkout: its folder, for one without Git.
func mainCheckout(p *v1.Project) string {
	for _, w := range p.GetWorktrees() {
		if w.GetIsMain() {
			return w.GetPath()
		}
	}
	return p.GetPath()
}

// owner is who a new shell belongs to (its labels) and where it starts.
type owner struct {
	thread, project, worktree string
	cwd                       string
}

// shellOwner decides who owns a shell terminal.new starts (and an action run action.run
// starts), in this order: the active thread; the active worktree (ActiveWorktreePath,
// matched with ActiveProjectID when given, else the registered worktree containing it); the
// registered worktree containing cwd, else here (the CLI's working directory). The shell
// starts in cwd, else in here when here chose the owner, else in the thread's worktree or
// the context's worktree path. Without any of them it fails with missing.
func shellOwner(ctx context.Context, projects ProjectLister, threads ThreadBackend, c Context, cwd, here, missing string) (owner, error) {
	if c.ActiveThreadID != "" {
		s, err := threads.Get(ctx, c.ActiveThreadID, false)
		if err != nil {
			return owner{}, err
		}
		if cwd == "" && s.GetWorktreePath() == "" {
			// Its worktree is still being made, or its setup failed before it was.
			return owner{}, connect.NewError(connect.CodeFailedPrecondition, fmt.Errorf("thread %s has no checkout yet", s.GetId()))
		}
		return owner{thread: s.GetId(), project: s.GetProjectId(), worktree: s.GetWorktreePath(), cwd: cmp.Or(cwd, s.GetWorktreePath())}, nil
	}
	path, start := c.ActiveWorktreePath, cmp.Or(cwd, c.ActiveWorktreePath)
	if path == "" {
		path = cmp.Or(cwd, here)
		start = path
	}
	if path == "" {
		return owner{}, InvalidArg("cwd", "%s", missing)
	}
	res, err := projects.List(ctx)
	if err != nil {
		return owner{}, err
	}
	projectID, wt, ok := ownerWorktree(res, c.ActiveProjectID, c.ActiveWorktreePath, realPath(path))
	if !ok {
		return owner{}, InvalidArg("cwd", "%s %s", path, notInProject)
	}
	return owner{project: projectID, worktree: wt, cwd: start}, nil
}

// ownerWorktree returns the registered worktree at wtPath (in project projectID when that is
// given), else the deepest registered worktree containing path.
func ownerWorktree(projects []*v1.Project, projectID, wtPath, path string) (string, string, bool) {
	var bestProject, best string
	for _, r := range projects {
		for _, w := range r.GetWorktrees() {
			if wtPath != "" && w.GetPath() == wtPath && (projectID == "" || r.GetId() == projectID) {
				return r.GetId(), w.GetPath(), true
			}
			if path != "" && within(path, w.GetPath()) && len(w.GetPath()) > len(best) {
				bestProject, best = r.GetId(), w.GetPath()
			}
		}
	}
	return bestProject, best, best != ""
}

// foldCase is whether paths compare case-insensitively: macOS volumes (APFS, HFS+) are
// case-insensitive by default, and EvalSymlinks keeps the case it was given.
var foldCase = runtime.GOOS == "darwin"

// within reports whether path is root or inside it. Both are absolute and clean.
func within(path, root string) bool {
	if root == "" {
		return false
	}
	if foldCase {
		path, root = strings.ToLower(path), strings.ToLower(root)
	}
	return path == root || strings.HasPrefix(path, strings.TrimSuffix(root, "/")+"/")
}

// realPath resolves symlinks in p the way the project store stores paths (/tmp is
// /private/tmp on macOS). A path that does not exist (yet) is resolved through its
// nearest existing ancestor, with the missing rest appended.
func realPath(p string) string {
	if p == "" {
		return ""
	}
	p = filepath.Clean(p)
	var rest []string
	for dir := p; ; dir = filepath.Dir(dir) {
		if r, err := filepath.EvalSymlinks(dir); err == nil {
			return filepath.Join(append([]string{r}, rest...)...)
		}
		if parent := filepath.Dir(dir); parent == dir {
			return p
		}
		rest = append([]string{filepath.Base(dir)}, rest...)
	}
}

// defaultShell is the user's login shell, as a terminal emulator would start it.
func defaultShell() []string {
	sh := os.Getenv("SHELL")
	if sh == "" {
		sh = "/bin/zsh"
	}
	return []string{sh, "-l"}
}

// killTerminalName is how terminal.remove's question names terminal id: its title label (a
// plugin's), its action's name, or the job running in it, quoted; else the id (unknown,
// idle with none of those, or the list failed). The tab's manual name is the GUI's only. running
// is the command line that runs in it ("clock --watch"), "" when the list has none.
func killTerminalName(ctx context.Context, b TerminalBackend, id string) (name, running string) {
	res, err := b.List(ctx)
	if err != nil {
		return id, ""
	}
	for _, t := range res {
		if t.GetId() != id {
			continue
		}
		running = cmp.Or(strings.TrimSpace(t.GetForeground()), strings.Join(t.GetArgv(), " "))
		l := t.GetLabels()
		if name := cmp.Or(strings.TrimSpace(l[termlabel.Title]), strings.TrimSpace(l[termlabel.ActionName]), strings.TrimSpace(t.GetForeground())); name != "" {
			return quoted(name), running
		}
		return id, running
	}
	return id, ""
}
