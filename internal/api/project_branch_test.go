package api

import (
	"context"
	"github.com/alexwaumann/code-foundry/internal/command/commandtest"
	"testing"

	"connectrpc.com/connect"

	"github.com/alexwaumann/code-foundry/internal/bus"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/store/gh"
	"github.com/alexwaumann/code-foundry/internal/store/gh/ghtest"
	"github.com/alexwaumann/code-foundry/internal/store/project"
	"github.com/alexwaumann/code-foundry/internal/store/project/projecttest"
)

// The open pull requests based on a branch that goes from GitHub move to the default branch
// first. When they cannot, the branch stays, and the error says which there are and what force
// does; force lets them close and names them.
func TestDeleteBranchStackedPullRequests(t *testing.T) {
	tests := []struct {
		name    string
		slug    string // the project's; "" is not on GitHub
		stuck   int    // the pull request that GitHub does not let move
		offline bool
		req     command.DeleteBranchParams
		want    *command.DeleteBranchResult
		err     string
		asked   int // moves asked for
	}{
		{name: "moved", slug: "acme/app", req: command.DeleteBranchParams{Remote: true}, asked: 1,
			want: &command.DeleteBranchResult{LocalDeleted: true, RemoteDeleted: true, MovedPullRequests: []int32{7, 9, 11}, MovedTo: "main"}},
		{name: "one cannot move", slug: "acme/app", stuck: 9, req: command.DeleteBranchParams{Remote: true}, asked: 1,
			err: "failed precondition: kept branch feat/x: #9 is based on it and could not be moved to main; --force deletes it anyway, and GitHub then closes #9, #11 (moved #7 to main before that)"},
		{name: "nobody can tell", slug: "acme/app", offline: true, req: command.DeleteBranchParams{Remote: true}, asked: 1,
			err: "failed precondition: kept branch feat/x: gh is not authenticated (run `gh auth login`); --force deletes it anyway, and GitHub then closes the open pull requests based on it"},
		{name: "forced", slug: "acme/app", req: command.DeleteBranchParams{Remote: true, Force: true},
			want: &command.DeleteBranchResult{LocalDeleted: true, RemoteDeleted: true, ClosedPullRequests: []int32{7, 9, 11}}},
		{name: "forced, and nobody can tell", slug: "acme/app", offline: true, req: command.DeleteBranchParams{Remote: true, Force: true},
			want: &command.DeleteBranchResult{LocalDeleted: true, RemoteDeleted: true}},
		{name: "here only", slug: "acme/app", req: command.DeleteBranchParams{}, want: &command.DeleteBranchResult{LocalDeleted: true}},
		{name: "not on GitHub", req: command.DeleteBranchParams{Remote: true}, want: &command.DeleteBranchResult{LocalDeleted: true, RemoteDeleted: true}},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			b := bus.New()
			projects, prs := projecttest.New(b), ghtest.New(b)
			projects.Put(project.Project{ID: "p1", Name: "app", Path: "/code/app", Git: true, DefaultBranch: "main", GitHubSlug: tt.slug})
			prs.SetStacked("acme/app", "feat/x", tt.stuck, 7, 9, 11)
			if tt.offline {
				prs.SetError(gh.ErrNotAuthenticated)
			}
			tt.req.ProjectID, tt.req.Branch = "p1", "feat/x"
			res, err := NewProject(projects, b).WithStacked(prs).DeleteBranch(context.Background(), tt.req)
			if tt.err != "" {
				if connect.CodeOf(err) != connect.CodeFailedPrecondition || err.Error() != "failed_precondition: "+tt.err {
					t.Errorf("err = %v\nwant %s", err, tt.err)
				}
			} else if err != nil {
				t.Fatal(err)
			} else if tip := projecttest.FakeTip("feat/x"); res.LocalCommit != tip || (res.RemoteCommit == tip) != (res.RemoteDeleted && !tt.req.Force) {
				// The commits its undo makes it again at: origin's only when it was read, not with force.
				t.Errorf("commits %q, %q", res.LocalCommit, res.RemoteCommit)
			} else if res.LocalCommit, res.RemoteCommit = "", ""; !commandtest.Equal(res, tt.want) {
				t.Errorf("got %v\nwant %v", res, tt.want)
			}
			if n := len(prs.Calls()); n != tt.asked {
				t.Errorf("calls %q, want %d", prs.Calls(), tt.asked)
			}
		})
	}
}
