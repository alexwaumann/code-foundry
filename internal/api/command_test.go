package api

import (
	"context"
	"errors"
	"fmt"
	"testing"

	"connectrpc.com/connect"
	"google.golang.org/protobuf/proto"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/command/commandtest"
	"github.com/alexwaumann/code-foundry/internal/detached"
	"github.com/alexwaumann/code-foundry/internal/refuse"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

func TestCommandErrorCodes(t *testing.T) {
	backend := connect.NewError(connect.CodeNotFound, errors.New("no such terminal"))
	tests := []struct {
		name string
		err  error
		want connect.Code
		why  pageapi.ErrorCode // of a command's own failure
		said pageapi.ErrorCode // in a PageCallFailure detail
	}{
		{"unknown command", fmt.Errorf("%w %q", command.ErrUnknownCommand, "x.y"), connect.CodeNotFound, "", ""},
		{"arg error", fmt.Errorf("x.y: %w", command.InvalidArg("a", "bad")), connect.CodeInvalidArgument, "", ""},
		{"unavailable", fmt.Errorf("x.y: %w", command.ErrUnavailable), connect.CodeFailedPrecondition, "", pageapi.Unavailable},
		{"absent", &command.AbsentError{Name: "hello.hi", Why: "Hello is disabled"}, connect.CodeFailedPrecondition, "", pageapi.Unavailable},
		{"a passing refusal of a store", fmt.Errorf("x.y: %w", refuse.Passing("thread s-1 is starting")), connect.CodeFailedPrecondition, "", pageapi.Unavailable},
		{"a store's refusal of what changed since", fmt.Errorf("x.y: %w", refuse.Changed("pull request #1 has new commits")), connect.CodeFailedPrecondition, "", pageapi.Changed},
		{"a store's refusal of what is gone", fmt.Errorf("x.y: %w", refuse.Gone("folder /w is missing")), connect.CodeFailedPrecondition, "", pageapi.NotFound},
		{"backend connect error keeps its code", fmt.Errorf("wrapped: %w", backend), connect.CodeNotFound, "", ""},
		{"backend unimplemented", connect.NewError(connect.CodeUnimplemented, errors.New("nope")), connect.CodeUnimplemented, "", ""},
		{"canceled", context.Canceled, connect.CodeCanceled, "", ""},
		{"deadline", fmt.Errorf("git: %w", context.DeadlineExceeded), connect.CodeDeadlineExceeded, "", ""},
		{"other", errors.New("git exploded"), connect.CodeUnknown, "", ""},
		{"command failed", command.Failed(errors.New("it broke")), connect.CodeFailedPrecondition, pageapi.Failed, ""},
		{"command failed: down", command.Failed(fmt.Errorf("%w: plugin x is disabled", command.ErrUnavailable)), connect.CodeFailedPrecondition, pageapi.Unavailable, ""},
		{"command failed: bad args", command.Failed(command.InvalidArg("", "no such run")), connect.CodeInvalidArgument, pageapi.Invalid, ""},
		{"command failed: too slow", command.Failed(fmt.Errorf("plugin x: %w", context.DeadlineExceeded)), connect.CodeFailedPrecondition, pageapi.Timeout, ""},
		{"goes on", connect.NewError(connect.CodeDeadlineExceeded, &detached.Error{What: "Push", Follow: "worktree.list", Err: context.DeadlineExceeded}),
			connect.CodeDeadlineExceeded, pageapi.Running, ""},
		{"goes on, from a store", fmt.Errorf("publish: %w", &detached.Error{What: "Publishing", Follow: "project.list", Err: context.Canceled}),
			connect.CodeDeadlineExceeded, pageapi.Running, ""},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			err := commandError("x.y", tt.err)
			if got := connect.CodeOf(err); got != tt.want {
				t.Fatalf("code = %v, want %v", got, tt.want)
			}
			var ce *connect.Error
			failed, why := false, ""
			if errors.As(err, &ce) {
				for _, d := range ce.Details() {
					if m, derr := d.Value(); derr == nil {
						if cf, ok := m.(*v1.CommandFailed); ok && cf.GetCommand() == "x.y" {
							failed, why = true, cf.GetCode()
						}
					}
				}
			}
			if failed != (tt.why != "") || why != string(tt.why) {
				t.Errorf("CommandFailed detail = %v (%q), want %q", failed, why, tt.why)
			}
			if ce != nil {
				if said, _ := refuse.WireCode(ce); said != tt.said {
					t.Errorf("PageCallFailure code = %q, want %q", said, tt.said)
				}
			}
		})
	}
}

