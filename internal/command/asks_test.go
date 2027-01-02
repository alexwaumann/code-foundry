package command_test

import (
	"context"
	"errors"
	"maps"
	"os"
	"slices"
	"strings"
	"testing"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/command/commandtest"
	"github.com/alexwaumann/code-foundry/internal/store/request"
	"github.com/alexwaumann/code-foundry/internal/termlabel"
)

// userQueue is a queue that keeps what it is asked. Every thread is sandboxed but s-free.
type userQueue struct {
	asked   []request.Ask
	allowed bool // for the thread already
	err     error
	// read is the question before a read of a terminal, nil for none; readErr, when set, fails
	// that look-up.
	read    *request.Ask
	readErr error
}

func (q *userQueue) ReadAsk(_ context.Context, _, id string) (*request.Ask, error) {
	if q.readErr != nil {
		return nil, q.readErr
	}
	if q.read == nil {
		return nil, nil
	}
	a := *q.read
	a.Read = &request.Read{Terminal: id}
	return &a, nil
}

func (q *userQueue) Sandboxed(thread string) bool { return thread != "s-free" }

func (q *userQueue) Ask(_ context.Context, a request.Ask) (request.Request, error) {
	if q.err != nil {
		return request.Request{}, q.err
	}
	q.asked = append(q.asked, a)
	r := request.Request{ID: "rq-1", Ask: a, State: request.Pending}
	if q.allowed {
		r.State = request.Running
	}
	return r, nil
}

func (q *userQueue) take() *request.Ask {
	if len(q.asked) == 0 {
		return nil
	}
	a := q.asked[len(q.asked)-1]
	q.asked = nil
	return &a
}

// byThread is a call with the credential of thread id.
func byThread(id string) command.Context { return command.Context{ActiveThreadID: id}.ByAgent(id) }

type askingFixture struct {
	reg   *command.Registry
	queue *userQueue
	term  *commandtest.Terminal
	act   *commandtest.Action
}

func newAskingFixture(t *testing.T) askingFixture {
	t.Helper()
	shell := os.Getenv("SHELL")
	if shell == "" {
		shell = "/bin/zsh"
	}
	f := askingFixture{reg: newRegistry(), queue: &userQueue{}, act: &commandtest.Action{Actions: []*v1.Action{{Id: "a1", ProjectId: "r1", Name: "test", Command: "make test"}}},
		term: &commandtest.Terminal{Terminals: []*v1.Terminal{
			{Id: "t-shell", Argv: []string{shell, "-l"}, Cwd: actFeat, LastCommand: "make release", Labels: termlabel.Shell("s-1", "r1", actFeat)},
			{Id: "t-dev", Argv: []string{"make", "dev"}, Cwd: actFeat, Labels: termlabel.Shell("s-1", "r1", actFeat)},
			{Id: "t-cmd", Argv: []string{shell, "-lc", "npm init"}, Cwd: actFeat, Labels: termlabel.CommandTerminal("s-1", "r1", actFeat, "rq-0", "npm init")},
			{Id: "t-cmd2", Argv: []string{shell, "-lc", "npm init"}, Cwd: actFeat, Labels: termlabel.CommandTerminal("s-2", "r1", actFeat, "rq-9", "npm init")},
			{Id: "t-plugin", Argv: []string{"htop"}, Cwd: actFeat, Labels: termlabel.PluginTerminal("top", "Top")},
			{Id: "t-vim", Argv: []string{shell, "-l"}, Cwd: actFeat, Title: "\u202enotes", Foreground: "vim notes.md", Labels: termlabel.Shell("s-1", "r1", actFeat)},
			{Id: "t-done", Argv: []string{shell, "-l"}, Cwd: actFeat, State: v1.TerminalState_TERMINAL_STATE_EXITED, Labels: termlabel.Shell("s-1", "r1", actFeat)},
		}}}
	projects := &commandtest.Project{Projects: actionProjects}
	threads := &commandtest.Thread{Current: &v1.Thread{ProjectId: "r1", WorktreePath: actFeat}}
	if err := errors.Join(
		command.RegisterTerminal(f.reg, command.TerminalDeps{Terminal: f.term, Project: projects, Thread: threads,
			Workspace: workspaceList{{Id: "w-1", Name: "Login", Members: []string{"r1"}, RootPath: actLib}}}),
		command.RegisterAction(f.reg, command.ActionDeps{Action: f.act, Project: projects, Thread: threads}),
	); err != nil {
		t.Fatal(err)
	}
	f.reg.SetUserQueue(f.queue)
	return f
}

