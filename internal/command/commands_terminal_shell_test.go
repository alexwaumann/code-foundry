package command_test

import (
	"context"
	"errors"
	"maps"
	"os"
	"slices"
	"strings"
	"sync"
	"testing"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/command/commandtest"
	"github.com/alexwaumann/code-foundry/internal/termlabel"
)

func newTerminalRegistry(t *testing.T, term *commandtest.Terminal, thread *commandtest.Thread) *command.Registry {
	t.Helper()
	if thread == nil {
		thread = &commandtest.Thread{}
	}
	reg := newRegistry()
	if err := command.RegisterTerminal(reg, command.TerminalDeps{
		Terminal: term,
		Project:  &commandtest.Project{},
		Thread:   thread,
		IsShell: func(id string) bool {
			for _, t := range term.Terminals {
				if t.GetId() == id {
					return termlabel.IsPanel(t.GetLabels())
				}
			}
			return false
		},
	}); err != nil {
		t.Fatal(err)
	}
	return reg
}

func creates(reqs []any) []command.CreateTerminalParams {
	var out []command.CreateTerminalParams
	for _, r := range reqs {
		if c, ok := r.(command.CreateTerminalParams); ok {
			out = append(out, c)
		}
	}
	return out
}

func TestTerminalNewFree(t *testing.T) {
	t.Setenv("SHELL", "/bin/fish")
	home, err := os.UserHomeDir()
	if err != nil {
		t.Fatal(err)
	}
	tests := []struct {
		name     string
		ctx      command.Context
		args     map[string]string
		wantArgv []string
		wantKeys string
		wantErr  error
	}{
		{name: "from the CLI", wantArgv: []string{"/bin/fish", "-l"}},
		{name: "inside a project or a thread it is still free", ctx: command.Context{ActiveThreadID: "s1", ActiveProjectID: "r1", ActiveWorktreePath: "/w"},
			wantArgv: []string{"/bin/fish", "-l"}},
		{name: "on the Pull Requests page too", ctx: command.Context{Window: true, ActiveView: "pullrequests"}, wantArgv: []string{"/bin/fish", "-l"}},
		{name: "argv", args: map[string]string{"argv": "htop -d 5"}, wantArgv: []string{"htop", "-d", "5"}},
		{name: "run", args: map[string]string{"run": "ls\n"}, wantArgv: []string{"/bin/fish", "-l"}, wantKeys: "ls\r"},
		{name: "a control character in run", args: map[string]string{"run": "ls\x1b"}, wantErr: command.ErrInvalidArgs},
		{name: "bad argv", args: map[string]string{"argv": `"oops`}, wantErr: command.ErrInvalidArgs},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			term := &commandtest.Terminal{}
			reg := newTerminalRegistry(t, term, nil)
			args := map[string]string{"no-thread": "true"}
			maps.Copy(args, tt.args)
			res, err := reg.Invoke(context.Background(), tt.ctx, "terminal.new", args)
			if tt.wantErr != nil {
				if !errors.Is(err, tt.wantErr) || len(term.Requests()) != 0 {
					t.Fatalf("err = %v, requests %v; want %v and none", err, term.Requests(), tt.wantErr)
				}
				return
			}
			if err != nil {
				t.Fatal(err)
			}
			c := creates(term.Requests())
			if len(c) != 1 || c[0].Cwd != home || !maps.Equal(c[0].Labels, termlabel.Free()) || !slices.Equal(c[0].Argv, tt.wantArgv) {
				t.Fatalf("Create = %v; want argv %q in %s, free", c, tt.wantArgv, home)
			}
			var keys string
			for _, w := range writesOf(term.Requests()) {
				keys += string(w.GetData())
			}
			if keys != tt.wantKeys {
				t.Errorf("typed %q, want %q", keys, tt.wantKeys)
			}
			if !strings.HasPrefix(res.Message, "created terminal t1 in "+home) {
				t.Errorf("message = %q", res.Message)
			}
		})
	}
	c, _ := reg(t).Get("terminal.new")
	i := slices.IndexFunc(c.Rows, func(r command.Row) bool { return r.Call() == "terminal.new --no-thread" })
	if i < 0 || c.Rows[i].NoPalette || len(c.Rows[i].Keybindings) != 0 || c.Rows[i].Title != "New Terminal in Home Folder" {
		t.Errorf("terminal.new rows %+v; want New Terminal in Home Folder listed, with no key (cmd+t opens one where no thread is in context)", c.Rows)
	}
	for _, tt := range []struct {
		name string
		args map[string]string
	}{
		{"with --thread", map[string]string{"thread": "s1"}},
		{"with --cwd", map[string]string{"cwd": "/w"}},
	} {
		term := &commandtest.Terminal{}
		args := map[string]string{"no-thread": "true"}
		maps.Copy(args, tt.args)
		if _, err := newTerminalRegistry(t, term, nil).Invoke(context.Background(), command.Context{}, "terminal.new", args); !errors.Is(err, command.ErrInvalidArgs) || len(term.Requests()) != 0 {
			t.Errorf("--no-thread %s: err = %v, requests %v", tt.name, err, term.Requests())
		}
	}
}

