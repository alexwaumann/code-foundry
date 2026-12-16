package api

import (
	"context"
	"errors"
	"fmt"
	"maps"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"
	"time"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1/codefoundryv1connect"
	"github.com/alexwaumann/code-foundry/internal/bus"
	"github.com/alexwaumann/code-foundry/internal/store/project"
	"github.com/alexwaumann/code-foundry/internal/store/project/projecttest"
)

func newProjectServer(t *testing.T) (*projecttest.Fake, codefoundryv1connect.ProjectServiceClient) {
	t.Helper()
	b := bus.New()
	fake := projecttest.New(b)
	return fake, serveProjects(t, fake, b)
}

// serveProjects serves a ProjectService over store and b, and returns a client of it.
func serveProjects(t *testing.T, store ProjectStore, b *bus.Bus) codefoundryv1connect.ProjectServiceClient {
	t.Helper()
	route := NewProject(store, b).Route()
	mux := http.NewServeMux()
	mux.Handle(route.Path, route.Handler)
	srv := httptest.NewUnstartedServer(mux)
	srv.EnableHTTP2 = true
	srv.StartTLS()
	t.Cleanup(srv.Close)
	return codefoundryv1connect.NewProjectServiceClient(srv.Client(), srv.URL)
}

func TestProjectUnaryAndErrorCodes(t *testing.T) {
	fake, c := newProjectServer(t)
	ctx := context.Background()

	reg, err := c.Register(ctx, connect.NewRequest(&v1.RegisterProjectRequest{Path: "/code/proj"}))
	if err != nil {
		t.Fatal(err)
	}
	r := reg.Msg.GetProject()
	if r.GetId() != projecttest.ID("/code/proj") || r.GetName() != "proj" || r.GetRegisteredAt() == nil ||
		len(r.GetWorktrees()) != 1 || !r.GetWorktrees()[0].GetIsMain() {
		t.Fatalf("Register = %v", r)
	}

	wt, err := c.CreateWorktree(ctx, connect.NewRequest(&v1.CreateWorktreeRequest{ProjectId: r.GetId(), Branch: "a/b"}))
	if err != nil || wt.Msg.GetWorktree().GetPath() != "/worktrees/_local/proj/a-b" {
		t.Fatalf("CreateWorktree = %v, %v", wt, err)
	}
	fake.UpdateWorktree(project.Worktree{
		ProjectID: r.GetId(), Path: "/worktrees/_local/proj/a-b", Branch: "a/b",
		Status: project.Status{Ahead: 2, Untracked: 3, Dirty: true, BaseRef: "origin/main", BaseBehind: 4, RefreshedAt: time.Unix(5, 0)},
	})

	list, err := c.List(ctx, connect.NewRequest(&v1.ListProjectsRequest{}))
	if err != nil || len(list.Msg.GetProjects()) != 1 {
		t.Fatalf("List = %v, %v", list, err)
	}
	st := list.Msg.GetProjects()[0].GetWorktrees()[1].GetStatus()
	if st.GetAhead() != 2 || st.GetUntracked() != 3 || !st.GetDirty() || st.GetBaseRef() != "origin/main" ||
		st.GetBaseBehind() != 4 || st.GetRefreshedAt().AsTime().Unix() != 5 {
		t.Fatalf("status = %v", st)
	}

	if _, err := c.Refresh(ctx, connect.NewRequest(&v1.RefreshProjectRequest{})); err != nil {
		t.Fatal(err)
	}
	// Dirty: refused with the worktree and its counts in an UncommittedWork detail.
	_, err = c.RemoveWorktree(ctx, connect.NewRequest(&v1.RemoveWorktreeRequest{ProjectId: r.GetId(), Path: "/worktrees/_local/proj/a-b"}))
	var ce *connect.Error
	var uw *v1.UncommittedWork
	if errors.As(err, &ce) {
		for _, d := range ce.Details() {
			if m, derr := d.Value(); derr == nil {
				if u, ok := m.(*v1.UncommittedWork); ok {
					uw = u
				}
			}
		}
	}
	if ce == nil || ce.Code() != connect.CodeFailedPrecondition || len(uw.GetWorktrees()) != 1 || uw.GetWorktrees()[0].GetStatus().GetUntracked() != 3 {
		t.Fatalf("RemoveWorktree of a dirty worktree = %v (detail %v)", err, uw)
	}
	if _, err := c.RemoveWorktree(ctx, connect.NewRequest(&v1.RemoveWorktreeRequest{ProjectId: r.GetId(), Path: "/worktrees/_local/proj/a-b", Force: true})); err != nil {
		t.Fatal(err)
	}
	if _, err := c.Unregister(ctx, connect.NewRequest(&v1.UnregisterProjectRequest{Id: r.GetId()})); err != nil {
		t.Fatal(err)
	}

	tests := []struct {
		name string
		call func() error
		want connect.Code
	}{
		{"get missing", func() error {
			_, err := c.Get(ctx, connect.NewRequest(&v1.GetProjectRequest{Id: "x"}))
			return err
		}, connect.CodeNotFound},
		{"unregister missing", func() error {
			_, err := c.Unregister(ctx, connect.NewRequest(&v1.UnregisterProjectRequest{Id: "x"}))
			return err
		}, connect.CodeNotFound},
		{"register relative", func() error {
			_, err := c.Register(ctx, connect.NewRequest(&v1.RegisterProjectRequest{Path: "rel"}))
			return err
		}, connect.CodeInvalidArgument},
		{"store precondition", func() error {
			fake.Err = fmt.Errorf("%w: dirty", project.ErrFailedPrecondition)
			defer func() { fake.Err = nil }()
			_, err := c.RemoveWorktree(ctx, connect.NewRequest(&v1.RemoveWorktreeRequest{ProjectId: "x"}))
			return err
		}, connect.CodeFailedPrecondition},
		{"store internal", func() error {
			fake.Err = errors.New("boom")
			defer func() { fake.Err = nil }()
			_, err := c.Refresh(ctx, connect.NewRequest(&v1.RefreshProjectRequest{}))
			return err
		}, connect.CodeInternal},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			if got := connect.CodeOf(tt.call()); got != tt.want {
				t.Fatalf("code = %v, want %v", got, tt.want)
			}
		})
	}
}

