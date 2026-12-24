package api

import (
	"context"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1/codefoundryv1connect"
	"github.com/alexwaumann/code-foundry/internal/bus"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/store/action"
	"github.com/alexwaumann/code-foundry/internal/store/action/actiontest"
)

func newActionServer(t *testing.T) (*actiontest.Fake, *Action, codefoundryv1connect.ActionServiceClient) {
	t.Helper()
	b := bus.New()
	fake := actiontest.New(b)
	h := NewAction(fake)
	route := h.Route()
	mux := http.NewServeMux()
	mux.Handle(route.Path, route.Handler)
	srv := httptest.NewUnstartedServer(mux)
	srv.EnableHTTP2 = true
	srv.StartTLS()
	t.Cleanup(srv.Close)
	return fake, h, codefoundryv1connect.NewActionServiceClient(srv.Client(), srv.URL)
}

func TestActionUnary(t *testing.T) {
	fake, h, c := newActionServer(t)
	ctx := context.Background()
	res, err := h.Create(ctx, command.CreateActionParams{
		ProjectID: "web", Name: "Test", Command: "go test ./...", Icon: v1.ActionIcon_ACTION_ICON_TEST, InTerminal: true,
	})
	if err != nil {
		t.Fatal(err)
	}
	a := res
	if a.GetId() == "" || a.GetIcon() != v1.ActionIcon_ACTION_ICON_TEST || !a.GetInTerminal() || a.GetCreatedAt() == nil {
		t.Fatalf("Create = %v", a)
	}
	if _, err := h.Create(ctx, command.CreateActionParams{ProjectID: "web", Name: "test", Command: "x"}); connect.CodeOf(err) != connect.CodeFailedPrecondition {
		t.Errorf("duplicate: %v", err)
	}
	// An unset icon is the default; only set fields change.
	plain, err := h.Create(ctx, command.CreateActionParams{ProjectID: "web", Name: "Build", Command: "make"})
	if err != nil || plain.GetIcon() != v1.ActionIcon_ACTION_ICON_PLAY {
		t.Fatalf("Create default icon = %v, %v", plain, err)
	}
	name, f := "Unit tests", false
	up, err := h.Update(ctx, command.UpdateActionParams{ID: a.GetId(), Name: &name, InTerminal: &f})
	if err != nil || up.GetName() != name || up.GetInTerminal() || up.GetCommand() != "go test ./..." {
		t.Fatalf("Update = %v, %v", up, err)
	}
	if _, err := h.Update(ctx, command.UpdateActionParams{ID: "a-nope", Name: &name}); connect.CodeOf(err) != connect.CodeNotFound {
		t.Errorf("Update unknown: %v", err)
	}
	unspecified := v1.ActionIcon_ACTION_ICON_UNSPECIFIED
	if _, err := h.Update(ctx, command.UpdateActionParams{ID: a.GetId(), Icon: &unspecified}); connect.CodeOf(err) != connect.CodeInvalidArgument {
		t.Errorf("Update to no icon: %v", err)
	}

	run, err := h.Run(ctx, command.RunActionParams{Action: "unit TESTS", ThreadID: "s1", ProjectID: "web",
		Mode: v1.ActionRunMode_ACTION_RUN_MODE_TERMINAL})
	if err != nil {
		t.Fatal(err)
	}
	r := run
	if r.GetMode() != v1.ActionRunMode_ACTION_RUN_MODE_TERMINAL || r.GetState() != v1.ActionRunState_ACTION_RUN_STATE_RUNNING ||
		r.GetTerminalId() == "" || r.GetTrigger() != v1.ActionRunTrigger_ACTION_RUN_TRIGGER_USER {
		t.Fatalf("Run = %v", r)
	}
	if ran := fake.Ran(); len(ran) != 1 || ran[0] != (action.RunOptions{Action: "unit TESTS", ThreadID: "s1", ProjectID: "web", Mode: action.ModeTerminal}) {
		t.Errorf("Ran = %+v", ran)
	}
	if _, err := h.Run(ctx, command.RunActionParams{Action: "deploy", ProjectID: "web"}); connect.CodeOf(err) != connect.CodeNotFound {
		t.Errorf("Run unknown: %v", err)
	}

	waited := make(chan *v1.ActionRun, 1)
	go func() {
		res, err := h.WaitRun(ctx, r.GetId())
		if err != nil {
			t.Error(err)
			waited <- nil
			return
		}
		waited <- res
	}()
	time.Sleep(20 * time.Millisecond)
	if err := fake.Finish(r.GetId(), 2, "FAIL\n\xff"); err != nil {
		t.Fatal(err)
	}
	select {
	case w := <-waited:
		if w.GetState() != v1.ActionRunState_ACTION_RUN_STATE_EXITED || w.GetExitCode() != 2 || w.GetOutput() != "FAIL\n\uFFFD" {
			t.Errorf("WaitRun = %v", w)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("WaitRun did not return")
	}
	list, err := h.List(ctx, "web")
	if err != nil || len(list.Actions) != 2 || len(list.Runs) != 1 || list.Runs[0].GetOutput() != "" {
		t.Fatalf("List = %v, %v", list, err)
	}
	if other, _ := h.List(ctx, "api"); len(other.Actions)+len(other.Runs) != 0 {
		t.Errorf("List api = %v", other)
	}
	if lr := list.LastRuns; len(lr) != 1 || lr[0].GetRunId() != r.GetId() || lr[0].GetThreadId() != "s1" ||
		lr[0].GetMode() != v1.ActionRunMode_ACTION_RUN_MODE_TERMINAL || lr[0].GetStartedAt() == nil {
		t.Errorf("List last runs = %v", lr)
	}
	// The card's pick: the thread's last run, else the project's, else the first action.
	pick := func(project, thread string) *v1.LastActionRunResponse {
		t.Helper()
		res, err := c.LastRun(ctx, connect.NewRequest(&v1.LastActionRunRequest{ProjectId: project, ThreadId: thread}))
		if err != nil {
			t.Fatal(err)
		}
		return res.Msg
	}
	if p := pick("web", "s1"); p.GetSource() != v1.ActionPickSource_ACTION_PICK_SOURCE_THREAD || p.GetAction().GetId() != a.GetId() || p.GetLast().GetRunId() != r.GetId() {
		t.Errorf("LastRun s1 = %v", p)
	}
	if p := pick("web", "s2"); p.GetSource() != v1.ActionPickSource_ACTION_PICK_SOURCE_PROJECT || p.GetAction().GetId() != a.GetId() {
		t.Errorf("LastRun s2 = %v", p)
	}
	if p := pick("api", "s1"); p.GetSource() != v1.ActionPickSource_ACTION_PICK_SOURCE_UNSPECIFIED || p.GetAction() != nil {
		t.Errorf("LastRun without actions = %v", p)
	}
	if _, err := c.LastRun(ctx, connect.NewRequest(&v1.LastActionRunRequest{ThreadId: "s1"})); connect.CodeOf(err) != connect.CodeInvalidArgument {
		t.Errorf("LastRun without a project: %v", err)
	}
	if err := h.Delete(ctx, a.GetId()); err != nil {
		t.Fatal(err)
	}
	if p := pick("web", "s1"); p.GetSource() != v1.ActionPickSource_ACTION_PICK_SOURCE_FIRST || p.GetAction().GetName() != "Build" || p.GetLast() != nil {
		t.Errorf("LastRun after the delete = %v", p)
	}
	if _, err := c.GetRun(ctx, connect.NewRequest(&v1.GetActionRunRequest{RunId: "r-nope"})); connect.CodeOf(err) != connect.CodeNotFound {
		t.Errorf("GetRun unknown: %v", err)
	}
}

func TestActionEvents(t *testing.T) {
	b := bus.New()
	fake := actiontest.New(b)
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	if _, err := fake.Create(ctx, action.CreateOptions{ProjectID: "web", Name: "Lint", Command: "make lint"}); err != nil {
		t.Fatal(err)
	}
	stream := watchSource(t, ctx, EventsDeps{Bus: b, Action: fake}, v1.EventSource_EVENT_SOURCE_ACTION, (*v1.Event).GetAction)
	next := func() *v1.ActionEvent {
		t.Helper()
		if !stream.Receive() {
			t.Fatalf("stream ended: %v", stream.Err())
		}
		return stream.Msg()
	}
	if s := next().GetSnapshot(); len(s.GetActions()) != 1 || s.GetActions()[0].GetName() != "Lint" {
		t.Fatalf("snapshot = %v", s)
	}
	r, err := fake.Run(ctx, action.RunOptions{Action: "lint", ProjectID: "web", Worktree: "/w"})
	if err != nil {
		t.Fatal(err)
	}
	if u := next().GetRunUpdated(); u.GetId() != r.ID || u.GetState() != v1.ActionRunState_ACTION_RUN_STATE_RUNNING {
		t.Fatalf("run_updated = %v", u)
	}
	if err := fake.Finish(r.ID, 1, "secret output"); err != nil {
		t.Fatal(err)
	}
	if u := next().GetRunUpdated(); u.GetState() != v1.ActionRunState_ACTION_RUN_STATE_EXITED || u.GetOutput() != "" {
		t.Fatalf("run_updated = %v", u)
	}
	f := next().GetRunFinished()
	if f.GetRunId() != r.ID || f.GetExitCode() != 1 || f.GetActionName() != "Lint" || f.GetProjectId() != "web" ||
		f.GetMode() != v1.ActionRunMode_ACTION_RUN_MODE_BACKGROUND || f.GetTrigger() != v1.ActionRunTrigger_ACTION_RUN_TRIGGER_USER {
		t.Fatalf("run_finished = %v", f)
	}
	if err := fake.Delete(ctx, r.ActionID); err != nil {
		t.Fatal(err)
	}
	if id := next().GetRemovedId(); id != r.ActionID {
		t.Fatalf("removed_id = %q", id)
	}
}