func reg(t *testing.T) *command.Registry {
	return newTerminalRegistry(t, &commandtest.Terminal{}, nil)
}

// terminal.quick --run types into the thread's quick terminal at its prompt, starting one when
// it has none, and runs in a new shell of the thread when the quick one is busy.
func TestTerminalQuickRun(t *testing.T) {
	t.Setenv("SHELL", "/bin/fish")
	const feat = "/cf-test/src/app/.claude/worktrees/feat"
	thread := &v1.Thread{Id: "s1", ProjectId: "r1", WorktreePath: feat}
	quickOf := func(id, thread string, state v1.TerminalState) *v1.Terminal {
		return &v1.Terminal{Id: id, State: state, Labels: termlabel.QuickShell(thread, "r1", feat)}
	}
	running, exited := v1.TerminalState_TERMINAL_STATE_RUNNING, v1.TerminalState_TERMINAL_STATE_EXITED
	idle := func(context.Context, string) (bool, error) { return true, nil }
	busy := func(context.Context, string) (bool, error) { return false, nil }
	unknown := func(context.Context, string) (bool, error) {
		return false, errors.New("TIOCGPGRP: bad file descriptor")
	}
	tests := []struct {
		name       string
		ctx        command.Context
		args       map[string]string
		terminals  []*v1.Terminal
		atPrompt   func(ctx context.Context, id string) (bool, error)
		wantCreate bool
		wantQuick  bool // what it created is a quick terminal (else an ordinary shell of the thread)
		wantMsg    string
		wantKeys   string
		wantErr    error
	}{
		{name: "the first one is created and --run types into it", ctx: command.Context{ActiveThreadID: "s1"}, atPrompt: busy,
			wantCreate: true, wantQuick: true, wantMsg: "created thread s1's quick terminal t1 and ran the command in it", wantKeys: "ls\r"},
		{name: "--run types into the running one", ctx: command.Context{ActiveThreadID: "s1"},
			terminals: []*v1.Terminal{quickOf("t-q", "s1", running)}, wantMsg: "thread s1's quick terminal is t-q; ran the command in it", wantKeys: "ls\r"},
		{name: "--run types into the running one at its prompt", ctx: command.Context{ActiveThreadID: "s1"}, atPrompt: idle,
			terminals: []*v1.Terminal{quickOf("t-q", "s1", running)}, wantMsg: "thread s1's quick terminal is t-q; ran the command in it", wantKeys: "ls\r"},
		{name: "--run on a busy one runs in a new shell of the thread", ctx: command.Context{ActiveThreadID: "s1"}, atPrompt: busy,
			terminals: []*v1.Terminal{quickOf("t-q", "s1", running)}, wantCreate: true,
			wantMsg: "thread s1's quick terminal t-q is busy; created terminal t1 and ran the command in it", wantKeys: "ls\r"},
		{name: "--run where the foreground cannot be read: busy", ctx: command.Context{ActiveThreadID: "s1"}, atPrompt: unknown,
			terminals: []*v1.Terminal{quickOf("t-q", "s1", running)}, wantCreate: true,
			wantMsg: "thread s1's quick terminal t-q is busy; created terminal t1 and ran the command in it", wantKeys: "ls\r"},
		{name: "--thread names it", args: map[string]string{"thread": "s1"}, wantCreate: true, wantQuick: true,
			wantMsg: "created thread s1's quick terminal t1 and ran the command in it", wantKeys: "ls\r"},
		{name: "an exited one does not count", ctx: command.Context{ActiveThreadID: "s1"}, terminals: []*v1.Terminal{quickOf("t-q", "s1", exited)},
			wantCreate: true, wantQuick: true, wantMsg: "created thread s1's quick terminal t1 and ran the command in it", wantKeys: "ls\r"},
		{name: "another thread's does not count", ctx: command.Context{ActiveThreadID: "s1"}, terminals: []*v1.Terminal{quickOf("t-q", "s2", running)},
			wantCreate: true, wantQuick: true, wantMsg: "created thread s1's quick terminal t1 and ran the command in it", wantKeys: "ls\r"},
		{name: "an ordinary shell of the thread does not count", ctx: command.Context{ActiveThreadID: "s1"},
			terminals:  []*v1.Terminal{{Id: "t-s", State: running, Labels: termlabel.Shell("s1", "r1", feat)}},
			wantCreate: true, wantQuick: true, wantMsg: "created thread s1's quick terminal t1 and ran the command in it", wantKeys: "ls\r"},
		{name: "without a thread", wantErr: command.ErrInvalidArgs},
		{name: "--run does not close it", ctx: command.Context{ActiveThreadID: "s1"}, args: map[string]string{"open": "false"}, wantErr: command.ErrInvalidArgs},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			term := &commandtest.Terminal{Terminals: tt.terminals}
			reg := newRegistry()
			if err := command.RegisterTerminal(reg, command.TerminalDeps{
				Terminal: term, Project: &commandtest.Project{}, Thread: &commandtest.Thread{Current: thread}, AtPrompt: tt.atPrompt,
			}); err != nil {
				t.Fatal(err)
			}
			args := map[string]string{"run": "ls"}
			maps.Copy(args, tt.args)
			res, err := reg.Invoke(context.Background(), tt.ctx, "terminal.quick", args)
			if tt.wantErr != nil {
				if !errors.Is(err, tt.wantErr) || len(creates(term.Requests())) != 0 {
					t.Fatalf("err = %v, creates %v; want %v and none", err, creates(term.Requests()), tt.wantErr)
				}
				return
			}
			if err != nil {
				t.Fatal(err)
			}
			c := creates(term.Requests())
			if tt.wantCreate != (len(c) == 1) || len(c) > 1 {
				t.Fatalf("creates = %v, want one: %v", c, tt.wantCreate)
			}
			labels := termlabel.Shell("s1", "r1", feat)
			if tt.wantQuick {
				labels = termlabel.QuickShell("s1", "r1", feat)
			}
			if tt.wantCreate && (c[0].Cwd != feat || !maps.Equal(c[0].Labels, labels)) {
				t.Errorf("Create = %v", c[0])
			}
			if res.Message != tt.wantMsg {
				t.Errorf("message = %q, want %q", res.Message, tt.wantMsg)
			}
			var keys string
			for _, w := range writesOf(term.Requests()) {
				keys += string(w.GetData())
			}
			if keys != tt.wantKeys {
				t.Errorf("typed %q, want %q", keys, tt.wantKeys)
			}
		})
	}
}

