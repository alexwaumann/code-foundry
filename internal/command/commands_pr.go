package command

import (
	"context"
	"fmt"
	"reflect"
	"strings"
	"time"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// MergePullRequestParams is what Gh.MergePullRequest takes.
type MergePullRequestParams struct {
	RepoSlug string
	Number   int
	// Required (UNSPECIFIED is INVALID_ARGUMENT).
	Method v1.PullRequestMergeMethod
	// Delete the head branch on GitHub after the merge (ignored for a fork's branch, the
	// default branch, and the base branch).
	DeleteBranch bool
	// The head commit the client showed (full SHA). When set, the merge is refused with
	// FAILED_PRECONDITION unless GitHub's head is still this commit, so commits pushed
	// since are never merged unseen. Clients that show the pull request should set it.
	ExpectedHeadSHA string
}

// MergePullRequestResult is what Gh.MergePullRequest gives.
type MergePullRequestResult struct {
	// GitHub reports the pull request merged.
	Merged bool
	// The merge commit (for squash and rebase, the last commit on the base branch).
	SHA string
	// What happened, for people: the merge and, when asked for, the branch deletion
	// ("deleted origin/x", or why it was kept).
	Message string
	// The head branch was deleted (or GitHub had already deleted it).
	BranchDeleted bool
}

// RevertPullRequestResult is what Gh.RevertPullRequest gives.
type RevertPullRequestResult struct {
	// The new pull request that reverts the merged one.
	Number int
	URL    string
}

// SetPullRequestCheckboxParams is what Gh.SetPullRequestCheckbox takes.
type SetPullRequestCheckboxParams struct {
	RepoSlug string
	Number   int
	// Which task-list item, counted from 0 in source order: a list item that starts with
	// a checkbox, at any depth, outside footnotes. "[ ]" in code or raw HTML is not one.
	Index int
	// The item's text as shown: its first source line after the box, without the spaces
	// around it. Refused unless GitHub's copy still reads the same.
	Text string
	// true ticks the box; false unticks it.
	Checked bool
}

// SetPullRequestCheckboxResult is what Gh.SetPullRequestCheckbox gives.
type SetPullRequestCheckboxResult struct {
	// Whether the description changed; false: the box was already so.
	Changed bool
	// What happened, for people ("Checked task 2 on #12").
	Message string
}

// SetPullRequestAutoMergeParams is what Gh.SetPullRequestAutoMerge takes.
type SetPullRequestAutoMergeParams struct {
	RepoSlug string
	Number   int
	// true enables auto-merge (method required); false disables it.
	Enabled bool
	// How GitHub merges once the requirements pass. Required to enable (UNSPECIFIED is
	// INVALID_ARGUMENT); ignored to disable.
	Method v1.PullRequestMergeMethod
	// As MergePullRequest's: when set, enabling is refused with FAILED_PRECONDITION
	// unless GitHub's head is still this commit.
	ExpectedHeadSHA string
}

// SetPullRequestAutoMergeResult is what Gh.SetPullRequestAutoMerge gives.
type SetPullRequestAutoMergeResult struct {
	// Whether auto-merge is enabled afterwards.
	Enabled bool
	// The enabled request's method; UNSPECIFIED when disabled.
	Method v1.PullRequestMergeMethod
	// What happened, for people ("Auto-merge enabled on #12 with squash").
	Message string
}

// AddPullRequestCommentResult is what Gh.AddPullRequestComment gives.
type AddPullRequestCommentResult struct {
	// GitHub's node id of the new comment.
	ID        string
	URL       string
	CreatedAt time.Time
}

// SetPullRequestDraftResult is what Gh.SetPullRequestDraft gives.
type SetPullRequestDraftResult struct {
	// Whether GitHub reports the pull request a draft afterwards.
	Draft bool
	// What happened, for people ("Marked #12 ready for review").
	Message string
}

// SetPullRequestClosedResult is what Gh.SetPullRequestClosed gives.
type SetPullRequestClosedResult struct {
	// The state GitHub reports afterwards.
	State v1.PullRequestState
	// What happened, for people ("Closed #12").
	Message string
}

// SetReviewRequestParams is what Gh.SetReviewRequest takes.
type SetReviewRequestParams struct {
	RepoSlug string
	Number   int
	// User login, or the team as "org/team" (or its slug alone).
	Login string
	// UNSPECIFIED means USER.
	Kind v1.ReviewerKind
	// True requests a review; false withdraws the request.
	Requested bool
}

// SubmitPullRequestReviewParams is what Gh.SubmitPullRequestReview takes.
type SubmitPullRequestReviewParams struct {
	RepoSlug string
	Number   int
	// Required (UNSPECIFIED is INVALID_ARGUMENT).
	Event v1.PullRequestReviewEvent
	// Markdown. Required for REQUEST_CHANGES and COMMENT, optional for APPROVE.
	Body string
	// The head commit the client showed (a full SHA); empty reviews the head GitHub has.
	ExpectedHeadSHA string
}

// SubmitPullRequestReviewResult is what Gh.SubmitPullRequestReview gives.
type SubmitPullRequestReviewResult struct {
	// GitHub's node id of the new review.
	ID  string
	URL string
	// APPROVED, CHANGES_REQUESTED, or COMMENTED.
	State v1.PullRequestReviewState
	// The review's author: the viewer's login.
	Author      string
	SubmittedAt time.Time
	// The commit that was reviewed; empty when GitHub did not say.
	CommitSHA string
}

// GhBackend is what the pull request detail panel's commands need of internal/api's Gh
// (pr.revert, pr.merge, pr.review.request, pr.refresh, pr.review, pr.comment, pr.ready,
// pr.draft, pr.auto-merge, pr.checkbox, pr.close, pr.reopen). Reads the panel shows
// (GetPullRequestDetail without refresh, ListReviewerCandidates) stay RPCs.
type GhBackend interface {
	GetPullRequestDetail(context.Context, *connect.Request[v1.GetPullRequestDetailRequest]) (*connect.Response[v1.GetPullRequestDetailResponse], error)
	SetReviewRequest(context.Context, SetReviewRequestParams) ([]string, error)
	RevertPullRequest(ctx context.Context, repoSlug string, number int) (*RevertPullRequestResult, error)
	MergePullRequest(context.Context, MergePullRequestParams) (*MergePullRequestResult, error)
	SubmitPullRequestReview(context.Context, SubmitPullRequestReviewParams) (*SubmitPullRequestReviewResult, error)
	AddPullRequestComment(ctx context.Context, repoSlug string, number int, body string) (*AddPullRequestCommentResult, error)
	SetPullRequestDraft(ctx context.Context, repoSlug string, number int, draft bool) (*SetPullRequestDraftResult, error)
	SetPullRequestAutoMerge(context.Context, SetPullRequestAutoMergeParams) (*SetPullRequestAutoMergeResult, error)
	SetPullRequestCheckbox(context.Context, SetPullRequestCheckboxParams) (*SetPullRequestCheckboxResult, error)
	SetPullRequestClosed(ctx context.Context, repoSlug string, number int, closed bool) (*SetPullRequestClosedResult, error)
}

// RegisterPullRequest registers pr.revert, pr.merge (commands_pr_merge.go),
// pr.review.request, pr.refresh, pr.review and pr.comment (commands_pr_review.go), and
// pr.ready, pr.draft, pr.auto-merge and pr.checkbox (commands_pr_state.go), and pr.close and pr.reopen
// (commands_pr_close.go): the pull request detail
// panel's actions. b nil registers them failing with Unimplemented. They have no When: the pull request is named by its args
// (the GUI's detail panel passes them, the CLI takes them as flags or words), never by
// context, so they hold in any context. Without the args Invoke fails with
// ErrInvalidArgs, not ErrUnavailable. link links the pull request pr.revert opens to the
// thread that ran it (pr_link_caller.go); nil links nothing.
func RegisterPullRequest(r *Registry, b GhBackend, link PullRequestLinkBackend) error {
	slug := ArgSpec{Name: "repo", Type: String, Required: true, Positional: true, Description: `GitHub repository, "owner/name"`}
	number := ArgSpec{Name: "number", Type: Int, Required: true, Positional: true, Description: "Pull request number"}
	if err := r.RegisterAll(needs(b, reviewCommands(b, slug, number)...)...); err != nil {
		return err
	}
	if err := r.RegisterAll(needs(b, stateCommands(b, slug, number)...)...); err != nil {
		return err
	}
	return r.RegisterAll(needs(b,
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
				res, err := b.RevertPullRequest(ctx, a.String("repo"), a.Int("number"))
				if err != nil {
					return Result{}, err
				}
				r := Result{
					Message: fmt.Sprintf("Opened #%d to revert #%d: %s", res.Number, a.Int("number"), res.URL),
					JSON:    &pageapi.RevertOutcome{Number: int32(res.Number)},
				}
				line, l := linkCallerPR(ctx, link, uctx, res.URL)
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
				_, err := b.SetReviewRequest(ctx, SetReviewRequestParams{
					RepoSlug: a.String("repo"), Number: n, Login: login, Kind: kind, Requested: requested,
				})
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
	)...)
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