// ran is how much the terminals and the actions were told to do.
func (f askingFixture) ran() int {
	n := 0
	for _, c := range slices.Concat(f.term.Requests(), f.act.Requests()) {
		switch c.(type) {
		case command.CreateTerminalParams, *v1.WriteTerminalRequest, command.CreateActionParams, command.UpdateActionParams:
			n++
		}
	}
	return n
}

// The commands that ask the user before they run for a thread, and those that ask in every
// thread (and, of the first, plugin.enable and plugin.install when it is the user's consent). Taking one off lets a sandboxed thread past its sandbox, or speak for the user;
// adding one has the user asked more often. Both are the user's decision
// (docs/PLUGIN-ACTIONS.md "What asks first").
var (
	asksInSandbox = []string{"action.add", "action.edit", "plugin.enable", "plugin.install", "plugin.update", "pr.task", "settings.reset", "settings.set",
		"skill.enable", "skill.install", "skill.setup", "skill.update", "terminal.new", "terminal.quick", "terminal.send", "terminal.text", "thread.edit", "thread.new"}
	asksAnyThread = []string{"app.restart", "daemon.stop", "plugin.uninstall", "project.delete", "project.remove", "thread.remove", "undo.run", "workspace.edit", "workspace.remove"}
)

func TestCommandsThatAskTheUser(t *testing.T) {
	f := newFixture(t)
	var sandboxed, any []string
	for _, l := range f.reg.Declared() {
		switch c, _ := f.reg.Get(l.Name); {
		case c.Asks == nil:
		case c.AsksUnsandboxed:
			any = append(any, l.Name)
		default:
			sandboxed = append(sandboxed, l.Name)
		}
	}
	slices.Sort(sandboxed)
	slices.Sort(any)
	if !slices.Equal(sandboxed, asksInSandbox) || !slices.Equal(any, asksAnyThread) {
		t.Errorf("asked in a sandbox: %q\nwant %q\nasked in every thread: %q\nwant %q", sandboxed, asksInSandbox, any, asksAnyThread)
	}
}

