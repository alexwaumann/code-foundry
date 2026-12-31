package command_test

import (
	"cmp"
	"context"
	"errors"
	"fmt"
	"maps"
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"testing"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/command/commandtest"
	"github.com/alexwaumann/code-foundry/internal/termlabel"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

func TestTerminalNewOwner(t *testing.T) {
	t.Setenv("SHELL", "/bin/fish")
	// A real directory behind a symlink (t.TempDir is under /var, which is /private/var
	// on macOS): project paths are stored resolved, the CLI sends what the shell sees.
	real := t.TempDir()
	if r, err := filepath.EvalSymlinks(real); err == nil {
		real = r
	}
	link := filepath.Join(t.TempDir(), "link")
	if err := os.Symlink(real, link); err != nil {
		t.Fatal(err)
	}
	const (
		app  = "/cf-test/src/app"
		feat = "/cf-test/src/app/.claude/worktrees/feat"
	)
	projects := []*v1.Project{
		{Id: "r1", Path: app, Worktrees: []*v1.Worktree{{ProjectId: "r1", Path: app}, {ProjectId: "r1", Path: feat}}},
		{Id: "r2", Path: real, Worktrees: []*v1.Worktree{{ProjectId: "r2", Path: real}}},
	}
	thread := &v1.Thread{ProjectId: "r1", WorktreePath: feat}
	cli := command.Context{} // ActiveView is empty only from the CLI
	gui := func(c command.Context) command.Context {
		if c.ActiveView == "" {
			c.ActiveView = "thread"
		}
		return c
	}
	here := func(p string) map[string]string { return map[string]string{"here": p} }
	tests := []struct {
		name       string
		ctx        command.Context
		args       map[string]string
		darwinOnly bool
		threadErr  error
		thread     *v1.Thread // the thread Get returns; default thread
		wantErr    error
		wantMsg    string // substring of the error
		wantCwd    string
		wantLabels map[string]string
		wantArgv   []string
	}{
		// A thread owns it.
		{name: "thread in the GUI", ctx: gui(command.Context{ActiveThreadID: "s1", ActiveProjectID: "r1", ActiveWorktreePath: feat}),
			wantCwd: feat, wantLabels: termlabel.Shell("s1", "r1", feat)},
		{name: "thread without a worktree in context starts in the thread's worktree", ctx: gui(command.Context{ActiveThreadID: "s1"}),
			wantCwd: feat, wantLabels: termlabel.Shell("s1", "r1", feat)},
		{name: "thread from the CLI ignores the working directory", ctx: command.Context{ActiveThreadID: "s1"}, args: here("/cf-test/elsewhere"),
			wantCwd: feat, wantLabels: termlabel.Shell("s1", "r1", feat)},
		{name: "thread with --cwd starts there", ctx: command.Context{ActiveThreadID: "s1"}, args: map[string]string{"cwd": app + "/docs"},
			wantCwd: app + "/docs", wantLabels: termlabel.Shell("s1", "r1", feat)},
		{name: "thread without a project starts in its home and has no project", ctx: gui(command.Context{ActiveThreadID: "s1", ActiveWorktreePath: "/cf-test/home"}),
			thread: &v1.Thread{WorktreePath: "/cf-test/home"}, wantCwd: "/cf-test/home", wantLabels: termlabel.Shell("s1", "", "/cf-test/home")},
		{name: "thread lookup fails", ctx: command.Context{ActiveThreadID: "s1"},
			threadErr: connect.NewError(connect.CodeNotFound, errors.New("no such thread")), wantMsg: "no such thread"},
		{name: "a thread still being set up has nowhere to start", ctx: command.Context{ActiveThreadID: "s1"}, thread: &v1.Thread{Id: "s1", ProjectId: "r1"},
			wantMsg: "thread s1 has no checkout yet"},
		// Else the context's worktree.
		{name: "worktree in the GUI", ctx: command.Context{ActiveProjectID: "r1", ActiveWorktreePath: feat, Window: true, ActiveView: "projects"},
			wantCwd: feat, wantLabels: termlabel.Shell("", "r1", feat)},
		{name: "--context-worktree beats the working directory", ctx: command.Context{ActiveWorktreePath: feat}, args: here(app + "/docs"),
			wantCwd: feat, wantLabels: termlabel.Shell("", "r1", feat)},
		{name: "--context-worktree with --cwd: owner from the context, starts in --cwd", ctx: command.Context{ActiveWorktreePath: feat},
			args: map[string]string{"cwd": app + "/docs"}, wantCwd: app + "/docs", wantLabels: termlabel.Shell("", "r1", feat)},
		{name: "stale project in context falls back to the worktree path", ctx: command.Context{ActiveProjectID: "r9", ActiveWorktreePath: feat},
			wantCwd: feat, wantLabels: termlabel.Shell("", "r1", feat)},
		{name: "an unregistered context worktree is refused", ctx: command.Context{ActiveWorktreePath: "/cf-test/gone"}, args: here(app),
			wantErr: command.ErrInvalidArgs, wantMsg: "/cf-test/gone is not inside a registered project"},
		// Else the worktree containing --cwd, else the CLI's working directory.
		{name: "CLI in a main worktree's subdirectory", ctx: cli, args: here(app + "/internal"),
			wantCwd: app + "/internal", wantLabels: termlabel.Shell("", "r1", app)},
		{name: "CLI in a nested worktree: the deepest wins", ctx: cli, args: here(feat + "/pkg"),
			wantCwd: feat + "/pkg", wantLabels: termlabel.Shell("", "r1", feat)},
		{name: "--cwd beats the working directory", ctx: cli, args: map[string]string{"cwd": feat + "/pkg", "here": "/cf-test/elsewhere"},
			wantCwd: feat + "/pkg", wantLabels: termlabel.Shell("", "r1", feat)},
		{name: "CLI through a symlink", ctx: cli, args: here(link),
			wantCwd: link, wantLabels: termlabel.Shell("", "r2", real)},
		{name: "a missing folder resolves through its nearest existing ancestor", ctx: cli, args: here(link + "/not/yet"),
			wantCwd: link + "/not/yet", wantLabels: termlabel.Shell("", "r2", real)},
		{name: "case differences match on macOS", ctx: cli, args: here("/CF-Test/Src/App/x"), darwinOnly: true,
			wantCwd: "/CF-Test/Src/App/x", wantLabels: termlabel.Shell("", "r1", app)},
		{name: "CLI with argv", ctx: cli, args: map[string]string{"here": app, "argv": "htop -d 5"},
			wantCwd: app, wantLabels: termlabel.Shell("", "r1", app), wantArgv: []string{"htop", "-d", "5"}},
		{name: "a sibling with the same prefix is outside", ctx: cli, args: here("/cf-test/src/apple"),
			wantErr: command.ErrInvalidArgs, wantMsg: "/cf-test/src/apple is not inside a registered project"},
		{name: "outside every project", ctx: cli, args: map[string]string{"cwd": "/cf-test/elsewhere"},
			wantErr: command.ErrInvalidArgs, wantMsg: "/cf-test/elsewhere is not inside a registered project"},
		{name: "CLI without any path", ctx: cli, wantErr: command.ErrInvalidArgs, wantMsg: "needs a thread, a worktree, or --cwd"},
		// The GUI offers it only with a thread or a worktree (CallWhen), and refuses it without.
		{name: "pull requests page", ctx: command.Context{Window: true, ActiveView: "pullrequests"}, wantErr: command.ErrInvalidArgs, wantMsg: "needs a thread, a worktree"},
		{name: "a project alone is not enough", ctx: command.Context{ActiveProjectID: "r1", Window: true, ActiveView: "compose"}, wantErr: command.ErrInvalidArgs,
			wantMsg: "needs a thread, a worktree"},
		{name: "bad argv", ctx: cli, args: map[string]string{"here": app, "argv": `"oops`}, wantErr: command.ErrInvalidArgs},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			if tt.darwinOnly && runtime.GOOS != "darwin" {
				t.Skip("case-insensitive paths are a macOS default")
			}
			term := &commandtest.Terminal{}
			reg := newRegistry()
			if err := command.RegisterTerminal(reg, command.TerminalDeps{
				Terminal: term,
				Project:  &commandtest.Project{Projects: projects},
				Thread:   &commandtest.Thread{Current: cmp.Or(tt.thread, thread), Err: tt.threadErr},
			}); err != nil {
				t.Fatal(err)
			}
			res, err := reg.Invoke(context.Background(), tt.ctx, "terminal.new", tt.args)
			if tt.wantErr != nil || tt.wantMsg != "" {
				if err == nil || (tt.wantErr != nil && !errors.Is(err, tt.wantErr)) || !strings.Contains(err.Error(), tt.wantMsg) {
					t.Fatalf("err = %v, want %v containing %q", err, tt.wantErr, tt.wantMsg)
				}
				if reqs := term.Requests(); len(reqs) != 0 {
					t.Errorf("terminal backend called: %v", reqs)
				}
				return
			}
			if err != nil {
				t.Fatal(err)
			}
			reqs := term.Requests()
			if len(reqs) != 1 {
				t.Fatalf("requests = %v, want one Create", reqs)
			}
			req := reqs[0].(command.CreateTerminalParams)
			wantArgv := tt.wantArgv
			if wantArgv == nil {
				wantArgv = []string{"/bin/fish", "-l"}
			}
			if req.Cwd != tt.wantCwd || !maps.Equal(req.Labels, tt.wantLabels) || !slices.Equal(req.Argv, wantArgv) {
				t.Errorf("Create = cwd %q labels %v argv %q; want %q %v %q", req.Cwd, req.Labels, req.Argv, tt.wantCwd, tt.wantLabels, wantArgv)
			}
			if res.Message != "created terminal t1" {
				t.Errorf("message = %q", res.Message)
			}
		})
	}
}

