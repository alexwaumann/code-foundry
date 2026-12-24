package command_test

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"testing"
	"time"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/bus"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/command/all"
	"github.com/alexwaumann/code-foundry/internal/command/commandtest"
	"github.com/alexwaumann/code-foundry/internal/version"
)

type fixture struct {
	reg     *command.Registry
	emit    *commandtest.Emitter
	term    *commandtest.Terminal
	project *commandtest.Project
}

func newFixture(t *testing.T) fixture {
	t.Helper()
	f := fixture{
		reg:     newRegistry(),
		emit:    &commandtest.Emitter{Delivered: 3, OpenWindows: 2},
		term:    &commandtest.Terminal{Terminals: []*v1.Terminal{{Id: "t9"}}},
		project: &commandtest.Project{},
	}
	start := time.Unix(1000, 0)
	err := all.Register(f.reg, all.Deps{
		Daemon: command.DaemonInfo{
			PID: 42, Version: version.Info{Version: "1.2.3", Commit: "abc", GoVersion: "go1.26"},
			Started: start, Home: "/h", Socket: "/h/daemon.sock",
			Now: func() time.Time { return start.Add(90 * time.Second) },
		},
		Emitter:  f.emit,
		Terminal: f.term,
		Project:  f.project,
		Thread:   &commandtest.Thread{},
		// "plain" (at /plain) is a project without git.
		NotGit: func(c command.Context) bool { return c.ActiveProjectID == "plain" || c.ActiveWorktreePath == "/plain" },
	})
	if err != nil {
		t.Fatal(err)
	}
	// A worktree that project.worktree.new made reads as git.worktree has it: a checkout
	// whose status is current.
	f.reg.SetData(commandtest.NewData().AnswerFunc("git.worktree", func(args json.RawMessage) (any, error) {
		var a struct {
			Worktree string `json:"worktree"`
		}
		err := json.Unmarshal(args, &a)
		return map[string]any{"path": a.Worktree, "state": "current"}, err
	}))
	return f
}