// listing is a fake terminal backend whose List shows what Create made, so two
// concurrent terminal.quick --run calls can see each other's.
type listing struct {
	*commandtest.Terminal
	mu   sync.Mutex
	made []*v1.Terminal
}

func (l *listing) Create(ctx context.Context, p command.CreateTerminalParams) (*v1.Terminal, error) {
	res, err := l.Terminal.Create(ctx, p)
	if err == nil {
		l.mu.Lock()
		t := res
		t.Id = "t" + string(rune('a'+len(l.made)))
		l.made = append(l.made, t)
		l.mu.Unlock()
	}
	return res, err
}

func (l *listing) List(context.Context) ([]*v1.Terminal, error) {
	l.mu.Lock()
	defer l.mu.Unlock()
	return slices.Clone(l.made), nil
}

func TestTerminalQuickIsOnePerThread(t *testing.T) {
	t.Setenv("SHELL", "/bin/fish")
	term := &listing{Terminal: &commandtest.Terminal{}}
	reg := newRegistry()
	if err := command.RegisterTerminal(reg, command.TerminalDeps{
		Terminal: term, Project: &commandtest.Project{},
		Thread: &commandtest.Thread{Current: &v1.Thread{Id: "s1", ProjectId: "r1", WorktreePath: "/w"}},
	}); err != nil {
		t.Fatal(err)
	}
	var wg sync.WaitGroup
	for range 8 {
		wg.Go(func() {
			if _, err := reg.Invoke(context.Background(), command.Context{ActiveThreadID: "s1"}, "terminal.quick", map[string]string{"run": "ls"}); err != nil {
				t.Error(err)
			}
		})
	}
	wg.Wait()
	if n := len(creates(term.Requests())); n != 1 {
		t.Errorf("%d quick terminals created, want 1", n)
	}
}

