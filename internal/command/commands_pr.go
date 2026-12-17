package command

import (
	"context"
	"fmt"
	"reflect"
	"strings"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1/codefoundryv1connect"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// GhBackend is the slice of GhService the pull request detail panel's commands need
// (pr.revert, pr.merge, pr.review.request, pr.refresh, pr.review, pr.comment, pr.ready,
// pr.draft, pr.auto-merge, pr.checkbox, pr.close, pr.reopen), in generated Connect signatures (see
// TerminalBackend). Reads the panel shows (GetPullRequestDetail without refresh,
// ListReviewerCandidates) stay RPCs.
type GhBackend interface {
	GetPullRequestDetail(context.Context, *connect.Request[v1.GetPullRequestDetailRequest]) (*connect.Response[v1.GetPullRequestDetailResponse], error)
	SetReviewRequest(context.Context, *connect.Request[v1.SetReviewRequestRequest]) (*connect.Response[v1.SetReviewRequestResponse], error)
	RevertPullRequest(context.Context, *connect.Request[v1.RevertPullRequestRequest]) (*connect.Response[v1.RevertPullRequestResponse], error)
	MergePullRequest(context.Context, *connect.Request[v1.MergePullRequestRequest]) (*connect.Response[v1.MergePullRequestResponse], error)
	SubmitPullRequestReview(context.Context, *connect.Request[v1.SubmitPullRequestReviewRequest]) (*connect.Response[v1.SubmitPullRequestReviewResponse], error)
	AddPullRequestComment(context.Context, *connect.Request[v1.AddPullRequestCommentRequest]) (*connect.Response[v1.AddPullRequestCommentResponse], error)
	SetPullRequestDraft(context.Context, *connect.Request[v1.SetPullRequestDraftRequest]) (*connect.Response[v1.SetPullRequestDraftResponse], error)
	SetPullRequestAutoMerge(context.Context, *connect.Request[v1.SetPullRequestAutoMergeRequest]) (*connect.Response[v1.SetPullRequestAutoMergeResponse], error)
	SetPullRequestCheckbox(context.Context, *connect.Request[v1.SetPullRequestCheckboxRequest]) (*connect.Response[v1.SetPullRequestCheckboxResponse], error)
	SetPullRequestClosed(context.Context, *connect.Request[v1.SetPullRequestClosedRequest]) (*connect.Response[v1.SetPullRequestClosedResponse], error)
}

var (
	_ GhBackend = codefoundryv1connect.GhServiceHandler(nil)
	_ GhBackend = codefoundryv1connect.GhServiceClient(nil)
)

// RegisterPullRequest registers pr.revert, pr.merge (commands_pr_merge.go),
// pr.review.request, pr.refresh, pr.review and pr.comment (commands_pr_review.go), and
// pr.ready, pr.draft, pr.auto-merge and pr.checkbox (commands_pr_state.go), and pr.close and pr.reopen
// (commands_pr_close.go): the pull request detail
// panel's actions. b nil registers them against
// UnimplementedGhServiceHandler. They have no When: the pull request is named by its args
// (the GUI's detail panel passes them, the CLI takes them as flags or words), never by
// context, so they hold in any context. Without the args Invoke fails with
// ErrInvalidArgs, not ErrUnavailable. link links the pull request pr.revert opens to the
// thread that ran it (pr_link_caller.go); nil links nothing.
func RegisterPullRequest(r *Registry, b GhBackend, link PullRequestLinkBackend) error {
	if b == nil {
		b = codefoundryv1connect.UnimplementedGhServiceHandler{}
	}
	slug := ArgSpec{Name: "repo", Type: String, Required: true, Positional: true, Description: `GitHub repository, "owner/name"`}
	number := ArgSpec{Name: "number", Type: Int, Required: true, Positional: true, Description: "Pull request number"}
	if err := r.RegisterAll(reviewCommands(b, slug, number)...); err != nil {
		return err
	}
	if err := r.RegisterAll(stateCommands(b, slug, number)...); err != nil {
		return err
	}
	return r.RegisterAll(
		mergeCommand(b, slug, number),
		Command{
			Name:         "pr.revert",
			NoPalette:    true,
			Title:        "Revert Pull Request",
			Description:  "Open a pull request that reverses a merged one (GitHub's Revert button). It is linked to the thread that ran it, as thread.pr.link.",
			Category:     "Pull Request",
			JSON:         reflect.TypeFor[*pageapi.RevertOutcome](),
			Args:         []ArgSpec{slug, number},
			Confirm:      "Open a pull request that reverts #{number} in {repo}?",
			ConfirmLabel: "Revert",
			Run: func(ctx context.Context, uctx Context, a Args) (Result, error) {
				if err := checkPullRequestArgs(a); err != nil {
					return Result{}, err
				}
				res, err := b.RevertPullRequest(ctx, connect.NewRequest(&v1.RevertPullRequestRequest{
					RepoSlug: a.String("repo"), Number: int32(a.Int("number")),
				}))
				if err != nil {
					return Result{}, err
				}
				r := Result{
					Message: fmt.Sprintf("Opened #%d to revert #%d: %s", res.Msg.GetNumber(), a.Int("number"), res.Msg.GetUrl()),
					JSON:    &pageapi.RevertOutcome{Number: res.Msg.GetNumber()},
				}
				line, l := linkCallerPR(ctx, link, uctx, res.Msg.GetUrl())
				return withThreadLink(r, line, l), nil
			},
		},
		Command{
			Name:        "pr.review.request",
			NoPalette:   true,
			Title:       "Request Review",
			Description: "Request a review on a pull request from a user or team, or withdraw the request (--requested=false).",
			Category:    "Pull Request",
			JSON:        NoJSON,
			Args: []ArgSpec{slug, number,
				{Name: "login", Type: String, Required: true, Positional: true, Description: `User login, or a team as "org/team" (or its slug)`},
				{Name: "kind", Type: Enum, Enum: []string{"user", "team"}, Default: "user", Description: "Whether login is a user or a team"},
				{Name: "requested", Type: Bool, Default: "true", Description: "Request the review (--requested=false withdraws the request)"},
			},
			Run: func(ctx context.Context, _ Context, a Args) (Result, error) {
				if err := checkPullRequestArgs(a); err != nil {
					return Result{}, err
				}
				login := strings.TrimSpace(a.String("login"))
				if login == "" {
					return Result{}, InvalidArg("login", "login is required")
				}
				kind := v1.ReviewerKind_REVIEWER_KIND_USER
				if a.String("kind") == "team" {
					kind = v1.ReviewerKind_REVIEWER_KIND_TEAM
				}
				n, requested := a.Int("number"), a.Bool("requested")
				_, err := b.SetReviewRequest(ctx, connect.NewRequest(&v1.SetReviewRequestRequest{
					RepoSlug: a.String("repo"), Number: int32(n), Login: login, Kind: kind, Requested: requested,
				}))
				if err != nil {
					return Result{}, err
				}
				msg := fmt.Sprintf("Requested a review from %s on #%d", login, n)
				if !requested {
					msg = fmt.Sprintf("Withdrew the review request for %s on #%d", login, n)
				}
				return Result{Message: msg}, nil
			},
		},
		Command{
			Name:        "pr.refresh",
			NoPalette:   true,
			Title:       "Refresh Pull Request",
			Description: "Fetch a pull request's detail from GitHub now instead of from the daemon's cache.",
			Category:    "Pull Request",
			JSON:        NoJSON,
			Args:        []ArgSpec{slug, number},
			Run: func(ctx context.Context, _ Context, a Args) (Result, error) {
				if err := checkPullRequestArgs(a); err != nil {
					return Result{}, err
				}
				n := a.Int("number")
				res, err := b.GetPullRequestDetail(ctx, connect.NewRequest(&v1.GetPullRequestDetailRequest{
					RepoSlug: a.String("repo"), Number: int32(n), Refresh: true,
				}))
				if err != nil {
					return Result{}, err
				}
				d := res.Msg.GetDetail()
				if e := d.GetLastError(); e != "" {
					// The daemon answered with its cached copy: the refresh itself failed.
					return Result{}, connect.NewError(connect.CodeUnavailable,
						fmt.Errorf("refresh #%d failed, the cached copy is unchanged: %s", n, e))
				}
				return Result{Message: fmt.Sprintf("Refreshed #%d: %s", n, d.GetPullRequest().GetTitle())}, nil
			},
		},
	)
}

// checkPullRequestArgs rejects a non-positive number before it reaches the daemon (the
// slug is validated there, with the store's rules).
func checkPullRequestArgs(a Args) error {
	if a.Int("number") <= 0 {
		return InvalidArg("number", "number must be a positive pull request number")
	}
	if strings.TrimSpace(a.String("repo")) == "" {
		return InvalidArg("repo", "repo is required")
	}
	return nil
}
