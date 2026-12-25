package api

import (
	"context"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1/codefoundryv1connect"
	"github.com/alexwaumann/code-foundry/internal/bus"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/store/project"
	"github.com/alexwaumann/code-foundry/internal/store/project/projecttest"
)

// RemoveWorktree asks the cleanup hold (fuzz finding git 6): a held worktree is
// refused, naming the holder, unless force.
func TestProjectRemoveWorktreeHold(t *testing.T) {
	b := bus.New()
	fake := projecttest.New(b)
	held := "thread fix login is on it"
	h := NewProject(fake, b).WithCleanupHold(func(w project.Worktree) string {
		if strings.HasSuffix(w.Path, "/held") {
			return held
		}
		return ""
	})
	route := h.Route()
	mux := http.NewServeMux()
	mux.Handle(route.Path, route.Handler)
	srv := httptest.NewServer(mux)
	t.Cleanup(srv.Close)
	c := projectCalls{codefoundryv1connect.NewProjectServiceClient(srv.Client(), srv.URL), h}
	ctx := context.Background()

	reg, err := c.Register(ctx, connect.NewRequest(&v1.RegisterProjectRequest{Path: "/code/proj"}))
	if err != nil {
		t.Fatal(err)
	}
	id := reg.Msg.GetProject().GetId()
	for _, br := range []string{"held", "free"} {
		if _, err := h.CreateWorktree(ctx, command.CreateWorktreeParams{ProjectID: id, Branch: br}); err != nil {
			t.Fatal(err)
		}
	}
	cases := []struct {
		path  string
		force bool
		want  connect.Code
	}{
		{path: "/worktrees/_local/proj/held", want: connect.CodeFailedPrecondition},
		{path: "/worktrees/_local/proj/free"},
		{path: "/worktrees/_local/proj/held", force: true},
	}
	for _, tc := range cases {
		err := h.RemoveWorktree(ctx, command.RemoveWorktreeParams{ProjectID: id, Path: tc.path, Force: tc.force})
		if got := connect.CodeOf(err); err != nil && got != tc.want || err == nil && tc.want != 0 {
			t.Fatalf("RemoveWorktree(%s, force %v) = %v; want %v", tc.path, tc.force, err, tc.want)
		}
		if err != nil && !strings.Contains(err.Error(), held) {
			t.Errorf("error %q does not name the holder", err)
		}
	}
}

// RemoveWorktree tells of the worktree that it removed, with the branch it had, and says
// nothing of one it did not remove.
func TestProjectRemoveWorktreeIsTold(t *testing.T) {
	b := bus.New()
	fake := projecttest.New(b)
	fake.Put(project.Project{ID: "p1", Name: "app", Path: "/code/app", Git: true, Worktrees: []project.Worktree{
		{ProjectID: "p1", Path: "/wt/clean", Branch: "feat/x"},
		{ProjectID: "p1", Path: "/wt/dirty", Branch: "feat/y", Status: project.Status{Modified: 1}},
	}})
	var told []string
	h := NewProject(fake, b).WithWorktreeRemoved(func(w project.Worktree) { told = append(told, w.ProjectID+" "+w.Path+" "+w.Branch) })
	for _, path := range []string{"/wt/dirty", "/wt/clean"} {
		err := h.RemoveWorktree(t.Context(), command.RemoveWorktreeParams{ProjectID: "p1", Path: path})
		if (err != nil) != (path == "/wt/dirty") {
			t.Fatalf("remove %s: %v", path, err)
		}
	}
	if !slices.Equal(told, []string{"p1 /wt/clean feat/x"}) {
		t.Errorf("told of %q", told)
	}
}
