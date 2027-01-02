package command_test

import (
	"context"
	"errors"
	"slices"
	"testing"

	"google.golang.org/protobuf/proto"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/command/commandtest"
)

// thread.project.add and thread.project.remove: the request, the message (the
// workspace left, a live Claude's restart), and the removal's confirmation when the
// member's checkout has uncommitted work.
func TestThreadProjectSet(t *testing.T) {
	dirty := &command.ThreadCheckoutsResult{Checkouts: []*v1.ThreadCheckout{
		{ProjectId: "r-web", ProjectName: "web", Path: "/w/web", Primary: true, Status: &v1.GitStatus{Dirty: true, Modified: 1}},
		{ProjectId: "r-api", ProjectName: "api", Path: "/w/api", Status: &v1.GitStatus{Dirty: true, Modified: 2, Untracked: 1}},
		{ProjectId: "r-lib", ProjectName: "lib", Path: "/w/lib", Status: &v1.GitStatus{}},
	}}
	inPlatform := &command.ThreadCheckoutsResult{WorkspaceID: "w-plat", WorkspaceName: "platform", Checkouts: dirty.Checkouts}
	stopped := &v1.Thread{Name: "fix", State: v1.ThreadState_THREAD_STATE_DISCONNECTED, ProjectIds: []string{"r-web"}}
	inWS := &v1.Thread{Name: "fix", State: v1.ThreadState_THREAD_STATE_CONNECTED, ProjectIds: []string{"r-web", "r-api"}, WorkspaceId: "w-plat"}
	tests := []struct {
		name      string
		cmd       string
		ctx       command.Context
		args      map[string]string
		current   *v1.Thread
		checkouts *command.ThreadCheckoutsResult
		wantMsg   string
		wantReq   any
		wantErr   error
		yes       bool
	}{
		{name: "add to a stopped thread", cmd: "thread.project.add", ctx: command.Context{ActiveThreadID: "s-c"}, args: map[string]string{"project": "api"},
			current: stopped, wantMsg: "added api to thread fix (s-c) (2 projects)",
			wantReq: commandtest.AddThreadProject{ID: "s-c", Project: "api"}},
		{name: "add to a live thread in a workspace", cmd: "thread.project.add", args: map[string]string{"thread": "s-c", "project": "lib"}, current: inWS, checkouts: inPlatform,
			wantMsg: "added lib to thread fix (s-c) (3 projects); it no longer follows workspace platform (w-plat) (thread edit --workspace has it follow one again); " +
				"Claude restarts for it once idle, resuming the conversation",
			wantReq: commandtest.AddThreadProject{ID: "s-c", Project: "lib"}},
		{name: "remove a clean member", cmd: "thread.project.remove", args: map[string]string{"thread": "s-c", "project": "lib"},
			current: stopped, checkouts: dirty, wantMsg: "removed lib from thread fix (s-c) (1 project); its checkout stays on disk",
			wantReq: commandtest.RemoveThreadProject{ID: "s-c", Project: "lib"}},
		// Its work stays on disk, and adding the project back finds the same checkout: nothing to ask.
		{name: "add by id", cmd: "thread.project.add", args: map[string]string{"thread": "s-c", "project": "r-lib"},
			current: stopped, wantMsg: "added lib to thread fix (s-c) (2 projects)",
			wantReq: commandtest.AddThreadProject{ID: "s-c", Project: "r-lib"}},
		{name: "remove a dirty member asks nothing", cmd: "thread.project.remove", args: map[string]string{"thread": "s-c", "project": "api"},
			current: stopped, checkouts: dirty, wantMsg: "removed api from thread fix (s-c) (1 project); its checkout stays on disk",
			wantReq: commandtest.RemoveThreadProject{ID: "s-c", Project: "api"}},
		{name: "remove a member of a workspace", cmd: "thread.project.remove", args: map[string]string{"thread": "s-c", "project": "r-api"},
			current: inWS, checkouts: inPlatform,
			wantMsg: "removed api from thread fix (s-c) (1 project); its checkout stays on disk; it no longer follows workspace platform (w-plat) " +
				"(thread edit --workspace has it follow one again); Claude restarts for it once idle, resuming the conversation",
			wantReq: commandtest.RemoveThreadProject{ID: "s-c", Project: "r-api"}},
		{name: "no thread in the GUI", cmd: "thread.project.add", ctx: command.Context{Window: true, ActiveView: "pullrequests"}, args: map[string]string{"project": "api"}, wantErr: command.ErrNotApplicable},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			reg, b, _ := newLifecycleRegistry(t)
			// A call may name the project by its id: the message says its name.
			reg.SetProjectNames(func(context.Context) (map[string]string, error) {
				return map[string]string{"r-web": "web", "r-api": "api", "r-lib": "lib"}, nil
			})
			if tt.current != nil {
				b.Current = proto.CloneOf(tt.current)
			}
			b.CheckoutsResp = tt.checkouts
			res, err := reg.Invoke(context.Background(), tt.ctx, tt.cmd, tt.args, command.Confirmed(tt.yes))
			if tt.wantErr != nil {
				if !errors.Is(err, tt.wantErr) {
					t.Fatalf("err = %v, want %v", err, tt.wantErr)
				}
				return
			}
			if err != nil {
				t.Fatal(err)
			}
			if res.Message != tt.wantMsg {
				t.Errorf("message = %q, want %q", res.Message, tt.wantMsg)
			}
			if i := slices.IndexFunc(b.Requests(), func(m any) bool { return commandtest.Equal(m, tt.wantReq) }); i < 0 {
				t.Errorf("requests = %v, want %v among them", b.Requests(), tt.wantReq)
			}
		})
	}
}