// terminal.new --replace, Reset Terminal: a fresh shell in place of another.
func TestTerminalNewReplace(t *testing.T) {
	home, err := os.UserHomeDir()
	if err != nil {
		t.Fatal(err)
	}
	const (
		feat  = "/cf-test/src/app/.claude/worktrees/feat"
		moved = "/cf-test/src/app/.claude/worktrees/moved"
	)
	thread := &v1.Thread{Id: "s1", ProjectId: "r1", WorktreePath: feat}
	shell := func(labels map[string]string) []*v1.Terminal {
		return []*v1.Terminal{{Id: "t-old", Argv: []string{"/bin/zsh", "-l"}, Cwd: "/elsewhere", LiveCwd: "/elsewhere/sub", Cols: 120, Rows: 40,
			State: v1.TerminalState_TERMINAL_STATE_RUNNING, Labels: labels}}
	}
	withReplaces := func(l map[string]string) map[string]string {
		l = maps.Clone(l)
		l[termlabel.Replaces] = "t-old"
		return l
	}
	tests := []struct {
		name       string
		terminals  []*v1.Terminal
		thread     *v1.Thread
		threadErr  error
		closeErr   error
		wantCwd    string
		wantLabels map[string]string
		wantCode   connect.Code
		wantPass   bool // a refusal that may pass (command.ErrUnavailable)
		wantMsg    string
	}{
		{name: "a thread's shell starts in the thread's checkout", terminals: shell(termlabel.Shell("s1", "r1", feat)),
			wantCwd: feat, wantLabels: withReplaces(termlabel.Shell("s1", "r1", feat))},
		{name: "a quick terminal stays the quick terminal", terminals: shell(termlabel.QuickShell("s1", "r1", feat)),
			wantCwd: feat, wantLabels: withReplaces(termlabel.QuickShell("s1", "r1", feat))},
		{name: "a thread that moved: its checkout now", terminals: shell(termlabel.Shell("s1", "r1", feat)),
			thread: &v1.Thread{Id: "s1", ProjectId: "r2", WorktreePath: moved}, wantCwd: moved, wantLabels: withReplaces(termlabel.Shell("s1", "r2", moved))},
		{name: "a reset shell resets again, replacing only the last", terminals: shell(withReplaces(termlabel.Shell("s1", "r1", feat))),
			wantCwd: feat, wantLabels: withReplaces(termlabel.Shell("s1", "r1", feat))},
		{name: "a worktree's shell starts in the worktree", terminals: shell(termlabel.Shell("", "r1", feat)),
			wantCwd: feat, wantLabels: withReplaces(termlabel.Shell("", "r1", feat))},
		{name: "a free shell starts in the home directory", terminals: shell(termlabel.Free()),
			wantCwd: home, wantLabels: withReplaces(termlabel.Free())},
		{name: "the old one already went", terminals: shell(termlabel.Free()), closeErr: connect.NewError(connect.CodeNotFound, errors.New("gone")),
			wantCwd: home, wantLabels: withReplaces(termlabel.Free())},
		{name: "closing the old one fails", terminals: shell(termlabel.Free()), closeErr: connect.NewError(connect.CodeInternal, errors.New("stuck")),
			wantCwd: home, wantLabels: withReplaces(termlabel.Free()), wantCode: connect.CodeInternal, wantMsg: "but could not close t-old"},
		{name: "a thread still being set up", terminals: shell(termlabel.Shell("s1", "r1", feat)), thread: &v1.Thread{Id: "s1"},
			wantPass: true, wantMsg: "has no checkout yet"},
		{name: "the thread lookup fails", terminals: shell(termlabel.Shell("s1", "r1", feat)), threadErr: connect.NewError(connect.CodeNotFound, errors.New("no thread")),
			wantCode: connect.CodeNotFound},
		{name: "an action run is not a shell", terminals: shell(termlabel.ActionTerminal("s1", "r1", feat, "a", "Test", "run")),
			wantCode: connect.CodeFailedPrecondition, wantMsg: "is not a shell"},
		{name: "an unknown terminal", wantCode: connect.CodeNotFound},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			term := &closeErrTerminal{Terminal: &commandtest.Terminal{Terminals: tt.terminals}, closeErr: tt.closeErr}
			th := tt.thread
			if th == nil {
				th = thread
			}
			reg := newRegistry()
			if err := command.RegisterTerminal(reg, command.TerminalDeps{Terminal: term, Project: &commandtest.Project{},
				Thread: &commandtest.Thread{Current: th, Err: tt.threadErr}}); err != nil {
				t.Fatal(err)
			}
			res, err := reg.Invoke(context.Background(), command.Context{}, "terminal.new", map[string]string{"replace": "t-old"})
			c := creates(term.Requests())
			if tt.wantCwd != "" {
				if len(c) != 1 || c[0].Cwd != tt.wantCwd || !maps.Equal(c[0].Labels, tt.wantLabels) ||
					!slices.Equal(c[0].Argv, []string{"/bin/zsh", "-l"}) || c[0].Cols != 120 || c[0].Rows != 40 {
					t.Fatalf("Create = %v; want the old argv and size in %s with %v", c, tt.wantCwd, tt.wantLabels)
				}
				if !slices.ContainsFunc(term.Requests(), func(m any) bool {
					cl, ok := m.(commandtest.CloseTerminal)
					return ok && cl.ID == "t-old"
				}) {
					t.Errorf("the old terminal was not closed: %v", term.Requests())
				}
			} else if len(c) != 0 {
				t.Errorf("created %v", c)
			}
			if tt.wantPass {
				if !errors.Is(err, command.ErrUnavailable) || !strings.Contains(err.Error(), tt.wantMsg) {
					t.Fatalf("err = %v, want a refusal that may pass containing %q", err, tt.wantMsg)
				}
				return
			}
			if tt.wantCode != 0 {
				if connect.CodeOf(err) != tt.wantCode || !strings.Contains(err.Error(), tt.wantMsg) {
					t.Fatalf("err = %v, want %v containing %q", err, tt.wantCode, tt.wantMsg)
				}
				return
			}
			if err != nil {
				t.Fatal(err)
			}
			if res.Message != "replaced terminal t-old: t1 starts in "+tt.wantCwd {
				t.Errorf("message = %q", res.Message)
			}
		})
	}
}

