package command_test

import (
	"context"
	"testing"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/command/commandtest"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// project.locate sends the folder as given (the handler expands ~), records no undo, and names
// the worktrees it left in the message and the JSON.
func TestProjectLocate(t *testing.T) {
	projects := []*v1.Project{{Id: "p1", Name: "repo", Path: "/src/repo", Worktrees: []*v1.Worktree{{Path: "/src/repo"}}}}
	tests := []struct {
		name     string
		left     []command.LeftWorktree
		wantMsg  string
		wantLeft []pageapi.LeftWorktree
	}{
		{name: "all repaired", wantMsg: "project repo is in ~/code/repo", wantLeft: []pageapi.LeftWorktree{}},
		{name: "one left", left: []command.LeftWorktree{{Path: "/w/x", Why: "it is locked"}},
			wantMsg:  "project repo is in ~/code/repo; worktrees left as they were: /w/x: it is locked",
			wantLeft: []pageapi.LeftWorktree{{Path: "/w/x", Why: "it is locked"}}},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			reg := newRegistry()
			b := &commandtest.Project{Projects: projects, Left: tt.left}
			if err := command.RegisterProject(reg, b, nil); err != nil {
				t.Fatal(err)
			}
			res, err := reg.Invoke(context.Background(), command.Context{}, "project.locate", map[string]string{"project": "p1", "path": "~/code/repo"})
			if err != nil {
				t.Fatal(err)
			}
			var got []any
			for _, r := range b.Requests() {
				if l, ok := r.(commandtest.Locate); ok {
					got = append(got, l)
				}
			}
			if len(got) != 1 || !commandtest.Equal(got[0], commandtest.Locate{ID: "p1", Path: "~/code/repo"}) {
				t.Fatalf("requests = %v, want one Locate of p1 at ~/code/repo", got)
			}
			if res.Message != tt.wantMsg {
				t.Errorf("message = %q, want %q", res.Message, tt.wantMsg)
			}
			out, ok := res.JSON.(pageapi.ProjectLocated)
			if !ok || out.Project.ID != "p1" || !commandtest.Equal(out.Left, tt.wantLeft) {
				t.Errorf("JSON = %#v, want p1 with left %v", res.JSON, tt.wantLeft)
			}
			if res.Undo != nil {
				t.Errorf("it recorded an undo: the way back would name a folder that is gone")
			}
		})
	}
}