func TestProjectRegisterExpandsHome(t *testing.T) {
	t.Setenv("HOME", "/Users/me")
	tests := []struct {
		name, path, wantCall string
		want                 connect.Code
	}{
		{"tilde", "~/code/proj/", "Register /Users/me/code/proj", 0},
		{"absolute is cleaned", "/code/a/../b", "Register /code/b", 0},
		{"tilde user", "~bob/x", "", connect.CodeInvalidArgument},
		{"relative", "rel", "", connect.CodeInvalidArgument},
		{"empty goes to the store", "", "Register ", connect.CodeInvalidArgument},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			fake, c := newProjectServer(t)
			_, err := c.Register(context.Background(), connect.NewRequest(&v1.RegisterProjectRequest{Path: tt.path}))
			if got := connect.CodeOf(err); err != nil && got != tt.want || err == nil && tt.want != 0 {
				t.Fatalf("err = %v, want code %v", err, tt.want)
			}
			if got := strings.Join(fake.Calls, ","); got != tt.wantCall {
				t.Errorf("store calls = %q, want %q", got, tt.wantCall)
			}
		})
	}
}

func TestProjectRemotes(t *testing.T) {
	fake, c := newProjectServer(t)
	ctx := context.Background()
	fake.Put(project.Project{ID: "gh", Name: "gh", Remotes: []string{"fork", "origin"}, GitHubSlug: "o/gh"})
	fake.Put(project.Project{ID: "local", Name: "local"})
	fake.Remotes = []string{"origin"}
	reg, err := c.Register(ctx, connect.NewRequest(&v1.RegisterProjectRequest{Path: "/code/one"}))
	if err != nil {
		t.Fatal(err)
	}
	if got := reg.Msg.GetProject().GetRemotes(); !slices.Equal(got, []string{"origin"}) {
		t.Errorf("Register remotes = %q", got)
	}
	list, err := c.List(ctx, connect.NewRequest(&v1.ListProjectsRequest{}))
	if err != nil {
		t.Fatal(err)
	}
	want := map[string][]string{"gh": {"fork", "origin"}, "local": nil, projecttest.ID("/code/one"): {"origin"}}
	for _, r := range list.Msg.GetProjects() {
		if w, ok := want[r.GetId()]; !ok || !slices.Equal(r.GetRemotes(), w) {
			t.Errorf("project %s remotes = %q, want %q", r.GetId(), r.GetRemotes(), w)
		}
	}
	if n := len(list.Msg.GetProjects()); n != len(want) {
		t.Errorf("listed %d projects, want %d", n, len(want))
	}
}

