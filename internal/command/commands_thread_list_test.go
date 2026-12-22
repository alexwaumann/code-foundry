package command_test

import (
	"context"
	"errors"
	"strings"
	"testing"
	"time"

	"connectrpc.com/connect"
	"google.golang.org/protobuf/proto"
	"google.golang.org/protobuf/types/known/timestamppb"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1/codefoundryv1connect"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/command/commandtest"
	"github.com/alexwaumann/code-foundry/internal/publicrecord"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

func TestThreadList(t *testing.T) {
	ago := func(d time.Duration) *timestamppb.Timestamp { return timestamppb.New(time.Now().Add(-d)) }
	projects := []*v1.Project{{Id: "r1", Name: "app", Worktrees: []*v1.Worktree{
		{ProjectId: "r1", Path: "/src/app", Branch: "main"}, {ProjectId: "r1", Path: "/wt/fix", Branch: "cf/fix"}}}}
	busy := &v1.Thread{Id: "s-7754a478e649", Name: "Fix the login", ProjectId: "r1", WorktreePath: "/wt/fix",
		Status: v1.ThreadStatus_THREAD_STATUS_BUSY, StatusReason: "working", LastActivityAt: ago(5 * time.Minute)}
	child := &v1.Thread{Id: "s-867564981c98", ProjectId: "r1", WorktreePath: "/src/app",
		Status: v1.ThreadStatus_THREAD_STATUS_NEEDS_ATTENTION, StatusReason: "finished", LastActivityAt: ago(3 * time.Hour),
		CreatedBy: "s-7754a478e649", CreatedByName: "Fix the login"}
	renamed := proto.CloneOf(busy)
	renamed.Name = "Fix the login, again"
	home := &v1.Thread{Id: "s-000000000001", Name: "notes", Status: v1.ThreadStatus_THREAD_STATUS_ERROR, StatusReason: "interrupted",
		WorktreePath: "/Users/me", CreatedAt: ago(72 * time.Hour), ArchivedAt: ago(time.Hour)}
	inWorkspace := &v1.Thread{Id: "s-00000000000b", ProjectIds: []string{"r1"}, WorkspaceId: "w-000000000001", WorktreePath: "/cf/workspaces/w-000000000001"}
	inGoneWorkspace := &v1.Thread{Id: "s-00000000000c", WorkspaceId: "w-0000000000ff", WorktreePath: "/cf/workspaces/w-0000000000ff"}
	tests := []struct {
		name        string
		args        map[string]string
		caller      string // the context thread
		threads     []*v1.Thread
		removed     []*v1.RemovedThread
		wantArgs    string   // the read's arguments
		wantRemoved bool     // the removed threads are asked for
		wantLines   []string // substrings, one per output line
		wantLookup  bool     // every thread is listed: a created-by suffix or a creator is looked up
		wantCode    connect.Code
	}{
		{name: "defaults", threads: []*v1.Thread{busy, child, home},
			wantArgs: `{"limit":50}`,
			wantLines: []string{
				"s-7754a478e649  busy                  Fix the login  app@cf/fix  5m",
				"s-867564981c98  attention (finished)  (unnamed)      app@main    3h  ↳ Fix the login",
				"s-000000000001  error (interrupted)   notes          no project  3d  [archived]",
			}},
		// The caller's own row says so (W3: an orchestrator took itself for another).
		{name: "the caller's row", caller: "s-7754a478e649", threads: []*v1.Thread{busy, child},
			wantArgs: `{"limit":50}`,
			wantLines: []string{
				"s-7754a478e649  busy                  Fix the login (you)  app@cf/fix  5m",
				"s-867564981c98  attention (finished)  (unnamed)            app@main    3h  ↳ Fix the login",
			}},
		// Residents are asked for with --resident, and marked.
		{name: "residents", args: map[string]string{"resident": "include"}, threads: []*v1.Thread{
			{Id: "s-0000000000e1", Name: "Ember", Kind: v1.ThreadKind_THREAD_KIND_RESIDENT, ResidentName: "ember", WorktreePath: "/home/residents/ember",
				Status: v1.ThreadStatus_THREAD_STATUS_IDLE, StatusReason: "at prompt", LastActivityAt: ago(time.Minute)}},
			wantArgs:  `{"limit":50,"resident":"include"}`,
			wantLines: []string{"s-0000000000e1  idle  Ember  no project  1m  [resident ember]"}},
		// A thread whose transcript Claude Code deleted cannot continue: marked first.
		{name: "transcript deleted", threads: []*v1.Thread{{Id: "s-0000000000d1", Name: "old work", WorktreePath: "/Users/me",
			Status: v1.ThreadStatus_THREAD_STATUS_IDLE, StatusReason: "at prompt", LastActivityAt: ago(40 * 24 * time.Hour),
			TranscriptMissing: true, ArchivedAt: ago(time.Hour)}},
			wantArgs:  `{"limit":50}`,
			wantLines: []string{"s-0000000000d1  idle  old work  no project  40d  [transcript deleted, archived]"}},
		{name: "a caller not in the list", caller: "s-999999999999", threads: []*v1.Thread{busy},
			wantArgs: `{"limit":50}`, wantLines: []string{"s-7754a478e649  busy  Fix the login  app@cf/fix  5m"}},
		// The creator is resolved by its id: its current name, not the recorded one.
		{name: "a renamed creator shows its current name", threads: []*v1.Thread{renamed, child},
			wantArgs: `{"limit":50}`,
			wantLines: []string{
				"s-7754a478e649  busy                  Fix the login, again",
				"s-867564981c98  attention (finished)  (unnamed)             app@main    3h  ↳ Fix the login, again",
			}},
		// A creator not in the list (left out by the filter, or removed) is looked up in
		// one unfiltered list; a removed one keeps its recorded name.
		{name: "a creator not in the list", args: map[string]string{"status": "attention"}, threads: []*v1.Thread{child},
			wantArgs: `{"limit":50,"status":"attention"}`, wantLookup: true,
			wantLines: []string{"s-867564981c98  attention (finished)  (unnamed)  app@main  3h  ↳ Fix the login"}},
		{name: "every filter", args: map[string]string{"archived": "include", "status": "attention", "state": "disconnected", "project": "app",
			"workspace": "w", "created-by": "user", "labels": "a, b", "limit": "500"},
			wantArgs:  `{"archived":"include","createdBy":"user","labels":["a","b"],"limit":500,"project":"app","state":"disconnected","status":"attention","workspace":"w"}`,
			wantLines: []string{"no threads"}},
		{name: "all", args: map[string]string{"all": "true"}, wantArgs: `{"all":true,"limit":50}`, wantRemoved: true, wantLines: []string{"no threads"}},
		// --all composes: the other filters go to the daemon with it.
		{name: "all with filters", args: map[string]string{"all": "true", "labels": "x", "status": "error"}, threads: []*v1.Thread{home},
			wantArgs: `{"all":true,"labels":["x"],"limit":50,"status":"error"}`, wantRemoved: true,
			wantLines: []string{"s-000000000001  error (interrupted)  notes  no project  3d  [archived]"}},
		// Removed threads follow, aligned with the others; their creator by current name.
		{name: "all lists removed threads", args: map[string]string{"all": "true"}, threads: []*v1.Thread{busy},
			removed:  []*v1.RemovedThread{{Id: "s-00000000000a", Name: "Slow child", CreatedBy: "s-7754a478e649", RemovedAt: ago(2 * time.Minute)}},
			wantArgs: `{"all":true,"limit":50}`, wantRemoved: true,
			wantLines: []string{
				"s-7754a478e649  busy  Fix the login  app@cf/fix  5m",
				"s-00000000000a  -     Slow child     -           2m  [removed]  ↳ Fix the login",
			}},
		{name: "only removed threads", args: map[string]string{"all": "true"},
			removed:  []*v1.RemovedThread{{Id: "s-00000000000a", RemovedAt: ago(time.Minute)}},
			wantArgs: `{"all":true,"limit":50}`, wantRemoved: true,
			wantLines: []string{"s-00000000000a  -  (unnamed)  -  1m  [removed]"}},
		{name: "empty says archived threads are left out", wantArgs: `{"limit":50}`,
			wantLines: []string{"no threads (archived threads are left out; --archived include adds them)"}},
		{name: "the limit is said when reached", args: map[string]string{"limit": "1"}, threads: []*v1.Thread{busy},
			wantArgs:  `{"limit":1}`,
			wantLines: []string{"s-7754a478e649", "(the 1 most recently active; a larger --limit lists more)"}},
		{name: "created-by takes a suffix", args: map[string]string{"created-by": "a478e649"}, threads: []*v1.Thread{busy},
			wantArgs: `{"createdBy":"s-7754a478e649","limit":50}`, wantLookup: true, wantLines: []string{"s-7754a478e649"}},
		{name: "created-by an unknown suffix", args: map[string]string{"created-by": "ffff"}, wantCode: connect.CodeNotFound},
		{name: "a negative limit", args: map[string]string{"limit": "-1"}, wantCode: connect.CodeInvalidArgument},
		// A thread in its workspace's folder shows the workspace's name, not the folder's (fuzz finding A9).
		{name: "a thread in its workspace folder", threads: []*v1.Thread{inWorkspace, inGoneWorkspace}, wantArgs: `{"limit":50}`,
			wantLines: []string{"s-00000000000b  starting  (unnamed)  shop            -", "s-00000000000c  starting  (unnamed)  w-0000000000ff  -"}},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			reg := command.NewRegistry()
			b := &commandtest.Thread{Removed: tt.removed}
			// The read gives the threads: those of the list the daemon would select.
			rows := make([]pageapi.ThreadSummary, len(tt.threads))
			for i, th := range tt.threads {
				rows[i] = publicrecord.Thread(th)
			}
			read := pageapi.ThreadListResult{Items: rows, Total: int32(len(rows)), Depths: []int32{}}
			data := commandtest.WithData(reg).Answer("thread.list", read)
			if len(tt.threads) > 0 {
				b.Current, b.Others = tt.threads[0], tt.threads[1:]
			}
			if err := command.RegisterThreadList(reg, command.ThreadListDeps{Thread: b, Project: &commandtest.Project{Projects: projects},
				Workspace: listWorkspaces{ws: []*v1.Workspace{{Id: "w-000000000001", Name: "shop"}}}}); err != nil {
				t.Fatal(err)
			}
			res, err := reg.Invoke(context.Background(), command.Context{ActiveThreadID: tt.caller, CallerThreadID: tt.caller}, "thread.list", tt.args)
			if tt.wantCode == connect.CodeInvalidArgument {
				if !errors.Is(err, command.ErrInvalidArgs) {
					t.Fatalf("err = %v, want an argument error", err)
				}
				return
			}
			if tt.wantCode != 0 {
				if connect.CodeOf(err) != tt.wantCode {
					t.Fatalf("err = %v, want %v", err, tt.wantCode)
				}
				return
			}
			if err != nil {
				t.Fatal(err)
			}
			if asked := data.Asked(); len(asked) != 1 || asked[0].ArgsJSON != tt.wantArgs {
				t.Errorf("read %v, want one with %s", asked, tt.wantArgs)
			}
			// The --json is the read's answer, the one the text was built from.
			if got, want := mustJSON(t, res.JSON), mustJSON(t, read); got != want {
				t.Errorf("--json %s, the read gave %s", got, want)
			}
			// Asked of the daemon besides: the removed threads (filter all and include_removed),
			// and every thread (filter all) for created-by's suffix or a creator left out of the list.
			removed, lookedUp := false, false
			for _, r := range b.Requests() {
				if l, ok := r.(*v1.ListThreadsRequest); ok {
					switch {
					case proto.Equal(l.GetFilter(), &v1.ThreadFilter{All: true, IncludeRemoved: true}):
						removed = true
					case proto.Equal(l.GetFilter(), &v1.ThreadFilter{All: true}):
						lookedUp = true
					default:
						t.Errorf("listed with %v", l.GetFilter())
					}
				}
			}
			if lookedUp != tt.wantLookup || removed != tt.wantRemoved {
				t.Errorf("looked up creators = %v, asked for the removed = %v; want %v, %v", lookedUp, removed, tt.wantLookup, tt.wantRemoved)
			}
			lines := strings.Split(res.Message, "\n")
			if len(lines) != len(tt.wantLines) {
				t.Fatalf("output =\n%s\nwant %d lines", res.Message, len(tt.wantLines))
			}
			for i, want := range tt.wantLines {
				if !strings.Contains(lines[i], want) {
					t.Errorf("line %d = %q, want %q in it", i, lines[i], want)
				}
			}
		})
	}
}

// listWorkspaces is a WorkspaceBackend whose List answers ws.
type listWorkspaces struct {
	codefoundryv1connect.UnimplementedWorkspaceServiceHandler
	ws []*v1.Workspace
}

func (l listWorkspaces) List(context.Context, *connect.Request[v1.ListWorkspacesRequest]) (*connect.Response[v1.ListWorkspacesResponse], error) {
	return connect.NewResponse(&v1.ListWorkspacesResponse{Workspaces: l.ws}), nil
}