// A watched dev plugin's failed build, through the plugin backend, is the command's own
// failure: its words without the code, and the CommandFailed detail (the CLI exits 1).
func TestCommandErrorDevBuildFailed(t *testing.T) {
	store := fmt.Errorf("%w (exit 2); the running plugin is unchanged:\nmain.go:3: undefined: x", plugin.ErrDevBuildFailed)
	err := commandError("plugin.install", pluginError(store))
	var ce *connect.Error
	if !errors.As(err, &ce) || ce.Code() != connect.CodeFailedPrecondition || ce.Message() != store.Error() {
		t.Fatalf("got %v", err)
	}
	failed := false
	for _, d := range ce.Details() {
		if m, derr := d.Value(); derr == nil {
			if cf, ok := m.(*v1.CommandFailed); ok && cf.GetCommand() == "plugin.install" {
				failed = true
			}
		}
	}
	if !failed {
		t.Error("no CommandFailed detail")
	}
}

func newTestRegistry(t *testing.T) *command.Registry {
	t.Helper()
	r := command.NewRegistry()
	err := r.RegisterAll(
		command.Command{
			Name: "demo.kill", Title: "Kill Terminal", Category: "Terminal", Keybindings: []string{"cmd+shift+w"},
			Args: []command.ArgSpec{
				{Name: "id", Type: command.String, Required: true, Context: command.ContextTerminal, Description: "Terminal id"},
				{Name: "signal", Type: command.Enum, Enum: []string{"hup", "kill"}, Default: "hup"},
			},
			When: func(c command.Context) bool { return c.ActiveTerminalID != "" },
			Run: func(_ context.Context, _ command.Context, a command.Args) (command.Result, error) {
				return command.Result{Message: "killed " + a.String("id"), JSON: map[string]string{"id": a.String("id")}}, nil
			},
		},
		command.Command{
			Name: "fake.register", Title: "Fake Register", Category: "Fake", ReadOnly: true,
			Args: []command.ArgSpec{{Name: "path", Type: command.Path, Required: true},
				{Name: "project", Type: command.String, Context: command.ContextProject, Description: "Project (default: all)"}},
			Run: func(context.Context, command.Context, command.Args) (command.Result, error) {
				return command.Result{}, nil
			},
		},
	)
	if err != nil {
		t.Fatal(err)
	}
	return r
}

func TestCommandList(t *testing.T) {
	h := NewCommand(newTestRegistry(t))
	ctx := context.Background()

	res, err := h.List(ctx, connect.NewRequest(&v1.ListCommandsRequest{}))
	if err != nil {
		t.Fatal(err)
	}
	if n := len(res.Msg.GetCommands()); n != 1 || res.Msg.GetCommands()[0].GetName() != "fake.register" {
		t.Fatalf("available commands = %v, want only fake.register", res.Msg.GetCommands())
	}

	res, err = h.List(ctx, connect.NewRequest(&v1.ListCommandsRequest{
		Context:            &v1.UiContext{ActiveTerminalId: "t1"},
		IncludeUnavailable: true,
	}))
	if err != nil {
		t.Fatal(err)
	}
	cmds := res.Msg.GetCommands()
	if len(cmds) != 2 || cmds[0].GetName() != "fake.register" || cmds[1].GetName() != "demo.kill" {
		t.Fatalf("commands = %v, want fake.register, demo.kill", cmds)
	}
	kill := cmds[1]
	if !cmds[0].GetReadOnly() || kill.GetReadOnly() {
		t.Errorf("read_only: fake.register %v, demo.kill %v; want true, false", cmds[0].GetReadOnly(), kill.GetReadOnly())
	}
	if !kill.GetAvailable() || kill.GetCategory() != "Terminal" || kill.GetKeybindings()[0] != "cmd+shift+w" {
		t.Fatalf("demo.kill = %v", kill)
	}
	id, sig := kill.GetArgs()[0], kill.GetArgs()[1]
	if id.GetRequired() || id.GetDescription() != "Terminal id (default: the active terminal)" || id.GetType() != v1.ArgType_ARG_TYPE_STRING || !id.GetContextBound() {
		t.Errorf("context-bound arg = %v, want not required with default note", id)
	}
	if sig.GetType() != v1.ArgType_ARG_TYPE_ENUM || len(sig.GetEnumValues()) != 2 || sig.GetDefaultValue() != "hup" {
		t.Errorf("enum arg = %v", sig)
	}
	if p := cmds[0].GetArgs()[0]; !p.GetRequired() || p.GetType() != v1.ArgType_ARG_TYPE_PATH {
		t.Errorf("path arg = %v, want required path", p)
	}
	// A description with its own default is not given the context's as well.
	if p := cmds[0].GetArgs()[1]; p.GetDescription() != "Project (default: all)" {
		t.Errorf("description = %q, want its own default only", p.GetDescription())
	}
}