// Whose call waits for the user, and what does not answer for them: whatever a thread says
// with its call, and a page's yes.
func TestWhoAsksTheUser(t *testing.T) {
	yes, confirmed := command.Yes("page"), command.Confirmed(true)
	orphan := command.Context{}.ByAgent("")
	page := func(thread string) command.Context {
		return command.Context{ActiveThreadID: thread, ActiveWorktreePath: actFeat, Window: true, Origin: command.OriginPage}
	}
	tests := []struct {
		name string
		ctx  command.Context
		opts []command.InvokeOption
		want string // "queued", "runs", "dialog" or "refused"
	}{
		{"a sandboxed thread", byThread("s-1"), nil, "queued"},
		{"with its own --yes", byThread("s-1"), []command.InvokeOption{confirmed}, "queued"},
		{"with yes", byThread("s-1"), []command.InvokeOption{yes}, "queued"},
		{"with both", byThread("s-1"), []command.InvokeOption{yes, confirmed}, "queued"},
		{"a thread without a sandbox", byThread("s-free"), nil, "runs"},
		{"an agent of no thread", orphan, []command.InvokeOption{confirmed}, "refused"},
		{"the user's window", command.Context{ActiveThreadID: "s-1", Window: true, ActiveView: "thread"}, nil, "runs"},
		{"the user's terminal", command.Context{ActiveThreadID: "s-1", Origin: command.OriginCLI}, nil, "runs"},
		{"an installed plugin", command.Context{ActiveThreadID: "s-1", Window: true, Origin: command.OriginPlugin}, nil, "runs"},
		{"a page of a sandboxed thread", page("s-1"), nil, "dialog"},
		{"with the page's yes", page("s-1"), []command.InvokeOption{yes}, "dialog"},
		{"a page of no thread", page(""), []command.InvokeOption{yes}, "dialog"},
		{"once the user agreed", page("s-1"), []command.InvokeOption{confirmed}, "runs"},
		{"a page of a thread without a sandbox", page("s-free"), nil, "runs"},
		{"what the user allowed", byThread("s-1"), []command.InvokeOption{command.Allowed()}, "runs"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			f := newAskingFixture(t)
			_, err := f.reg.Invoke(t.Context(), tt.ctx, "terminal.new", map[string]string{"run": "make release", "cwd": actFeat}, tt.opts...)
			got := "runs"
			switch {
			case asked(err) != nil:
				got = "dialog"
			case connect.CodeOf(err) == connect.CodePermissionDenied:
				got = "refused"
			case err != nil:
				t.Fatal(err)
			case f.queue.take() != nil:
				got = "queued"
			}
			if got != tt.want {
				t.Errorf("%s, want %s (%v)", got, tt.want, err)
			}
			if n := f.ran(); (n > 0) != (tt.want == "runs") {
				t.Errorf("%d calls of the terminals", n)
			}
		})
	}
	t.Run("without a queue it is refused", func(t *testing.T) {
		f := newAskingFixture(t)
		f.reg.SetUserQueue(nil)
		_, err := f.reg.Invoke(t.Context(), byThread("s-1"), "terminal.new", map[string]string{"run": "make"}, confirmed)
		if connect.CodeOf(err) != connect.CodePermissionDenied || f.ran() > 0 {
			t.Errorf("err = %v", err)
		}
	})
}