// closeErrTerminal is a terminal backend whose Close alone fails with closeErr.
type closeErrTerminal struct {
	*commandtest.Terminal
	closeErr error
}

func (c *closeErrTerminal) Close(ctx context.Context, id string) error {
	_ = c.Terminal.Close(ctx, id)
	return c.closeErr
}

// terminal.send, Run Last Command Again.
func TestTerminalSend(t *testing.T) {
	running, exited := v1.TerminalState_TERMINAL_STATE_RUNNING, v1.TerminalState_TERMINAL_STATE_EXITED
	shell := func(state v1.TerminalState, fg, last string) []*v1.Terminal {
		return []*v1.Terminal{{Id: "t-sh", State: state, Foreground: fg, LastCommand: last, Labels: termlabel.Shell("s1", "r1", "/w")}}
	}
	tests := []struct {
		name      string
		terminals []*v1.Terminal
		args      map[string]string
		wantKeys  string
		wantCode  connect.Code
		wantErr   error
		wantMsg   string
	}{
		{name: "the last command", terminals: shell(running, "", "make test"), wantKeys: "make test\r"},
		{name: "a quoted command line", terminals: shell(running, "", `git log '--format=%h %s'`), wantKeys: `git log '--format=%h %s'` + "\r"},
		{name: "--run instead", terminals: shell(running, "", ""), args: map[string]string{"run": "npm run dev"}, wantKeys: "npm run dev\r"},
		{name: "--run wins over the last command", terminals: shell(running, "", "ls"), args: map[string]string{"run": "pwd"}, wantKeys: "pwd\r"},
		{name: "a free shell", terminals: []*v1.Terminal{{Id: "t-sh", State: running, LastCommand: "top", Labels: termlabel.Free()}}, wantKeys: "top\r"},
		{name: "something runs", terminals: shell(running, "sleep 5", "ls"), wantErr: command.ErrUnavailable, wantMsg: "is running sleep 5"},
		{name: "no last command", terminals: shell(running, "", ""), wantCode: connect.CodeFailedPrecondition, wantMsg: "has no last command"},
		{name: "a cut command", terminals: shell(running, "", "echo aaaa…"), wantCode: connect.CodeFailedPrecondition, wantMsg: "too long"},
		{name: "an exited shell", terminals: shell(exited, "", "ls"), wantCode: connect.CodeFailedPrecondition, wantMsg: "has exited"},
		{name: "a control character", terminals: shell(running, "", ""), args: map[string]string{"run": "ls\x1b"}, wantErr: command.ErrInvalidArgs},
		{name: "not a shell", terminals: []*v1.Terminal{{Id: "t-sh", State: running, LastCommand: "ls", Labels: termlabel.PluginTerminal("p", "x")}},
			wantCode: connect.CodeFailedPrecondition, wantMsg: "terminal t-sh is not a shell"},
		{name: "unknown", wantCode: connect.CodeNotFound, wantMsg: "no terminal t-sh"},
		{name: "text", terminals: shell(running, "vim", ""), args: map[string]string{"text": "i\tx\r\ny"}, wantKeys: "i\tx\ry"},
		{name: "keys", terminals: shell(running, "vim", ""), args: map[string]string{"keys": "escape  Ctrl-C up enter shift-tab"}, wantKeys: "\x1b\x03\x1b[A\r\x1b[Z"},
		{name: "text into a plugin's terminal", terminals: []*v1.Terminal{{Id: "t-sh", State: running, Labels: termlabel.PluginTerminal("p", "x")}},
			args: map[string]string{"text": "q"}, wantKeys: "q"},
		{name: "text into an exited one", terminals: shell(exited, "", ""), args: map[string]string{"text": "q"}, wantCode: connect.CodeFailedPrecondition, wantMsg: "has exited"},
		{name: "keys into none", args: map[string]string{"keys": "enter"}, wantCode: connect.CodeNotFound, wantMsg: "no terminal t-sh"},
		{name: "ctrl and a word", terminals: shell(running, "", ""), args: map[string]string{"keys": "ctrl-cc"}, wantErr: command.ErrInvalidArgs, wantMsg: `no key "ctrl-cc"`},
		{name: "too many keys", terminals: shell(running, "", ""), args: map[string]string{"keys": strings.Repeat("up ", 65)}, wantErr: command.ErrInvalidArgs, wantMsg: "65 keys"},
		{name: "run and text", terminals: shell(running, "", ""), args: map[string]string{"run": "ls", "text": "ls"}, wantErr: command.ErrInvalidArgs, wantMsg: "one of"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			term := &commandtest.Terminal{Terminals: tt.terminals}
			reg := newTerminalRegistry(t, term, nil)
			args := map[string]string{"terminal": "t-sh"}
			maps.Copy(args, tt.args)
			res, err := reg.Invoke(context.Background(), command.Context{}, "terminal.send", args)
			var keys string
			for _, w := range writesOf(term.Requests()) {
				keys += string(w.GetData())
			}
			if keys != tt.wantKeys {
				t.Errorf("typed %q, want %q", keys, tt.wantKeys)
			}
			switch {
			case tt.wantErr != nil:
				if !errors.Is(err, tt.wantErr) || !strings.Contains(err.Error(), tt.wantMsg) {
					t.Fatalf("err = %v, want %v containing %q", err, tt.wantErr, tt.wantMsg)
				}
			case tt.wantCode != 0:
				if connect.CodeOf(err) != tt.wantCode || !strings.Contains(err.Error(), tt.wantMsg) {
					t.Fatalf("err = %v, want %v containing %q", err, tt.wantCode, tt.wantMsg)
				}
			case err != nil:
				t.Fatal(err)
			case !strings.HasPrefix(res.Message, "ran ") && !strings.HasPrefix(res.Message, "typed "):
				t.Errorf("message = %q", res.Message)
			}
		})
	}
}