// What List offers a page is what cf.run runs for it: a plugin's own commands, not the app's
// (an operation's name, or a host verb such as plugin.secrets.list).
func TestCommandListForAPage(t *testing.T) {
	reg := command.NewRegistry()
	for _, name := range []string{"plugin.notes.add", "plugin.secrets.list", "thread.archive", "daemon.start"} {
		if err := reg.Register(command.Command{Name: name, Title: name, Category: "X", Run: func(context.Context, command.Context, command.Args) (command.Result, error) {
			return command.Result{}, nil
		}}); err != nil {
			t.Fatal(err)
		}
	}
	names := func(origin v1.CallOrigin) []string {
		res, err := NewCommand(reg).List(context.Background(), connect.NewRequest(&v1.ListCommandsRequest{Context: &v1.UiContext{Origin: origin}, IncludeUnavailable: true}))
		if err != nil {
			t.Fatal(err)
		}
		var out []string
		for _, c := range res.Msg.GetCommands() {
			out = append(out, c.GetName())
		}
		return out
	}
	if got := names(v1.CallOrigin_CALL_ORIGIN_PAGE); len(got) != 1 || got[0] != "plugin.notes.add" {
		t.Errorf("a page is offered %v, want only plugin.notes.add", got)
	}
	if got := names(v1.CallOrigin_CALL_ORIGIN_UNSPECIFIED); len(got) != 4 {
		t.Errorf("the window is offered %v, want all four", got)
	}
}

// A row goes over with its call and what it gives: the GUI's keys, palette and menus read it.
func TestCommandListHasRows(t *testing.T) {
	reg := command.NewRegistry()
	if err := reg.Register(command.Command{
		Name: "x.go", Title: "Go", Category: "X",
		Args: []command.ArgSpec{{Name: "edge", Type: command.Enum, Enum: []string{"left", "right"}, Positional: true}},
		Rows: []command.Row{{Args: map[string]string{"edge": "left"}, Title: "Go Left", Keybindings: []string{"cmd+l"}, NoPalette: true, Ask: []string{"edge"}}},
		Run: func(context.Context, command.Context, command.Args) (command.Result, error) {
			return command.Result{}, nil
		},
	}); err != nil {
		t.Fatal(err)
	}
	res, err := NewCommand(reg).List(context.Background(), connect.NewRequest(&v1.ListCommandsRequest{}))
	if err != nil {
		t.Fatal(err)
	}
	want := &v1.CommandRow{Call: "x.go left", Args: map[string]string{"edge": "left"}, Title: "Go Left", Category: "X", Keybindings: []string{"cmd+l"}, Available: true, NoPalette: true, Ask: []string{"edge"}}
	if rows := res.Msg.GetCommands()[0].GetRows(); len(rows) != 1 || !proto.Equal(rows[0], want) {
		t.Errorf("rows = %v, want %v", rows, want)
	}
}

func TestCommandInvoke(t *testing.T) {
	h := NewCommand(newTestRegistry(t))
	tests := []struct {
		name     string
		req      *v1.InvokeCommandRequest
		wantCode connect.Code // 0 = success
		wantMsg  string
		wantJSON string
	}{
		{"ok", &v1.InvokeCommandRequest{Name: "demo.kill", Context: &v1.UiContext{ActiveTerminalId: "t1", Origin: v1.CallOrigin_CALL_ORIGIN_CLI}},
			0, "killed t1", `{"id":"t1"}`},
		{"explicit arg", &v1.InvokeCommandRequest{Name: "demo.kill", Context: &v1.UiContext{Origin: v1.CallOrigin_CALL_ORIGIN_CLI}, Args: map[string]string{"id": "t2"}},
			0, "killed t2", `{"id":"t2"}`},
		{"no json", &v1.InvokeCommandRequest{Name: "fake.register", Context: &v1.UiContext{Origin: v1.CallOrigin_CALL_ORIGIN_CLI}, Args: map[string]string{"path": "/r"}}, 0, "", ""},
		{"unknown", &v1.InvokeCommandRequest{Name: "nope.nope"}, connect.CodeNotFound, "", ""},
		{"unavailable", &v1.InvokeCommandRequest{Name: "demo.kill", Context: &v1.UiContext{ActiveView: "pullrequests"}}, connect.CodeFailedPrecondition, "", ""},
		{"missing context arg from the CLI", &v1.InvokeCommandRequest{Name: "demo.kill"}, connect.CodeInvalidArgument, "", ""},
		{"missing arg", &v1.InvokeCommandRequest{Name: "fake.register"}, connect.CodeInvalidArgument, "", ""},
		{"bad arg", &v1.InvokeCommandRequest{Name: "fake.register", Args: map[string]string{"path": "rel"}}, connect.CodeInvalidArgument, "", ""},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			res, err := h.Invoke(context.Background(), connect.NewRequest(tt.req))
			if tt.wantCode != 0 {
				if connect.CodeOf(err) != tt.wantCode {
					t.Fatalf("err = %v, want code %v", err, tt.wantCode)
				}
				return
			}
			if err != nil {
				t.Fatal(err)
			}
			if res.Msg.GetMessage() != tt.wantMsg || res.Msg.GetResultJson() != tt.wantJSON {
				t.Fatalf("response = %v, want message %q json %q", res.Msg, tt.wantMsg, tt.wantJSON)
			}
		})
	}
}