// What each call asks: the user reads what runs, and what runs is resolved when it is asked.
func TestWhatIsAsked(t *testing.T) {
	shell := os.Getenv("SHELL")
	if shell == "" {
		shell = "/bin/zsh"
	}
	home, _ := os.UserHomeDir()
	run := func(cwd string, argv ...string) *request.Run {
		r := &request.Run{Argv: argv, Cwd: cwd, Project: "r1", Worktree: actFeat}
		if cwd == home {
			r.Project, r.Worktree = "", ""
		}
		return r
	}
	tests := []struct {
		name, command string
		args          map[string]string
		shows         string // the box
		note          string // in the note
		run           *request.Run
		call          map[string]string // the arguments of the call, "" for none
	}{
		{"a command line", "terminal.new", map[string]string{"run": "make release\n"}, "make release", "Runs in " + actFeat + ", in a terminal of its own, which the thread can type into.", run(actFeat, shell, "-lc", "make release"), nil},
		{"a program", "terminal.new", map[string]string{"argv": "git commit -m 'a b'"}, "git commit -m 'a b'", "Runs in", run(actFeat, "git", "commit", "-m", "a b"), nil},
		{"in another folder", "terminal.new", map[string]string{"run": "make", "cwd": actLib}, "make", "Runs in " + actLib, run(actLib, shell, "-lc", "make"), nil},
		{"in the home folder", "terminal.new", map[string]string{"no-thread": "true", "run": "brew install jq"}, "brew install jq", "Runs in ~,", run(home, shell, "-lc", "brew install jq"), nil},
		// A workspace's folder is asked about as any other folder of the thread's is.
		{"in a workspace's folder", "terminal.new", map[string]string{"run": "make", "workspace": "login"}, "make", "Runs in " + actLib, run(actLib, shell, "-lc", "make"), nil},
		{"the last command again", "terminal.send", map[string]string{"terminal": "t-shell"}, "make release", "outside the sandbox", nil,
			map[string]string{"terminal": "t-shell", "run": "make release"}},
		{"a line for a shell", "terminal.send", map[string]string{"terminal": "t-shell", "run": "ls"}, "ls", "does not get its output", nil,
			map[string]string{"terminal": "t-shell", "run": "ls"}},
		{"text for a shell", "terminal.send", map[string]string{"terminal": "t-shell", "text": "rm -rf build\n"}, "rm -rf build\n", "It goes to the terminal in " + actFeat + ", where " + shell + " -l runs. What is typed there can run a command", nil,
			map[string]string{"terminal": "t-shell", "text": "rm -rf build\n"}},
		{"keys for a shell", "terminal.send", map[string]string{"terminal": "t-shell", "keys": "Up Enter"}, "up enter", "outside the sandbox", nil,
			map[string]string{"terminal": "t-shell", "keys": "Up Enter"}},
		{"text for another thread's command", "terminal.send", map[string]string{"terminal": "t-cmd2", "text": "y\n"}, "y\n", "where " + shell + " -lc 'npm init' runs", nil,
			map[string]string{"terminal": "t-cmd2", "text": "y\n"}},
		{"keys for a plugin's terminal", "terminal.send", map[string]string{"terminal": "t-plugin", "keys": "ctrl-c"}, "ctrl-c", "where htop runs", nil,
			map[string]string{"terminal": "t-plugin", "keys": "ctrl-c"}},
		// What gets the keys is the program that runs in the shell now, under the title it set.
		{"keys for a program in a shell", "terminal.send", map[string]string{"terminal": "t-vim", "keys": "escape"}, "escape", "the terminal \u201c<U+202E>notes\u201d in " + actFeat + ", where vim notes.md runs", nil,
			map[string]string{"terminal": "t-vim", "keys": "escape"}},
		{"a shell's program again", "terminal.new", map[string]string{"replace": "t-dev"}, "make dev", "Runs in " + actFeat + ", in a terminal of its own, which the thread can type into.", run(actFeat, "make", "dev"), nil},
		{"in the quick terminal", "terminal.quick", map[string]string{"run": "make"}, "make", "Runs in " + actFeat, run(actFeat, shell, "-lc", "make"), nil},
		{"a new action", "action.add", map[string]string{"name": "ship", "command": "make ship", "on-worktree-create": "true"}, "make ship", "also runs by itself", nil,
			map[string]string{"name": "ship", "command": "make ship", "icon": "play", "project": "r1", "mode": "terminal", "on-worktree-create": "true"}},
		{"an action's command", "action.edit", map[string]string{"action": "test", "command": "make ship"}, "make ship", "without asking", nil,
			map[string]string{"action": "a1", "command": "make ship", "project": "r1"}},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			f := newAskingFixture(t)
			args := maps.Clone(tt.args)
			args["reason"] = " to see\nwhether it\u202e works "
			res, err := f.reg.Invoke(t.Context(), byThread("s-1"), tt.command, args, command.Confirmed(true))
			if err != nil {
				t.Fatal(err)
			}
			a := f.queue.take()
			if a == nil || f.ran() > 0 {
				t.Fatalf("asked %+v, %d calls", a, f.ran())
			}
			if a.Thread != "s-1" || a.Action != tt.command || a.Command != tt.shows || a.Reason != "To see whether it works." || !strings.Contains(a.Note, tt.note) {
				t.Errorf("asked %+v", a)
			}
			if a.Title == "" || a.Summary == "" || a.Allow == "" || a.Deny == "" {
				t.Errorf("words are missing: %+v", a)
			}
			if tt.run != nil && (a.Run == nil || !slices.Equal(a.Run.Argv, tt.run.Argv) || a.Run.Cwd != tt.run.Cwd || a.Run.Project != tt.run.Project || a.Run.Worktree != tt.run.Worktree) {
				t.Errorf("runs %+v, want %+v", a.Run, tt.run)
			}
			if tt.call != nil && (a.Call == nil || a.Call.Command != tt.command || !maps.Equal(a.Call.Args, tt.call)) {
				t.Errorf("calls %+v, want %v", a.Call, tt.call)
			}
			if j, ok := res.JSON.(command.AskedResult); !ok || j.RequestID != "rq-1" || j.State != "pending" || !strings.Contains(res.Message, "waits for the user's yes (request rq-1)") {
				t.Errorf("it is told %q, %+v", res.Message, res.JSON)
			}
			// What a yes carries out is a call that the command takes.
			if a.Call != nil {
				if _, err := f.reg.CarryOut(t.Context(), "s-1", *a.Call); err != nil || f.ran() == 0 {
					t.Errorf("carried out: %v, %d calls", err, f.ran())
				}
			}
		})
	}
}

