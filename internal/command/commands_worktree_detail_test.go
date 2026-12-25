package command_test

import (
	"context"
	"errors"
	"testing"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/command/commandtest"
)

// worktree.detail is the window's: it answers the store's detail, and passes on what the store
// refuses (an unknown worktree, a project without git) with its code.
func TestWorktreeDetail(t *testing.T) {
	proj := &v1.Project{Id: "p1", Name: "proj", Path: "/code/proj"}
	args := map[string]string{"project": "p1", "worktree": "/code/proj"}
	tests := []struct {
		name    string
		ctx     command.Context
		backend error
		want    connect.Code // 0: ok
	}{
		{"the window", inWindow, nil, 0},
		{"the CLI", command.Context{}, nil, connect.CodePermissionDenied},
		{"a thread", command.Context{Thread: "s-1", ActiveView: "thread"}, nil, connect.CodePermissionDenied},
		{"an unknown worktree", inWindow, connect.NewError(connect.CodeNotFound, errors.New("no worktree")), connect.CodeNotFound},
		{"a project without git", inWindow, connect.NewError(connect.CodeFailedPrecondition, errors.New("not git")), connect.CodeFailedPrecondition},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			b := &commandtest.Project{Projects: []*v1.Project{proj}}
			reg := newRegistry()
			if err := command.RegisterProject(reg, b, nil); err != nil {
				t.Fatal(err)
			}
			b.Err = tt.backend
			res, err := reg.Invoke(context.Background(), tt.ctx, "worktree.detail", args)
			if tt.want != 0 {
				if err == nil || tt.backend != nil && connect.CodeOf(err) != tt.want {
					t.Fatalf("err %v, want %v", err, tt.want)
				}
				return
			}
			if err != nil {
				t.Fatal(err)
			}
			if d, ok := res.JSON.(*v1.WorktreeDetail); !ok || d.GetProjectId() != "p1" || d.GetPath() != "/code/proj" {
				t.Errorf("got %#v", res.JSON)
			}
		})
	}
}