func TestProjectWithoutGitAndInitGit(t *testing.T) {
	fake, c := newProjectServer(t)
	ctx := context.Background()
	fake.NotGit = true
	reg, err := c.Register(ctx, connect.NewRequest(&v1.RegisterProjectRequest{Path: "/code/notes"}))
	if err != nil {
		t.Fatal(err)
	}
	r := reg.Msg.GetProject()
	if r.GetGit() || len(r.GetWorktrees()) != 1 || r.GetWorktrees()[0].GetBranch() != "" || !r.GetWorktrees()[0].GetIsMain() {
		t.Fatalf("Register = %v", r)
	}
	_, err = c.CreateWorktree(ctx, connect.NewRequest(&v1.CreateWorktreeRequest{ProjectId: r.GetId(), Branch: "x"}))
	if connect.CodeOf(err) != connect.CodeFailedPrecondition || !strings.Contains(err.Error(), "not a git repository") {
		t.Fatalf("CreateWorktree err = %v", err)
	}
	init, err := c.InitGit(ctx, connect.NewRequest(&v1.InitGitRequest{Id: r.GetId()}))
	if err != nil {
		t.Fatal(err)
	}
	if g := init.Msg.GetProject(); !g.GetGit() || g.GetDefaultBranch() != "main" || g.GetWorktrees()[0].GetBranch() != "main" {
		t.Fatalf("InitGit = %v", g)
	}
	for _, tt := range []struct {
		id   string
		code connect.Code
	}{{r.GetId(), connect.CodeFailedPrecondition}, {"nope", connect.CodeNotFound}} {
		if _, err := c.InitGit(ctx, connect.NewRequest(&v1.InitGitRequest{Id: tt.id})); connect.CodeOf(err) != tt.code {
			t.Errorf("InitGit(%s) code = %v, want %v", tt.id, connect.CodeOf(err), tt.code)
		}
	}
}

func TestProjectWatch(t *testing.T) {
	fake, c := newProjectServer(t)
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	existing, _ := fake.Register(ctx, "/code/existing")

	stream, err := c.Watch(ctx, connect.NewRequest(&v1.WatchProjectsRequest{}))
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = stream.Close() }()
	next := func() *v1.ProjectEvent {
		t.Helper()
		if !stream.Receive() {
			t.Fatalf("stream ended: %v", stream.Err())
		}
		return stream.Msg()
	}

	snap := next().GetSnapshot()
	if len(snap.GetProjects()) != 1 || snap.GetProjects()[0].GetId() != existing.ID {
		t.Fatalf("first event = %v, want snapshot with the existing project", snap)
	}

	r, _ := fake.Register(ctx, "/code/new")
	if got := next().GetProjectUpdated(); got.GetId() != r.ID {
		t.Fatalf("want project_updated %s, got %v", r.ID, got)
	}
	w, _ := fake.CreateWorktree(ctx, project.CreateWorktreeOptions{ProjectID: r.ID, Branch: "x"})
	if got := next().GetProjectUpdated(); len(got.GetWorktrees()) != 2 {
		t.Fatalf("want project_updated with 2 worktrees, got %v", got)
	}
	w.Status.Modified = 1
	fake.UpdateWorktree(w)
	if got := next().GetWorktreeUpdated(); got.GetPath() != w.Path || got.GetStatus().GetModified() != 1 {
		t.Fatalf("want worktree_updated, got %v", got)
	}
	_ = fake.RemoveWorktree(ctx, project.RemoveWorktreeOptions{ProjectID: r.ID, Path: w.Path, Force: true})
	if got := next().GetWorktreeRemoved(); got.GetPath() != w.Path || got.GetProjectId() != r.ID {
		t.Fatalf("want worktree_removed, got %v", got)
	}
	next() // project_updated after removal
	_ = fake.Unregister(ctx, r.ID)
	if got := next().GetProjectRemovedId(); got != r.ID {
		t.Fatalf("want project_removed_id, got %v", got)
	}
}

func TestProjectWatchResyncsAfterDrops(t *testing.T) {
	fake, c := newProjectServer(t)
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	stream, err := c.Watch(ctx, connect.NewRequest(&v1.WatchProjectsRequest{}))
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = stream.Close() }()
	if !stream.Receive() || stream.Msg().GetSnapshot() == nil {
		t.Fatal("no initial snapshot")
	}
	// Overflow the subscriber buffer while the client is not reading. The handler
	// drains events into HTTP/2 flow-control windows (4 MiB per stream for Go's
	// client) before it blocks, so publish more than that.
	big := strings.Repeat("x", 4096)
	for i := range 2000 {
		fake.Put(project.Project{ID: fmt.Sprint(i % 3), Name: fmt.Sprint(i), Path: big})
	}
	for {
		if !stream.Receive() {
			t.Fatalf("no resync snapshot after drops; stream ended: %v", stream.Err())
		}
		if s := stream.Msg().GetSnapshot(); s != nil && len(s.GetProjects()) == 3 {
			return
		}
	}
}