// The thread's reason is a sentence on the card, as the lines around it are.
func TestReasonIsASentence(t *testing.T) {
	for _, tt := range []struct{ reason, want string }{
		{"to read the JSON that the build prints", "To read the JSON that the build prints."},
		{"iOS builds need it", "iOS builds need it."},
		{"Done already?", "Done already?"},
		{"x", "X."},
		{"", ""},
	} {
		t.Run(tt.reason, func(t *testing.T) {
			f := newAskingFixture(t)
			if _, err := f.reg.Invoke(t.Context(), byThread("s-1"), "action.edit", map[string]string{"action": "test", "command": "make ship", "reason": tt.reason}, command.Confirmed(true)); err != nil {
				t.Fatal(err)
			}
			if a := f.queue.take(); a == nil || a.Reason != tt.want {
				t.Errorf("asked %+v, want the reason %q", a, tt.want)
			}
		})
	}
}

// The user wants to be asked as seldom as possible.
func TestWhatAsksNothing(t *testing.T) {
	for _, tt := range []struct {
		name, command string
		args          map[string]string
	}{
		{"a shell for the user", "terminal.new", nil},
		{"a blank command line", "terminal.new", map[string]string{"run": " \n"}},
		{"a shell in the home folder", "terminal.new", map[string]string{"no-thread": "true"}},
		{"a fresh shell for an old one", "terminal.new", map[string]string{"replace": "t-shell"}},
		{"an action's name", "action.edit", map[string]string{"action": "test", "name": "tests"}},
		{"the command it has", "action.edit", map[string]string{"action": "test", "command": "make test", "icon": "test"}},
		{"running an action", "action.run", map[string]string{"action": "test"}},
		{"removing one", "action.remove", map[string]string{"action": "test"}},
		{"text for its own command", "terminal.send", map[string]string{"terminal": "t-cmd", "text": "my-package\n"}},
		{"keys for its own command", "terminal.send", map[string]string{"terminal": "t-cmd", "keys": "down enter"}},
	} {
		t.Run(tt.name, func(t *testing.T) {
			f := newAskingFixture(t)
			if _, err := f.reg.Invoke(t.Context(), byThread("s-1"), tt.command, tt.args); err != nil {
				t.Fatal(err)
			}
			if a := f.queue.take(); a != nil {
				t.Errorf("asked %+v", a)
			}
		})
	}
}