func TestTerminalShellWindowAvailability(t *testing.T) {
	term := &commandtest.Terminal{Terminals: []*v1.Terminal{
		{Id: "t-shell", Labels: termlabel.Free()},
		{Id: "t-plugin", Labels: termlabel.PluginTerminal("p", "x")},
	}}
	reg := newTerminalRegistry(t, term, nil)
	tests := []struct {
		cmd  string
		ctx  command.Context
		want bool
	}{
		{"terminal.new --no-thread", command.Context{}, true},
		{"terminal.new --no-thread", command.Context{Window: true, ActiveView: "pullrequests"}, true},
		{"terminal.new", command.Context{Window: true, ActiveView: "pullrequests"}, false},
		{"terminal.new --replace active", command.Context{}, false},
		{"terminal.new --replace active", command.Context{ActiveTerminalID: "t-shell"}, true},
		{"terminal.new --replace active", command.Context{ActiveTerminalID: "t-plugin"}, false},
		{"terminal.send", command.Context{ActiveTerminalID: "t-shell"}, true},
		{"terminal.send", command.Context{ActiveTerminalID: "t-plugin"}, false},
	}
	for _, tt := range tests {
		if got := callAvailable(t, reg, tt.cmd, tt.ctx); got != tt.want {
			t.Errorf("%s available in %+v = %v, want %v", tt.cmd, tt.ctx, got, tt.want)
		}
	}
}