// terminal.new --workspace starts a shell in a workspace's folder, which is in no checkout: the
// thread that asks owns it, else the main checkout of the workspace's first registered project,
// as the Projects page's New terminal had it. The folder is the workspace's, never a path.
func TestTerminalNewInAWorkspace(t *testing.T) {
	t.Setenv("SHELL", "/bin/fish")
	const (
		app   = "/cf-test/src/app"
		feat  = "/cf-test/src/app/.claude/worktrees/feat"
		login = "/cf-test/login"
		kept  = "/cf-test/home/.code-foundry/workspaces/w-2"
	)
	projects := []*v1.Project{
		{Id: "r1", Path: app, Worktrees: []*v1.Worktree{{ProjectId: "r1", Path: feat}, {ProjectId: "r1", Path: app, IsMain: true}}},
		{Id: "r2", Path: "/cf-test/notes"},
	}
	workspaces := workspaceList{
		// Its first member is gone: the next one owns the shell.
		{Id: "w-1", Name: "Login", Members: []string{"r9", "r1"}, RootPath: login, ManagedDir: "/cf-test/home/.code-foundry/workspaces/w-1"},
		{Id: "w-2", Name: "Docs", Members: []string{"r2"}, ManagedDir: kept},
		{Id: "w-3", Name: "Gone", Members: []string{"r9"}, RootPath: "/cf-test/gone"},
		{Id: "w-4", Name: "Moved", Members: []string{"r1"}, RootPath: "/cf-test/moved", RootMissing: true},
	}
	page := command.Context{Origin: command.OriginPage, ActiveView: "projects"}
	tests := []struct {
		name       string
		ctx        command.Context
		args       map[string]string
		wantMsg    string
		wantCwd    string
		wantLabels map[string]string
	}{
		{name: "from a page, the first registered member's main checkout owns it", ctx: page, args: map[string]string{"workspace": "w-1"},
			wantCwd: login, wantLabels: termlabel.Shell("", "r1", app)},
		{name: "by its name, in any case", ctx: page, args: map[string]string{"workspace": "login"}, wantCwd: login, wantLabels: termlabel.Shell("", "r1", app)},
		{name: "the folder the app keeps, of a project without Git", ctx: command.Context{}, args: map[string]string{"workspace": "Docs"},
			wantCwd: kept, wantLabels: termlabel.Shell("", "r2", "/cf-test/notes")},
		{name: "a thread owns it, in the workspace's folder", ctx: command.Context{ActiveThreadID: "s1"}, args: map[string]string{"workspace": "w-1"},
			wantCwd: login, wantLabels: termlabel.Shell("s1", "r1", feat)},
		{name: "the window's worktree does not own it", ctx: command.Context{Window: true, ActiveView: "projects", ActiveProjectID: "r2", ActiveWorktreePath: "/cf-test/notes"},
			args: map[string]string{"workspace": "w-1"}, wantCwd: login, wantLabels: termlabel.Shell("", "r1", app)},
		{name: "not with a path", ctx: page, args: map[string]string{"workspace": "w-1", "cwd": app}, wantMsg: "not with --cwd"},
		{name: "not with nobody's shell", ctx: page, args: map[string]string{"workspace": "w-1", "no-thread": "true"}, wantMsg: "not with --no-thread"},
		{name: "a path is no workspace", ctx: page, args: map[string]string{"workspace": login}, wantMsg: "not found"},
		{name: "no registered project to own it", ctx: page, args: map[string]string{"workspace": "w-3"}, wantMsg: "workspace Gone has no registered project to own a shell"},
		{name: "a root that went", ctx: page, args: map[string]string{"workspace": "w-4"}, wantMsg: "workspace Moved's folder /cf-test/moved is missing"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			term := &commandtest.Terminal{}
			reg := newRegistry()
			if err := command.RegisterTerminal(reg, command.TerminalDeps{
				Terminal: term, Workspace: workspaces,
				Project: &commandtest.Project{Projects: projects},
				Thread:  &commandtest.Thread{Current: &v1.Thread{Id: "s1", ProjectId: "r1", WorktreePath: feat}},
			}); err != nil {
				t.Fatal(err)
			}
			_, err := reg.Invoke(context.Background(), tt.ctx, "terminal.new", tt.args)
			reqs := term.Requests()
			if tt.wantMsg != "" {
				if err == nil || !strings.Contains(err.Error(), tt.wantMsg) || len(reqs) != 0 {
					t.Fatalf("err = %v, requests %v, want it refused: %q", err, reqs, tt.wantMsg)
				}
				return
			}
			if err != nil || len(reqs) != 1 {
				t.Fatalf("err = %v, requests %v, want one Create", err, reqs)
			}
			req := reqs[0].(command.CreateTerminalParams)
			if req.Cwd != tt.wantCwd || !maps.Equal(req.Labels, tt.wantLabels) {
				t.Errorf("Create = cwd %q labels %v; want %q %v", req.Cwd, req.Labels, tt.wantCwd, tt.wantLabels)
			}
		})
	}
}

