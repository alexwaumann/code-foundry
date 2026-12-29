package command_test

import (
	"errors"
	"strconv"
	"strings"
	"testing"
	"time"

	"connectrpc.com/connect"
	"google.golang.org/protobuf/types/known/timestamppb"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/command/commandtest"
)

// shownBy is the one ShowView that the window's own ask of name with args opened, by its params.
func shownBy(t *testing.T, reg *command.Registry, name string, args map[string]string) (map[string]string, error) {
	t.Helper()
	e := &commandtest.Emitter{Delivered: 1, OpenWindows: 1}
	reg.SetDialogs(command.AppDialogs{Emitter: e})
	_, err := reg.Invoke(t.Context(), theWindow, name, args, command.Ask())
	if err != nil {
		return nil, err
	}
	got := e.Intents()
	if len(got) != 1 || got[0].GetShowView().GetName() != name {
		t.Fatalf("intents = %v, want one ShowView %s", got, name)
	}
	return got[0].GetShowView().GetParams(), nil
}

// thread.snooze with ask opens the Snooze dialog on the threads, at the time that at gives; a call
// that says something the dialog does not ask for (an event, save, unsnooze) is refused.
func TestSnoozeAsk(t *testing.T) {
	reg, _, _ := newLifecycleRegistry(t)
	params, err := shownBy(t, reg, "thread.snooze", map[string]string{"thread": "s-aaaa00000001,s-aaaa00000002", "at": "1h"})
	if err != nil {
		t.Fatal(err)
	}
	at, _ := strconv.ParseInt(params["at"], 10, 64)
	if params["thread"] != "s-aaaa00000001,s-aaaa00000002" || time.Until(time.UnixMilli(at)) < 59*time.Minute || time.Until(time.UnixMilli(at)) > time.Hour {
		t.Fatalf("params = %v, want both threads and the time in an hour", params)
	}
	params, err = shownBy(t, reg, "thread.snooze", map[string]string{"thread": "s-aaaa00000001"})
	if err != nil || params["at"] != "" {
		t.Fatalf("params = %v, %v: want no time, which the dialog picks", params, err)
	}
	for _, extra := range []map[string]string{{"save": "true"}, {"snoozed": "false"}, {"plugin": "p/s"}, {"repo": "o/r", "number": "7"}} {
		extra["thread"] = "s-aaaa00000001"
		if _, err := shownBy(t, reg, "thread.snooze", extra); !errors.Is(err, command.ErrInvalidArgs) {
			t.Errorf("%v: err = %v, want it refused", extra, err)
		}
	}
	if _, err := shownBy(t, reg, "thread.snooze", map[string]string{"thread": "s-aaaa00000001", "at": "someday"}); !errors.Is(err, command.ErrInvalidArgs) {
		t.Errorf("a time that is none: err = %v, want it refused", err)
	}
}

// thread.move with ask opens the picker for the thread, filtered on the project the call gives. A
// thread that the window shows no picker for is refused with the reason, and so is a placement that
// the picker does not ask for: neither is heard as a picker that the user closed.
func TestMoveAsk(t *testing.T) {
	reg, b, _ := newLifecycleRegistry(t)
	params, err := shownBy(t, reg, "thread.move", map[string]string{"thread": "s-aaaa00000001", "project": "web"})
	if err != nil || params["thread"] != "s-aaaa00000001" || params["project"] != "web" {
		t.Fatalf("params = %v, %v: want the thread and the project", params, err)
	}
	if _, err := reg.Invoke(t.Context(), theWindow, "thread.move", map[string]string{"thread": "s-aaaa00000001", "pick": "true"}); !errors.Is(err, command.ErrInvalidArgs) {
		t.Errorf("pick: err = %v, want it gone", err)
	}
	for _, name := range []string{"workspace", "worktree", "new-worktree", "base", "branch"} {
		args := map[string]string{"thread": "s-aaaa00000001", name: map[string]string{"worktree": "/Users/me/web", "new-worktree": "true"}[name]}
		if args[name] == "" {
			args[name] = "x"
		}
		if _, err := shownBy(t, reg, "thread.move", args); !errors.Is(err, command.ErrInvalidArgs) || !strings.Contains(err.Error(), "give it without ask") {
			t.Errorf("%s: err = %v, want it refused", name, err)
		}
	}
	running := &v1.ThreadSetup{Phase: v1.ThreadSetupPhase_THREAD_SETUP_PHASE_RUNNING}
	for _, tt := range []struct {
		thread *v1.Thread
		why    string
	}{
		{&v1.Thread{ProjectIds: []string{"web"}}, "has nowhere else to run"},
		{&v1.Thread{WorkspaceId: "w1"}, "has nowhere else to run"},
		{&v1.Thread{ArchivedAt: timestamppb.Now()}, "is archived"},
		{&v1.Thread{Kind: v1.ThreadKind_THREAD_KIND_RESIDENT}, "is a resident thread"},
		{&v1.Thread{TranscriptMissing: true}, "has lost its conversation"},
		{&v1.Thread{PendingMove: &v1.ThreadMove{}}, "is moving already"},
		{&v1.Thread{Setup: running}, "has not finished its setup"},
		{&v1.Thread{ProjectIds: []string{"web", "api"}, Setup: running}, "has not finished its setup"},
	} {
		b.Current = tt.thread
		_, err := shownBy(t, reg, "thread.move", map[string]string{"thread": "s-aaaa00000001"})
		if connect.CodeOf(err) != connect.CodeFailedPrecondition || !strings.Contains(err.Error(), tt.why) {
			t.Errorf("%v: err = %v, want it refused: %s", tt.thread, err, tt.why)
		}
	}
	b.Current = &v1.Thread{ProjectIds: []string{"web"}, WorkspaceId: "w1"}
	if _, err := shownBy(t, reg, "thread.move", map[string]string{"thread": "s-aaaa00000001"}); err != nil {
		t.Errorf("a project and a workspace's folder: err = %v, want Run In", err)
	}
}

// space.remove with ask opens the Remove Space dialog on the space and what the call says of its
// threads, and asks nothing before: the dialog is the question.
func TestSpaceRemoveAsk(t *testing.T) {
	f := newLayoutFixture(t)
	params, err := shownBy(t, f.reg, "space.remove", map[string]string{"space": "Two", "to": "Main"})
	if err != nil || params["space"] != "sp-two" || params["to"] != "sp-main" || params["archive"] != "" {
		t.Fatalf("params = %v, %v: want the space and where its threads go", params, err)
	}
	params, err = shownBy(t, f.reg, "space.remove", map[string]string{"space": "sp-two", "archive": "true"})
	if err != nil || params["archive"] != "true" || params["to"] != "" {
		t.Fatalf("params = %v, %v: want archive", params, err)
	}
	if len(f.state().Spaces) != 2 {
		t.Fatal("ask removed the space")
	}
}

// action.edit with ask opens the editor, which has no field for the action's place in the list.
func TestActionEditAskRefusesPosition(t *testing.T) {
	reg := actionRegistry(t, &commandtest.Action{}, nil)
	_, err := shownBy(t, reg, "action.edit", map[string]string{"action": "test", "project": "r1", "position": "0"})
	if !errors.Is(err, command.ErrInvalidArgs) || !strings.Contains(err.Error(), "give it without ask") {
		t.Fatalf("err = %v, want position refused", err)
	}
}