func TestAvailability(t *testing.T) {
	f := newFixture(t)
	tests := []struct {
		cmd  string
		ctx  command.Context
		want bool
	}{
		{"app.status", command.Context{}, true},
		{"terminal.open", command.Context{}, true},
		{"notification.post", command.Context{}, true},
		{"thread.usage", command.Context{}, true},
		{"thread.usage", command.Context{Window: true, ActiveView: "thread"}, false},
		{"view.usage", command.Context{Window: true, ActiveView: "thread"}, true},
		{"terminal.new", command.Context{}, true}, // the CLI (no view): owner from --cwd
		{"terminal.new", command.Context{Window: true, ActiveView: "pullrequests"}, false},
		{"terminal.new", command.Context{ActiveThreadID: "s1"}, true},
		{"terminal.close", command.Context{}, false},
		{"terminal.close", command.Context{ActiveTerminalID: "t1"}, true},
		{"terminal.kill", command.Context{}, false},
		{"terminal.kill", command.Context{ActiveTerminalID: "t1"}, true},
		{"terminal.remove", command.Context{ActiveTerminalID: "t1"}, true},
		{"terminal.find", command.Context{}, true}, // the CLI (no view): windows decide
		{"terminal.find", command.Context{Window: true, ActiveView: "thread", ActiveThreadID: "s1"}, false},
		{"terminal.find", command.Context{Window: true, ActiveView: "thread", ActiveThreadID: "s1", ActiveTerminalID: "t1"}, true},
		{"terminal.find.next", command.Context{Window: true, ActiveView: "projects", ActiveTerminalID: "t1"}, true},
		{"terminal.find.previous", command.Context{Window: true, ActiveView: "projects"}, false},
		{"page.find", command.Context{}, true},
		{"page.find", command.Context{Window: true, ActiveView: "prs"}, true}, // a page is in any view: the window knows
		{"project.add", command.Context{}, true},
		{"project.unregister", command.Context{}, false},
		{"project.unregister", command.Context{ActiveProjectID: "r1"}, true},
		{"project.worktree.new", command.Context{}, false},
		{"project.worktree.new", command.Context{ActiveProjectID: "r1"}, true},
		{"project.worktree.remove", command.Context{ActiveProjectID: "r1"}, false},
		{"project.worktree.remove", command.Context{ActiveProjectID: "r1", ActiveWorktreePath: "/wt"}, true},
		{"project.worktree.remove", command.Context{ActiveWorktreePath: "/wt"}, true}, // the path names the project
		{"project.refresh", command.Context{}, true},
		// A project without git: its one checkout, no worktrees, Initialize Git.
		{"project.worktree.new", command.Context{ActiveProjectID: "plain"}, false},
		{"project.worktree.remove", command.Context{ActiveProjectID: "plain", ActiveWorktreePath: "/plain"}, false},
		{"project.git.init", command.Context{}, false},
		{"project.git.init", command.Context{ActiveProjectID: "r1"}, false},
		{"project.git.init", command.Context{ActiveProjectID: "plain"}, true},
		{"project.git.init", command.Context{ActiveProjectID: "plain", ActiveWorktreePath: "/plain"}, true},
		{"project.unregister", command.Context{ActiveProjectID: "plain"}, true},
		{"project.refresh", command.Context{ActiveProjectID: "plain"}, true},
		{"git.fetch", command.Context{ActiveProjectID: "plain", ActiveWorktreePath: "/plain"}, false},
		{"git.push", command.Context{ActiveProjectID: "plain", ActiveWorktreePath: "/plain"}, false},
		{"pr.create", command.Context{ActiveProjectID: "plain", ActiveWorktreePath: "/plain"}, false},
		{"worktree.reveal", command.Context{ActiveProjectID: "plain", ActiveWorktreePath: "/plain"}, true},
		{"worktree.open.editor", command.Context{ActiveProjectID: "plain", ActiveWorktreePath: "/plain"}, true},
		{"thread.new", command.Context{ActiveProjectID: "plain", ActiveWorktreePath: "/plain"}, true},
		// The composer may target no project at all (thread.new --no-project).
		{"thread.new", command.Context{Window: true, ActiveView: "compose"}, true},
		{"thread.new", command.Context{Window: true, ActiveView: "prs"}, false},
		{"terminal.new", command.Context{ActiveProjectID: "plain", ActiveWorktreePath: "/plain"}, true},
	}
	for _, tt := range tests {
		c, _ := f.reg.Get(tt.cmd)
		if got := c.Available(tt.ctx); got != tt.want {
			t.Errorf("%s available in %+v = %v, want %v", tt.cmd, tt.ctx, got, tt.want)
		}
	}
}

