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

// pr.branches is the window's: the branches in the order asked, and what the GitHub store refuses
// (a bad repository refuses the batch) with its code.
func TestPullRequestBranches(t *testing.T) {
	two := `[{"repo":"o/r","branch":"feat"},{"repo":"o/r","branch":"fix"}]`
	tests := []struct {
		name     string
		ctx      command.Context
		branches string
		backend  error
		want     connect.Code // 0: ok
	}{
		{"the window", inWindow, two, nil, 0},
		{"the CLI", command.Context{}, two, nil, connect.CodePermissionDenied},
		{"a thread", command.Context{Thread: "s-1", ActiveView: "thread"}, two, nil, connect.CodePermissionDenied},
		{"no JSON", inWindow, `o/r feat`, nil, connect.CodeInvalidArgument},
		{"a bad repository", inWindow, `[{"repo":"bad","branch":"feat"}]`, connect.NewError(connect.CodeInvalidArgument, errors.New("bad slug")), connect.CodeInvalidArgument},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			b := &commandtest.Gh{Err: tt.backend}
			reg := newRegistry()
			if err := command.RegisterPullRequest(reg, b, nil); err != nil {
				t.Fatal(err)
			}
			res, err := reg.Invoke(context.Background(), tt.ctx, "pr.branches", map[string]string{"branches": tt.branches})
			if tt.want != 0 {
				if err == nil || tt.backend != nil && connect.CodeOf(err) != tt.want {
					t.Fatalf("err %v, want %v", err, tt.want)
				}
				if tt.backend == nil && len(b.Requests()) > 0 {
					t.Errorf("asked the store: %v", b.Requests())
				}
				return
			}
			if err != nil {
				t.Fatal(err)
			}
			got, ok := res.JSON.(*v1.GetBranchesPullRequestsResponse)
			if !ok || len(got.GetEntries()) != 2 || got.GetEntries()[0].GetHeadRef() != "feat" || got.GetEntries()[1].GetHeadRef() != "fix" {
				t.Errorf("got %#v", res.JSON)
			}
		})
	}
}
