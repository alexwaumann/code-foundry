package command

import (
	"context"
	"encoding/json"
	"reflect"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
)

// BranchPullRequestsBackend answers the pull requests of several branches from the GitHub store's
// copy, and keeps each branch in the poll for 10 minutes (api.Gh).
type BranchPullRequestsBackend interface {
	GetBranchesPullRequests(context.Context, *connect.Request[v1.GetBranchesPullRequestsRequest]) (*connect.Response[v1.GetBranchesPullRequestsResponse], error)
}

// branchQuery is one branch of pr.branches' branches.
type branchQuery struct {
	Repo   string `json:"repo"`
	Branch string `json:"branch"`
}

// prBranchesCommand is pr.branches: the window's shared list of pull requests reads the branches
// that it shows in one call a frame, as the message that its store maps (pr.list takes one branch,
// and answers the public record). A branch read for the first time answers no pull requests and
// no fetch time; the next poll publishes them.
func prBranchesCommand(b BranchPullRequestsBackend) Command {
	return Command{
		Internal:     ForWindow,
		Name:         "pr.branches",
		Title:        "List Pull Requests of Branches",
		Category:     "Pull Request",
		JSON:         reflect.TypeFor[*v1.GetBranchesPullRequestsResponse](),
		Description:  "The pull requests whose head is each branch, in the order asked, from the app's copy; the branches stay in the GitHub poll for 10 minutes.",
		ReadOnly:     true,
		NoIndex:      true,
		NoPalette:    true,
		NoKeybinding: true,
		Args: []ArgSpec{
			// String and not Object: a value that is no JSON is refused without being quoted.
			{Name: "branches", Type: String, Required: true, Description: `The branches, as JSON: [{"repo": "owner/name", "branch": "..."}]`},
		},
		Run: func(ctx context.Context, _ Context, a Args) (Result, error) {
			var in []branchQuery
			if json.Unmarshal([]byte(a.String("branches")), &in) != nil {
				return Result{}, InvalidArg("branches", `want a JSON list of {"repo": "owner/name", "branch": "..."}`)
			}
			req := &v1.GetBranchesPullRequestsRequest{Branches: make([]*v1.BranchPullRequestsQuery, len(in))}
			for i, q := range in {
				req.Branches[i] = &v1.BranchPullRequestsQuery{RepoSlug: q.Repo, HeadRef: q.Branch}
			}
			res, err := b.GetBranchesPullRequests(ctx, connect.NewRequest(req))
			if err != nil {
				return Result{}, err
			}
			return Result{JSON: res.Msg}, nil
		},
	}
}