// A page's origin reaches the command: it is what tells a page from the CLI in its thread.
func TestContextOriginCrossesTheAPI(t *testing.T) {
	tests := []struct {
		name string
		ctx  *v1.UiContext
		want v1.CallOrigin
	}{
		{"a page", &v1.UiContext{ActiveThreadId: "s-1", Origin: v1.CallOrigin_CALL_ORIGIN_PAGE}, command.OriginPage},
		{"a plugin's panel", &v1.UiContext{ActiveView: "thread", Origin: v1.CallOrigin_CALL_ORIGIN_PLUGIN}, command.OriginPlugin},
		{"a thread's CLI", &v1.UiContext{ActiveThreadId: "s-1"}, v1.CallOrigin_CALL_ORIGIN_UNSPECIFIED},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			if got := contextFromProto(tt.ctx).Origin; got != tt.want {
				t.Errorf("Origin = %v, want %v", got, tt.want)
			}
			if got := command.UiContextToProto(contextFromProto(tt.ctx)).GetOrigin(); got != tt.want {
				t.Errorf("back to proto: %v, want %v", got, tt.want)
			}
		})
	}
}

// A call that says who it is keeps it; one with neither an origin nor a view is unknown,
// which is what makes the registry's strict path the default. contextFromProto's other
// users (a plugin surface's context, List) only read it.
func TestCallerContext(t *testing.T) {
	tests := []struct {
		name string
		ctx  *v1.UiContext
		want v1.CallOrigin
	}{
		{"no context", nil, command.OriginUnknown},
		{"no origin and no view", &v1.UiContext{ActiveThreadId: "s-1"}, command.OriginUnknown},
		{"the app's controls", &v1.UiContext{ActiveView: "thread", ActiveThreadId: "s-1"}, v1.CallOrigin_CALL_ORIGIN_UNSPECIFIED},
		{"the CLI", &v1.UiContext{Origin: v1.CallOrigin_CALL_ORIGIN_CLI}, command.OriginCLI},
		{"a thread's CLI", &v1.UiContext{ActiveThreadId: "s-1", Origin: v1.CallOrigin_CALL_ORIGIN_CLI}, command.OriginCLI},
		{"a page", &v1.UiContext{ActiveThreadId: "s-1", Origin: v1.CallOrigin_CALL_ORIGIN_PAGE}, command.OriginPage},
		{"a plugin", &v1.UiContext{Origin: v1.CallOrigin_CALL_ORIGIN_PLUGIN}, command.OriginPlugin},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			if got := callerContext(tt.ctx).Origin; got != tt.want {
				t.Errorf("Origin = %v, want %v", got, tt.want)
			}
		})
	}
}