// snapshotHook runs before and after around each read of the snapshot, so a test can
// publish at a known point of a Watch. call counts the reads from 1.
type snapshotHook struct {
	*projecttest.Fake
	before, after func(call int)
	calls         int // the Watch handler's goroutine only
}

func (s *snapshotHook) Snapshot() *project.Snapshot {
	s.calls++
	s.before(s.calls)
	snap := s.Fake.Snapshot()
	s.after(s.calls)
	return snap
}

// A resync snapshot is newer than the events still queued when one was dropped. Sent after
// it, they would leave the client on the state before the dropped event.
func TestProjectWatchResyncDiscardsQueuedEvents(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	b := bus.New()
	fake := projecttest.New(b)
	const last = watchBuffer + 1 // one more than the queue holds: the newest is dropped
	store := &snapshotHook{
		Fake: fake,
		before: func(call int) {
			if call == 1 {
				for i := 1; i <= last; i++ {
					fake.Put(project.Project{ID: "a", Name: fmt.Sprint(i)})
				}
			}
		},
		// Published once the resync snapshot is read, so only an event can bring it: what
		// is queued after the discard must still arrive.
		after: func(call int) {
			if call == 2 {
				fake.Put(project.Project{ID: "b", Name: "marker"})
			}
		},
	}
	stream, err := serveProjects(t, store, b).Watch(ctx, connect.NewRequest(&v1.WatchProjectsRequest{}))
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = stream.Close() }()

	// The client's state, by applying what it receives in order, up to the marker.
	names, snapshots := map[string]string{}, 0
	for names["b"] == "" {
		if !stream.Receive() {
			t.Fatalf("stream ended before the marker: %v", stream.Err())
		}
		switch ev := stream.Msg(); {
		case ev.GetSnapshot() != nil:
			snapshots++
			clear(names)
			for _, p := range ev.GetSnapshot().GetProjects() {
				names[p.GetId()] = p.GetName()
			}
		case ev.GetProjectUpdated() != nil:
			names[ev.GetProjectUpdated().GetId()] = ev.GetProjectUpdated().GetName()
		default:
			t.Fatalf("unexpected event %v", ev)
		}
	}
	if snapshots != 2 {
		t.Errorf("%d snapshots, want the initial one and one resync", snapshots)
	}
	want := map[string]string{}
	for _, p := range fake.Snapshot().Projects {
		want[p.ID] = p.Name
	}
	if want["a"] != fmt.Sprint(last) || !maps.Equal(names, want) {
		t.Errorf("client ended on %v, the store has %v", names, want)
	}
}

func TestProjectListRefsAndCreateFetch(t *testing.T) {
	fake, c := newProjectServer(t)
	ctx := context.Background()
	r, _ := fake.Register(ctx, "/code/proj")
	fake.SetRefs(r.ID, project.Refs{
		Local: []string{"cf/x", "main"}, Remote: []string{"origin/main", "upstream/dev"}, DefaultRef: "origin/main",
		Branches: []string{"cf/x", "main"}, DefaultBranch: "main",
	})

	tests := []struct {
		name        string
		projectID   string
		wantRefs    []string
		wantDefault string
		wantCode    connect.Code
	}{
		{"locals then remotes", r.ID, []string{"cf/x", "main", "origin/main", "upstream/dev"}, "origin/main", 0},
		{"unknown project", "nope", nil, "", connect.CodeNotFound},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			res, err := c.ListRefs(ctx, connect.NewRequest(&v1.ListRefsRequest{ProjectId: tt.projectID}))
			if tt.wantCode != 0 {
				if got := connect.CodeOf(err); got != tt.wantCode {
					t.Fatalf("code = %v, want %v", got, tt.wantCode)
				}
				return
			}
			if err != nil {
				t.Fatal(err)
			}
			// The handler maps the store's fields as they are.
			if !slices.Equal(res.Msg.GetRefs(), tt.wantRefs) || res.Msg.GetDefaultRef() != tt.wantDefault ||
				!slices.Equal(res.Msg.GetBranches(), []string{"cf/x", "main"}) || res.Msg.GetDefaultBranch() != "main" {
				t.Fatalf("ListRefs = %v", res.Msg)
			}
		})
	}

	for _, fetch := range []bool{true, false} {
		if _, err := c.CreateWorktree(ctx, connect.NewRequest(&v1.CreateWorktreeRequest{
			ProjectId: r.ID, Branch: fmt.Sprint("b-", fetch), BaseRef: "origin/main", Fetch: fetch,
		})); err != nil {
			t.Fatal(err)
		}
		got := fake.Creates[len(fake.Creates)-1]
		if got.Fetch != fetch || got.BaseRef != "origin/main" {
			t.Fatalf("store got %+v, want Fetch=%v", got, fetch)
		}
	}
}
