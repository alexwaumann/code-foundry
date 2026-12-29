package api

import (
	"context"
	"errors"
	"fmt"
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
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/store/project"
	"github.com/alexwaumann/code-foundry/internal/store/project/projecttest"
)

// projectCalls is a ProjectService client with the project's reads that are names alone, which
// no RPC serves: those it calls on the handler, as the commands do.
type projectCalls struct {
	codefoundryv1connect.ProjectServiceClient
	h *Project
}

func (c projectCalls) Register(ctx context.Context, req *connect.Request[v1.RegisterProjectRequest]) (*connect.Response[v1.RegisterProjectResponse], error) {
	return c.h.Register(ctx, req)
}

func (c projectCalls) InspectFolder(ctx context.Context, req *connect.Request[v1.InspectFolderRequest]) (*connect.Response[v1.InspectFolderResponse], error) {
	return c.h.InspectFolder(ctx, req)
}

func (c projectCalls) CleanupWorktrees(ctx context.Context, req *connect.Request[v1.CleanupWorktreesRequest]) (*connect.Response[v1.CleanupWorktreesResponse], error) {
	return c.h.CleanupWorktrees(ctx, req)
}

func (c projectCalls) SearchGitHub(ctx context.Context, req *connect.Request[v1.SearchGitHubRequest]) (*connect.Response[v1.SearchGitHubResponse], error) {
	return c.h.SearchGitHub(ctx, req)
}

func (c projectCalls) LookupGitHub(ctx context.Context, req *connect.Request[v1.LookupGitHubRequest]) (*connect.Response[v1.LookupGitHubResponse], error) {
	return c.h.LookupGitHub(ctx, req)
}

func (c projectCalls) ListPublishOwners(ctx context.Context, req *connect.Request[v1.ListPublishOwnersRequest]) (*connect.Response[v1.ListPublishOwnersResponse], error) {
	return c.h.ListPublishOwners(ctx, req)
}

// CompareWorktree is a name alone: no RPC routes to it.
func (c projectCalls) CompareWorktree(ctx context.Context, req *connect.Request[v1.CompareWorktreeRequest]) (*connect.Response[v1.CompareWorktreeResponse], error) {
	return c.h.CompareWorktree(ctx, req)
}

func newProjectServer(t *testing.T) (*projecttest.Fake, *Project, projectCalls) {
	t.Helper()
	b := bus.New()
	fake := projecttest.New(b)
	h := NewProject(fake, b)
	return fake, h, serveProjects(t, h)
}

// serveProjects serves h, and returns a client of it.
func serveProjects(t *testing.T, h *Project) projectCalls {
	t.Helper()
	route := h.Route()
	mux := http.NewServeMux()
	mux.Handle(route.Path, route.Handler)
	srv := httptest.NewUnstartedServer(mux)
	srv.EnableHTTP2 = true
	srv.StartTLS()
	t.Cleanup(srv.Close)
	return projectCalls{codefoundryv1connect.NewProjectServiceClient(srv.Client(), srv.URL), h}
}