// ended is what term was asked to close, kill or remove.
func ended(term *commandtest.Terminal) []any {
	var out []any
	for _, r := range term.Requests() {
		switch r.(type) {
		case commandtest.CloseTerminal, commandtest.KillTerminal, commandtest.RemoveTerminal:
			out = append(out, r)
		}
	}
	return out
}

// terminal.remove closes a shell or an action's run as its tab does, removes one that has
// exited, and kills any other that runs, which asks first (Kill Terminal before).
func TestTerminalRemove(t *testing.T) {
	running, exited := v1.TerminalState_TERMINAL_STATE_RUNNING, v1.TerminalState_TERMINAL_STATE_EXITED
	terminals := func() []*v1.Terminal {
		return []*v1.Terminal{
			{Id: "t-shell1234567", State: running, Labels: termlabel.Shell("s1", "r1", "/w")},
			{Id: "t-plugin", State: running, Labels: termlabel.PluginTerminal("p", "x")},
			{Id: "t-done", State: exited, Labels: termlabel.PluginTerminal("p", "y")},
		}
	}
	tests := []struct {
		name     string
		ctx      command.Context
		args     map[string]string
		asks     bool
		wantMsg  string
		wantReqs []any
		wantErr  error
		wantCode connect.Code
	}{
		{name: "a shell from context", ctx: command.Context{ActiveTerminalID: "t-shell1234567"}, wantMsg: "closed terminal t-shell1234567",
			wantReqs: []any{commandtest.CloseTerminal{ID: "t-shell1234567"}}},
		{name: "a shell by suffix", args: map[string]string{"terminal": "4567"}, wantMsg: "closed terminal t-shell1234567",
			wantReqs: []any{commandtest.CloseTerminal{ID: "t-shell1234567"}}},
		{name: "another terminal that runs asks first", args: map[string]string{"terminal": "t-plugin"}, asks: true, wantMsg: "killed and removed terminal t-plugin",
			wantReqs: []any{commandtest.KillTerminal{ID: "t-plugin"}, commandtest.RemoveTerminal{ID: "t-plugin"}}},
		{name: "one that has exited", args: map[string]string{"terminal": "t-done"}, wantMsg: "removed terminal t-done",
			wantReqs: []any{commandtest.RemoveTerminal{ID: "t-done"}}},
		{name: "no terminal", wantErr: command.ErrInvalidArgs},
		{name: "an unknown terminal", args: map[string]string{"terminal": "t-gone"}, wantCode: connect.CodeNotFound},
		{name: "an unknown suffix", args: map[string]string{"terminal": "zzzz"}, wantCode: connect.CodeNotFound},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			term := &commandtest.Terminal{Terminals: terminals()}
			reg := newRegistry()
			if err := command.RegisterTerminal(reg, command.TerminalDeps{Terminal: term}); err != nil {
				t.Fatal(err)
			}
			res, err := reg.Invoke(context.Background(), tt.ctx, "terminal.remove", tt.args)
			if tt.asks {
				var ce *command.ConfirmError
				if !errors.As(err, &ce) || ce.Label != "End terminal" || len(ended(term)) != 0 {
					t.Fatalf("err = %v, requests %v; want the question first", err, ended(term))
				}
				res, err = reg.Invoke(context.Background(), tt.ctx, "terminal.remove", tt.args, command.Confirmed(true))
			}
			switch {
			case tt.wantErr != nil:
				if !errors.Is(err, tt.wantErr) {
					t.Fatalf("err = %v, want %v", err, tt.wantErr)
				}
				return
			case tt.wantCode != 0:
				if connect.CodeOf(err) != tt.wantCode {
					t.Fatalf("err = %v, want %v", err, tt.wantCode)
				}
				return
			case err != nil:
				t.Fatal(err)
			case res.Message != tt.wantMsg:
				t.Errorf("message = %q, want %q", res.Message, tt.wantMsg)
			}
			if reqs := ended(term); !slices.EqualFunc(reqs, tt.wantReqs, func(a, b any) bool { return commandtest.Equal(a, b) }) {
				t.Errorf("requests = %v, want %v", reqs, tt.wantReqs)
			}
		})
	}
	c, _ := newTerminalRegistry(t, &commandtest.Terminal{}, nil).Get("terminal.remove")
	if c.Title != "Close Terminal" || c.Category != "Terminal" || c.Available(command.Context{}) || !c.Available(command.Context{ActiveTerminalID: "t1"}) {
		t.Errorf("terminal.remove = %q in %q; want Close Terminal in Terminal, offered on a terminal", c.Title, c.Category)
	}
}