func TestBuiltinCommands(t *testing.T) {
	t.Setenv("HOME", "/Users/me")
	t.Setenv("SHELL", "/bin/fish")
	notFound := connect.NewError(connect.CodeNotFound, errors.New("no such terminal"))
	tests := []struct {
		name      string
		cmd       string
		ctx       command.Context
		args      map[string]string
		backendEr error
		wantErr   error
		wantCode  connect.Code
		wantMsg   string
		wantJSON  string // substring of EncodeJSON
		wantReq   any    // last backend request or emitted intent
	}{
		{name: "daemon.start with a daemon", cmd: "daemon.start", wantMsg: "the daemon runs already (pid 42)", wantJSON: `{"pid":42,"started":false}`},
		{name: "notification.post --toast", cmd: "notification.post", args: map[string]string{"title": "hi", "body": "there", "level": "warning", "toast": "true"},
			wantMsg: "windows=2", wantJSON: `{"windows":2}`,
			wantReq: &v1.UiIntent{Intent: &v1.UiIntent_Notify_{Notify: &v1.UiIntent_Notify{
				Level: v1.UiIntent_Notify_LEVEL_WARNING, Title: "hi", Body: "there"}}}},
		{name: "notification.post --toast success", cmd: "notification.post", args: map[string]string{"title": "Deployed", "level": "success", "toast": "true"}, wantMsg: "windows=2",
			wantReq: &v1.UiIntent{Intent: &v1.UiIntent_Notify_{Notify: &v1.UiIntent_Notify{
				Level: v1.UiIntent_Notify_LEVEL_SUCCESS, Title: "Deployed"}}}},
		{name: "notification.post success is a toast's", cmd: "notification.post", args: map[string]string{"title": "Deployed", "level": "success"}, wantErr: command.ErrInvalidArgs},
		{name: "notification.post --toast keeps nothing", cmd: "notification.post", args: map[string]string{"title": "hi", "key": "k", "toast": "true"}, wantErr: command.ErrInvalidArgs},
		{name: "notification.post --toast unknown level", cmd: "notification.post", args: map[string]string{"title": "hi", "level": "attention", "toast": "true"}, wantErr: command.ErrInvalidArgs},
		{name: "notification.post --toast default level", cmd: "notification.post", args: map[string]string{"title": "hi", "toast": "true"}, wantMsg: "windows=2",
			wantReq: &v1.UiIntent{Intent: &v1.UiIntent_Notify_{Notify: &v1.UiIntent_Notify{
				Level: v1.UiIntent_Notify_LEVEL_INFO, Title: "hi"}}}},
		{name: "notification.post --toast missing title", cmd: "notification.post", args: map[string]string{"toast": "true"}, wantErr: command.ErrInvalidArgs},
		{name: "palette.open", cmd: "palette.open", ctx: command.Context{Window: true, ActiveView: "thread"}, args: map[string]string{"query": "term"}, wantMsg: "windows=2",
			wantReq: &v1.UiIntent{Intent: &v1.UiIntent_OpenPalette_{OpenPalette: &v1.UiIntent_OpenPalette{Query: "term"}}}},
		{name: "palette.open is the window's", cmd: "palette.open", ctx: command.Context{ActiveThreadID: "s-1", Origin: command.OriginCLI},
			args: map[string]string{"query": "term"}, wantErr: command.ErrUnavailable},
		{name: "terminal.open from context", cmd: "terminal.open", ctx: command.Context{ActiveTerminalID: "t9", Origin: command.OriginCLI},
			wantReq: &v1.UiIntent{Intent: &v1.UiIntent_FocusTerminal_{FocusTerminal: &v1.UiIntent_FocusTerminal{TerminalId: "t9"}}}},
		{name: "terminal.open needs an id", cmd: "terminal.open", wantErr: command.ErrInvalidArgs},
		// A short id passes resolution through; it is not delivered as if it named one.
		{name: "terminal.open of no terminal", cmd: "terminal.open", args: map[string]string{"id": "x"}, wantCode: connect.CodeNotFound},
		{name: "ui.focus.project", cmd: "ui.focus.project", args: map[string]string{"project": "r1", "worktree": "~/wt"},
			wantReq: &v1.UiIntent{Intent: &v1.UiIntent_FocusProject_{FocusProject: &v1.UiIntent_FocusProject{ProjectId: "r1", WorktreePath: "/Users/me/wt"}}}},
		// terminal.new's owners and defaults: commands_terminal_test.go.
		{name: "terminal.new relative cwd", cmd: "terminal.new", args: map[string]string{"cwd": "rel"}, wantErr: command.ErrInvalidArgs},
		{name: "terminal.kill", cmd: "terminal.kill", args: map[string]string{"id": "t3"}, wantMsg: "killed terminal t3",
			wantReq: commandtest.KillTerminal{ID: "t3"}},
		{name: "terminal.kill backend error passes through", cmd: "terminal.kill", args: map[string]string{"id": "t3"},
			backendEr: notFound, wantErr: notFound},
		{name: "terminal.remove from context", cmd: "terminal.remove", ctx: command.Context{ActiveTerminalID: "t4"},
			wantMsg: "removed terminal t4", wantReq: commandtest.RemoveTerminal{ID: "t4"}},
		{name: "project.add with a folder registers it", cmd: "project.add", args: map[string]string{"path": "~/src/app"},
			wantMsg: "registered repo (r1)", wantJSON: `"id":"r1"`,
			wantReq: &v1.RegisterProjectRequest{Path: "/Users/me/src/app"}},
		{name: "project.add without a folder opens the dialog in the windows", cmd: "project.add", wantMsg: "windows=2"},
		{name: "project.list without projects", cmd: "project.list", wantMsg: "no projects"},
		{name: "project.unregister without a project", cmd: "project.unregister", wantErr: command.ErrInvalidArgs},
		{name: "project.worktree.new with explicit project", cmd: "project.worktree.new", args: map[string]string{"project": "r2", "branch": "feat", "base": "main"},
			wantMsg: "created worktree /wt/feat on feat",
			wantReq: command.CreateWorktreeParams{ProjectID: "r2", Branch: "feat", BaseRef: "main", Fetch: true}},
		{name: "project.worktree.new from context", cmd: "project.worktree.new", ctx: command.Context{ActiveProjectID: "r1"}, args: map[string]string{"branch": "x"},
			wantReq: command.CreateWorktreeParams{ProjectID: "r1", Branch: "x", Fetch: true}},
		{name: "project.worktree.new without fetch", cmd: "project.worktree.new", ctx: command.Context{ActiveProjectID: "r1"},
			args:    map[string]string{"branch": "x", "base": "origin/dev", "fetch": "false"},
			wantReq: command.CreateWorktreeParams{ProjectID: "r1", Branch: "x", BaseRef: "origin/dev"}},
		{name: "project.worktree.new from a local branch", cmd: "project.worktree.new", ctx: command.Context{ActiveProjectID: "r1"},
			args:    map[string]string{"branch": "x", "base": "feat/lead", "base-from-origin": "no"},
			wantReq: command.CreateWorktreeParams{ProjectID: "r1", Branch: "x", BaseRef: "feat/lead", Fetch: true, BaseFromOrigin: new(false)}},
		{name: "project.worktree.new from origin's copy", cmd: "project.worktree.new", ctx: command.Context{ActiveProjectID: "r1"},
			args:    map[string]string{"branch": "x", "base": "main", "base-from-origin": "yes"},
			wantReq: command.CreateWorktreeParams{ProjectID: "r1", Branch: "x", BaseRef: "main", Fetch: true, BaseFromOrigin: new(true)}},
		{name: "project.worktree.new base-from-origin takes yes or no", cmd: "project.worktree.new", ctx: command.Context{ActiveProjectID: "r1"},
			args: map[string]string{"branch": "x", "base-from-origin": "off"}, wantErr: command.ErrInvalidArgs},
		{name: "project.worktree.new needs a branch", cmd: "project.worktree.new", ctx: command.Context{ActiveProjectID: "r1"}, wantErr: command.ErrInvalidArgs},
		{name: "project.worktree.new without a project", cmd: "project.worktree.new", args: map[string]string{"branch": "x"}, wantErr: command.ErrInvalidArgs},
		{name: "project.worktree.remove", cmd: "project.worktree.remove", ctx: command.Context{ActiveProjectID: "r1", ActiveWorktreePath: "/wt/x"},
			args: map[string]string{"force": "true"}, wantMsg: "removed worktree /wt/x",
			wantReq: command.RemoveWorktreeParams{ProjectID: "r1", Path: "/wt/x", Force: true}},
		{name: "project.refresh all", cmd: "project.refresh", wantMsg: "refreshed all projects", wantReq: commandtest.RefreshProject{}},
		{name: "project.refresh active", cmd: "project.refresh", ctx: command.Context{ActiveProjectID: "r1"}, wantMsg: "refreshed r1",
			wantReq: commandtest.RefreshProject{ID: "r1"}},
		{name: "project.git.init from context", cmd: "project.git.init", ctx: command.Context{ActiveProjectID: "plain"},
			wantMsg: "initialized git in notes on main", wantJSON: `"id":"plain"`, wantReq: commandtest.InitGit{ID: "plain"}},
		{name: "project.git.init with an explicit project", cmd: "project.git.init", args: map[string]string{"project": "plain"},
			wantReq: commandtest.InitGit{ID: "plain"}},
		{name: "project.git.init in a git project", cmd: "project.git.init", ctx: command.Context{ActiveProjectID: "r1"}, wantErr: command.ErrUnavailable},
		{name: "project.worktree.new in a project without git", cmd: "project.worktree.new", ctx: command.Context{ActiveProjectID: "plain"},
			args: map[string]string{"branch": "x"}, wantErr: command.ErrUnavailable},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			f := newFixture(t)
			f.term.Err, f.project.Err = tt.backendEr, tt.backendEr
			res, err := f.reg.Invoke(context.Background(), tt.ctx, tt.cmd, tt.args, command.Confirmed(true))
			if tt.wantCode != 0 {
				if connect.CodeOf(err) != tt.wantCode {
					t.Fatalf("err = %v, want code %v", err, tt.wantCode)
				}
				return
			}
			if !errors.Is(err, tt.wantErr) {
				t.Fatalf("err = %v, want %v", err, tt.wantErr)
			}
			if err != nil {
				return
			}
			if tt.wantMsg != "" && res.Message != tt.wantMsg {
				t.Errorf("message = %q, want %q", res.Message, tt.wantMsg)
			}
			js, err := res.EncodeJSON()
			if err != nil || !strings.Contains(js, tt.wantJSON) {
				t.Errorf("json = %s (err %v), want containing %s", js, err, tt.wantJSON)
			}
			if tt.wantReq != nil {
				var last any
				if strings.HasPrefix(tt.cmd, "ui.") || tt.cmd == "notification.post" || tt.cmd == "palette.open" || tt.cmd == "terminal.open" {
					if in := f.emit.Intents(); len(in) > 0 {
						last = in[len(in)-1]
					}
				} else {
					reqs := append(f.term.Requests(), f.project.Requests()...)
					if len(reqs) > 0 {
						last = reqs[len(reqs)-1]
					}
				}
				if !commandtest.Equal(last, tt.wantReq) {
					t.Errorf("request = %v, want %v", last, tt.wantReq)
				}
			}
		})
	}
}