func TestProjectUnaryAndErrorCodes(t *testing.T) {
	fake, h, c := newProjectServer(t)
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

	wt, err := h.CreateWorktree(ctx, command.CreateWorktreeParams{ProjectID: r.GetId(), Branch: "a/b"})
	if err != nil || wt.GetPath() != "/worktrees/_local/proj/a-b" {
		t.Fatalf("CreateWorktree = %v, %v", wt, err)
	}
	fake.UpdateWorktree(project.Worktree{
		ProjectID: r.GetId(), Path: "/worktrees/_local/proj/a-b", Branch: "a/b",
		Status: project.Status{Ahead: 2, Untracked: 3, Dirty: true, BaseRef: "origin/main", BaseBehind: 4, RefreshedAt: time.Unix(5, 0)},
	})

	list, err := h.List(ctx)
	if err != nil || len(list) != 1 {
		t.Fatalf("List = %v, %v", list, err)
	}
	st := list[0].GetWorktrees()[1].GetStatus()
	if st.GetAhead() != 2 || st.GetUntracked() != 3 || !st.GetDirty() || st.GetBaseRef() != "origin/main" ||
		st.GetBaseBehind() != 4 || st.GetRefreshedAt().AsTime().Unix() != 5 {
		t.Fatalf("status = %v", st)
	}

	if err := h.Refresh(ctx, ""); err != nil {
		t.Fatal(err)
	}
	// Dirty: refused with the worktree and its counts in an UncommittedWork detail.
	err = h.RemoveWorktree(ctx, command.RemoveWorktreeParams{ProjectID: r.GetId(), Path: "/worktrees/_local/proj/a-b"})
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
	if err := h.RemoveWorktree(ctx, command.RemoveWorktreeParams{ProjectID: r.GetId(), Path: "/worktrees/_local/proj/a-b", Force: true}); err != nil {
		t.Fatal(err)
	}
	if err := h.Unregister(ctx, r.GetId()); err != nil {
		t.Fatal(err)
	}

	tests := []struct {
		name string
		call func() error
		want connect.Code
	}{
		{"get missing", func() error {
			_, err := h.Get(ctx, "x")
			return err
		}, connect.CodeNotFound},
		{"unregister missing", func() error {
			return h.Unregister(ctx, "x")
		}, connect.CodeNotFound},
		{"register relative", func() error {
			_, err := c.Register(ctx, connect.NewRequest(&v1.RegisterProjectRequest{Path: "rel"}))
			return err
		}, connect.CodeInvalidArgument},
		{"store precondition", func() error {
			fake.Err = fmt.Errorf("%w: dirty", project.ErrFailedPrecondition)
			defer func() { fake.Err = nil }()
			return h.RemoveWorktree(ctx, command.RemoveWorktreeParams{ProjectID: "x"})
		}, connect.CodeFailedPrecondition},
		{"store internal", func() error {
			fake.Err = errors.New("boom")
			defer func() { fake.Err = nil }()
			return h.Refresh(ctx, "")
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
			fake, _, c := newProjectServer(t)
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
	fake, h, c := newProjectServer(t)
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
	list, err := h.List(ctx)
	if err != nil {
		t.Fatal(err)
	}
	want := map[string][]string{"gh": {"fork", "origin"}, "local": nil, projecttest.ID("/code/one"): {"origin"}}
	for _, r := range list {
		if w, ok := want[r.GetId()]; !ok || !slices.Equal(r.GetRemotes(), w) {
			t.Errorf("project %s remotes = %q, want %q", r.GetId(), r.GetRemotes(), w)
		}
	}
	if n := len(list); n != len(want) {
		t.Errorf("listed %d projects, want %d", n, len(want))
	}
}

func TestProjectWithoutGitAndInitGit(t *testing.T) {
	fake, h, c := newProjectServer(t)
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
	_, err = h.CreateWorktree(ctx, command.CreateWorktreeParams{ProjectID: r.GetId(), Branch: "x"})
	if connect.CodeOf(err) != connect.CodeFailedPrecondition || !strings.Contains(err.Error(), "not a git repository") {
		t.Fatalf("CreateWorktree err = %v", err)
	}
	init, err := h.InitGit(ctx, r.GetId())
	if err != nil {
		t.Fatal(err)
	}
	if g := init; !g.GetGit() || g.GetDefaultBranch() != "main" || g.GetWorktrees()[0].GetBranch() != "main" {
		t.Fatalf("InitGit = %v", g)
	}
	for _, tt := range []struct {
		id   string
		code connect.Code
	}{{r.GetId(), connect.CodeFailedPrecondition}, {"nope", connect.CodeNotFound}} {
		if _, err := h.InitGit(ctx, tt.id); connect.CodeOf(err) != tt.code {
			t.Errorf("InitGit(%s) code = %v, want %v", tt.id, connect.CodeOf(err), tt.code)
		}
	}
}

// EventService's project source: the projects, then each change. events_drop_test.go has what
// happens to a client that falls behind.
func TestProjectEvents(t *testing.T) {
	b := bus.New()
	fake := projecttest.New(b)
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	existing, _ := fake.Register(ctx, "/code/existing")

	stream := watchSource(t, ctx, EventsDeps{Bus: b, Project: fake}, v1.EventSource_EVENT_SOURCE_PROJECT, (*v1.Event).GetProject)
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

func TestProjectCreateFetch(t *testing.T) {
	fake, h, _ := newProjectServer(t)
	ctx := context.Background()
	r, _ := fake.Register(ctx, "/code/proj")

	for _, fetch := range []bool{true, false} {
		if _, err := h.CreateWorktree(ctx, command.CreateWorktreeParams{
			ProjectID: r.ID, Branch: fmt.Sprint("b-", fetch), BaseRef: "origin/main", Fetch: fetch,
		}); err != nil {
			t.Fatal(err)
		}
		got := fake.Creates[len(fake.Creates)-1]
		if got.Fetch != fetch || got.BaseRef != "origin/main" {
			t.Fatalf("store got %+v, want Fetch=%v", got, fetch)
		}
	}
}