func TestTerminalList(t *testing.T) {
	reg := newRegistry()
	if err := command.RegisterTerminal(reg, command.TerminalDeps{Terminal: &commandtest.Terminal{}}); err != nil {
		t.Fatal(err)
	}
	two := 2
	// Each read answers another folder for t-1: the text and --json show the one read.
	data := changingData(reg, "terminal.list", func(n int) any {
		return pageapi.TerminalListResult{Items: []pageapi.Terminal{
			{ID: "t-1", Cwd: "/src/app/sub", LiveCwd: fmt.Sprintf("/src/app/sub%d", n), State: "running",
				Labels: []pageapi.TerminalLabel{{Name: "kind", Value: "shell"}, {Name: "project", Value: "r1"}, {Name: "worktree", Value: "/src/app"}}},
			{ID: "t-3", Cwd: "/home", LiveCwd: "/home/src", State: "running", Busy: true, Labels: []pageapi.TerminalLabel{{Name: "kind", Value: "shell"}}},
			{ID: "t-2", Cwd: "/tmp", State: "exited", ExitCode: &two, Labels: []pageapi.TerminalLabel{}},
		}}
	})
	res, err := reg.Invoke(context.Background(), command.Context{}, "terminal.list", nil)
	if err != nil {
		t.Fatal(err)
	}
	readOnce(t, data, res, "/src/app/sub1")
	lines := strings.Split(res.Message, "\n")
	want := [][]string{
		{"ID", "STATE", "CWD", "BUSY", "LABELS"},
		{"t-1", "running", "/src/app/sub1", "-", "kind=shell", "project=r1", "worktree=/src/app"},
		{"t-3", "running", "/home/src", "yes", "kind=shell"},
		{"t-2", "exited", "2", "/tmp", "-", "-"},
	}
	if len(lines) != len(want) {
		t.Fatalf("lines = %q", lines)
	}
	for i, w := range want {
		if got := strings.Fields(lines[i]); !slices.Equal(got, w) {
			t.Errorf("line %d = %q, want %q", i, got, w)
		}
	}
}