// The rule holds through the API: a caller that does not say who it is runs a write only
// confirmed, and the question reaches the client as ConfirmationRequired.
func TestInvokeAsksAnUnnamedCallerThroughTheAPI(t *testing.T) {
	reg := command.NewRegistry()
	ran := 0
	if err := reg.Register(command.Command{Name: "x.runs", Title: "Runs", Category: "X",
		Run: func(context.Context, command.Context, command.Args) (command.Result, error) {
			ran++
			return command.Result{}, nil
		}}); err != nil {
		t.Fatal(err)
	}
	h := NewCommand(reg)
	tests := []struct {
		name      string
		ctx       *v1.UiContext
		confirmed bool
		runs      bool
	}{
		{"no context", nil, false, false},
		{"no origin, a thread", &v1.UiContext{ActiveThreadId: "s-1"}, false, false},
		{"the CLI", &v1.UiContext{ActiveThreadId: "s-1", Origin: v1.CallOrigin_CALL_ORIGIN_CLI}, false, true},
		{"the app", &v1.UiContext{ActiveView: "thread"}, false, true},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			ran = 0
			_, err := h.Invoke(context.Background(), connect.NewRequest(&v1.InvokeCommandRequest{Name: "x.runs", Context: tt.ctx, Confirmed: tt.confirmed}))
			if tt.runs {
				if err != nil || ran != 1 {
					t.Fatalf("err = %v, ran %d", err, ran)
				}
				return
			}
			if ran != 0 {
				t.Fatalf("ran %d", ran)
			}
			if got := connect.CodeOf(err); got != connect.CodeFailedPrecondition {
				t.Fatalf("code = %v", got)
			}
			var ce *connect.Error
			if !errors.As(err, &ce) || len(ce.Details()) != 1 {
				t.Fatalf("err = %v, want a ConfirmationRequired detail", err)
			}
			m, derr := ce.Details()[0].Value()
			if cr, ok := m.(*v1.ConfirmationRequired); derr != nil || !ok || cr.GetConfirmLabel() != "Allow" {
				t.Errorf("detail = %v (%v)", m, derr)
			}
		})
	}
}

// TestCommandErrorKeepsWords: a Connect error a command wrapped reaches the client with
// the command's words around its own message, and its code and details unchanged.
func TestCommandErrorKeepsWords(t *testing.T) {
	install := connect.NewError(connect.CodeUnavailable, errors.New("installer: exit status 1"))
	gone := connect.NewError(connect.CodeNotFound, errors.New("no project x"))
	detailed := connect.NewError(connect.CodeFailedPrecondition, errors.New("thread is running"))
	if d, err := connect.NewErrorDetail(&v1.CommandFailed{Command: "thread.archive"}); err == nil {
		detailed.AddDetail(d)
	}
	tests := []struct {
		name     string
		err      error
		code     connect.Code
		msg      string
		detailed bool
	}{
		{"bare", install, connect.CodeUnavailable, "installer: exit status 1", false},
		{"app.restart's install", fmt.Errorf("install %s: %w", "v0.2.0", install), connect.CodeUnavailable, "install v0.2.0: installer: exit status 1", false},
		{"ember.task.start's worker", fmt.Errorf("the worker did not start, so no task was added: %w", gone), connect.CodeNotFound,
			"the worker did not start, so no task was added: no project x", false},
		{"twice", fmt.Errorf("outer: %w", fmt.Errorf("inner: %w", gone)), connect.CodeNotFound, "outer: inner: no project x", false},
		{"details kept", fmt.Errorf("archive thread t1: %w", detailed), connect.CodeFailedPrecondition, "archive thread t1: thread is running", true},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			var ce *connect.Error
			if !errors.As(commandError("x.y", tt.err), &ce) {
				t.Fatal("not a connect error")
			}
			if ce.Code() != tt.code || ce.Message() != tt.msg {
				t.Errorf("got %v %q, want %v %q", ce.Code(), ce.Message(), tt.code, tt.msg)
			}
			if got := len(ce.Details()) > 0; got != tt.detailed {
				t.Errorf("details = %v, want %v", got, tt.detailed)
			}
		})
	}
}

// TestAppRestartInstallFailure: app.restart's failed install reaches the client as
// "install vX: " and the update store's reason, with the code Install answered.
func TestAppRestartInstallFailure(t *testing.T) {
	u := &commandtest.Update{
		Current:    &v1.UpdateStatus{State: v1.UpdateState_UPDATE_STATE_DOWNLOADED, TargetVersion: "v0.2.0"},
		InstallErr: updateError(errors.New("installer: exit status 1")),
	}
	r := command.NewRegistry()
	if err := command.RegisterApp(r, command.AppDeps{Update: u, Thread: &commandtest.Thread{}, Restart: func() { t.Error("restarted after a failed install") }}); err != nil {
		t.Fatal(err)
	}
	_, err := r.Invoke(context.Background(), command.Context{}, "app.restart", nil, command.Confirmed(true))
	var ce *connect.Error
	if !errors.As(commandError("app.restart", err), &ce) || ce.Code() != connect.CodeUnavailable || ce.Message() != "install v0.2.0: installer: exit status 1" {
		t.Fatalf("got %v", ce)
	}
}