// What the user could not read on the card is refused, not asked.
func TestRefusedInsteadOfAsked(t *testing.T) {
	for _, tt := range []struct {
		name, command string
		args          map[string]string
		says          string
	}{
		{"text that runs backwards", "terminal.new", map[string]string{"run": "echo \u202egnp.exe"}, "U+202E"},
		{"a character without a width", "terminal.new", map[string]string{"argv": "echo a\u200bb"}, "U+200B"},
		{"an escape code", "terminal.new", map[string]string{"run": "echo \x1b[2K"}, "control character"},
		{"in an action", "action.add", map[string]string{"name": "x", "command": "a\u2066b"}, "U+2066"},
		{"a program to type into", "terminal.new", map[string]string{"run": "ls", "argv": "zsh -l"}, "not both"},
		{"hidden text to type", "terminal.send", map[string]string{"terminal": "t-shell", "text": "echo \u202egnp.exe"}, "U+202E"},
		{"an escape code to type", "terminal.send", map[string]string{"terminal": "t-shell", "text": "\x1b[2K"}, "press it with --keys"},
		{"a key that is not one", "terminal.send", map[string]string{"terminal": "t-shell", "keys": "enter f13"}, "no key \"f13\""},
		{"text and keys", "terminal.send", map[string]string{"terminal": "t-shell", "text": "ls", "keys": "enter"}, "one of --run"},
		{"too much text", "terminal.send", map[string]string{"terminal": "t-shell", "text": strings.Repeat("a", 4097)}, "over 4096"},
	} {
		t.Run(tt.name, func(t *testing.T) {
			f := newAskingFixture(t)
			_, err := f.reg.Invoke(t.Context(), byThread("s-1"), tt.command, tt.args)
			if !errors.Is(err, command.ErrInvalidArgs) || !strings.Contains(err.Error(), tt.says) || f.queue.take() != nil || f.ran() > 0 {
				t.Errorf("err = %v, want %q", err, tt.says)
			}
		})
	}
}

// Who is asked before text is typed into a terminal (terminal.send --text, --keys): what a
// sandboxed thread or its page types could run a command line outside the sandbox.
func TestWhoIsAskedToType(t *testing.T) {
	page := command.Context{ActiveThreadID: "s-1", ActiveWorktreePath: actFeat, Window: true, Origin: command.OriginPage}
	for _, tt := range []struct {
		name     string
		ctx      command.Context
		terminal string
		want     string
	}{
		{"a sandboxed thread, into a shell", byThread("s-1"), "t-shell", "queued"},
		{"a sandboxed thread, into its own command", byThread("s-1"), "t-cmd", "runs"},
		{"a sandboxed thread, into another's command", byThread("s-1"), "t-cmd2", "queued"},
		{"a thread without a sandbox", byThread("s-free"), "t-shell", "runs"},
		{"a page of a sandboxed thread", page, "t-shell", "dialog"},
		{"the user's terminal", command.Context{Origin: command.OriginCLI}, "t-shell", "runs"},
	} {
		t.Run(tt.name, func(t *testing.T) {
			f := newAskingFixture(t)
			_, err := f.reg.Invoke(t.Context(), tt.ctx, "terminal.send", map[string]string{"terminal": tt.terminal, "text": "y\n"})
			got := "runs"
			switch {
			case asked(err) != nil:
				got = "dialog"
			case err != nil:
				t.Fatal(err)
			case f.queue.take() != nil:
				got = "queued"
			}
			if got != tt.want || (f.ran() > 0) != (tt.want == "runs") {
				t.Errorf("%s, %d writes, want %s (%v)", got, f.ran(), tt.want, err)
			}
		})
	}
}

func TestAllowedBefore(t *testing.T) {
	f := newAskingFixture(t)
	f.queue.allowed = true
	res, err := f.reg.Invoke(t.Context(), byThread("s-1"), "terminal.new", map[string]string{"run": "make"})
	if err != nil || !strings.Contains(res.Message, "allowed this for this thread before") || res.JSON.(command.AskedResult).State != "running" {
		t.Errorf("%q, %+v, %v", res.Message, res.JSON, err)
	}
	f.queue.err = request.ErrTooMany
	if _, err = f.reg.Invoke(t.Context(), byThread("s-1"), "terminal.new", map[string]string{"run": "make"}); connect.CodeOf(err) != connect.CodeResourceExhausted {
		t.Errorf("one too many: %v", err)
	}
}