func TestBusEmitter(t *testing.T) {
	b := bus.New()
	e := command.BusEmitter{Bus: b}
	intent := &v1.UiIntent{Intent: &v1.UiIntent_OpenPalette_{OpenPalette: &v1.UiIntent_OpenPalette{}}}
	if n := e.Emit(intent); n != 0 {
		t.Fatalf("delivered %d with no watchers", n)
	}
	sub := bus.Subscribe[command.IntentEvent](b, 1)
	defer sub.Close()
	if n := e.Emit(intent); n != 1 {
		t.Fatalf("delivered %d, want 1", n)
	}
	if got := <-sub.C(); got.Intent != intent {
		t.Fatal("watcher got a different intent")
	}
	// A bus subscription is no window: windows come from CountWindows (none without it).
	if n := e.Windows(); n != 0 {
		t.Errorf("windows = %d without CountWindows, want 0", n)
	}
	if n := (command.BusEmitter{Bus: b, CountWindows: func() int { return 3 }}).Windows(); n != 3 {
		t.Errorf("windows = %d, want 3", n)
	}
}

func TestEncodeJSON(t *testing.T) {
	tests := []struct {
		name string
		in   any
		want string
	}{
		{"nil", nil, ""},
		{"struct", command.EmitResult{Windows: 1, Receivers: 2}, `{"windows":1,"receivers":2}`},
		{"proto uses protojson names", &v1.Terminal{Id: "t1", ExitCode: 3}, `{"id":"t1","exitCode":3}`},
	}
	for _, tt := range tests {
		got, err := command.Result{JSON: tt.in}.EncodeJSON()
		if err != nil || strings.ReplaceAll(got, " ", "") != tt.want {
			t.Errorf("%s: got %s, %v; want %s", tt.name, got, err, tt.want)
		}
	}
}
