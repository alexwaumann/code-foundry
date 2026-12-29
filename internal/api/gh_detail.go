package api

import (
	"context"
	"errors"
	"strings"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/store/gh"
)

// GhService's pull request detail panel: GetPullRequestDetail, ListReviewerCandidates,
// SetReviewRequest, RevertPullRequest, MergePullRequest. Thin: the gh store fetches, caches, and talks to
// GitHub.

// GetPullRequestDetail returns the detail panel's data for one pull request.
func (h *Gh) GetPullRequestDetail(ctx context.Context, req *connect.Request[v1.GetPullRequestDetailRequest]) (*connect.Response[v1.GetPullRequestDetailResponse], error) {
	d, err := h.store.FullPullRequest(ctx, req.Msg.GetRepoSlug(), int(req.Msg.GetNumber()), req.Msg.GetRefresh())
	if err != nil {
		return nil, ghError(err)
	}
	slug, _ := gh.NormalizeSlug(req.Msg.GetRepoSlug())
	return connect.NewResponse(&v1.GetPullRequestDetailResponse{Detail: fullPullRequestToProto(slug, &d)}), nil
}

// ListReviewerCandidates returns who can be asked to review.
func (h *Gh) ListReviewerCandidates(ctx context.Context, req *connect.Request[v1.ListReviewerCandidatesRequest]) (*connect.Response[v1.ListReviewerCandidatesResponse], error) {
	c, err := h.store.ReviewerCandidates(ctx, req.Msg.GetRepoSlug(), int(req.Msg.GetNumber()), req.Msg.GetQuery())
	if err != nil {
		return nil, ghError(err)
	}
	out := &v1.ListReviewerCandidatesResponse{Candidates: make([]*v1.ReviewerCandidate, 0, len(c.Candidates)), More: c.More}
	for _, x := range c.Candidates {
		out.Candidates = append(out.Candidates, &v1.ReviewerCandidate{
			Id:          x.ID,
			Kind:        enumOf[v1.ReviewerKind](v1.ReviewerKind_value, "REVIEWER_KIND_", string(x.Kind)),
			Login:       x.Login,
			Name:        x.Name,
			AvatarUrl:   x.AvatarURL,
			IsRequested: x.Requested,
		})
	}
	return connect.NewResponse(out), nil
}

// SetReviewRequest requests or withdraws a review.
func (h *Gh) SetReviewRequest(ctx context.Context, p command.SetReviewRequestParams) ([]string, error) {
	kind := gh.ReviewerUser
	if p.Kind == v1.ReviewerKind_REVIEWER_KIND_TEAM {
		kind = gh.ReviewerTeam
	}
	requested, err := h.store.SetReviewRequest(ctx, p.RepoSlug, p.Number,
		gh.ReviewRequest{Login: p.Login, Kind: kind, Requested: p.Requested})
	if err != nil {
		return nil, ghError(err)
	}
	return requested, nil
}

// RevertPullRequest opens a revert of a merged pull request.
func (h *Gh) RevertPullRequest(ctx context.Context, repoSlug string, number int) (*command.RevertPullRequestResult, error) {
	r, err := h.store.RevertPullRequest(ctx, repoSlug, number)
	if err != nil {
		return nil, ghError(err)
	}
	return &command.RevertPullRequestResult{Number: r.Number, URL: r.URL}, nil
}

// MergePullRequest merges an open pull request.
func (h *Gh) MergePullRequest(ctx context.Context, p command.MergePullRequestParams) (*command.MergePullRequestResult, error) {
	method, ok := mergeMethods[p.Method]
	if !ok {
		return nil, connect.NewError(connect.CodeInvalidArgument, errors.New("method is required: merge, squash, or rebase"))
	}
	r, err := h.store.MergePullRequest(ctx, p.RepoSlug, p.Number,
		gh.MergeRequest{Method: method, DeleteBranch: p.DeleteBranch, ExpectedHeadSHA: p.ExpectedHeadSHA})
	if err != nil {
		return nil, ghError(err)
	}
	return &command.MergePullRequestResult{
		Merged: r.Merged, SHA: r.SHA, Message: r.Message, BranchDeleted: r.BranchDeleted,
	}, nil
}

// PullRequestTitle is the title of a pull request the store knows, never asking GitHub.
func (h *Gh) PullRequestTitle(repoSlug string, number int) string {
	p, _ := h.store.KnownPullRequest(repoSlug, number)
	return p.Title
}

var mergeMethods = map[v1.PullRequestMergeMethod]gh.MergeMethod{
	v1.PullRequestMergeMethod_PULL_REQUEST_MERGE_METHOD_MERGE:  gh.MergeCommit,
	v1.PullRequestMergeMethod_PULL_REQUEST_MERGE_METHOD_SQUASH: gh.MergeSquash,
	v1.PullRequestMergeMethod_PULL_REQUEST_MERGE_METHOD_REBASE: gh.MergeRebase,
}

// ghDetailEvent maps the bus event; shared by GhService.Watch and EventService.
func ghDetailEvent(e gh.PullRequestDetailUpdated) *v1.GhEvent {
	return &v1.GhEvent{Event: &v1.GhEvent_PullRequestDetailUpdated_{PullRequestDetailUpdated: &v1.GhEvent_PullRequestDetailUpdated{
		RepoSlug: e.Slug, Number: int32(e.Number),
	}}}
}

func reviewStateOf(s string) v1.PullRequestReviewState {
	return enumOf[v1.PullRequestReviewState](v1.PullRequestReviewState_value, "PULL_REQUEST_REVIEW_STATE_", s)
}

func mergeabilityToProto(m gh.Mergeability) *v1.PullRequestMergeability {
	return &v1.PullRequestMergeability{
		Blocker: wordEnumOf[v1.MergeBlocker](v1.MergeBlocker_value, "MERGE_BLOCKER_", m.Blocker),
		Unknown: m.Unknown,
		Reason:  m.Reason,
	}
}

func fullPullRequestToProto(slug string, d *gh.FullPullRequest) *v1.PullRequestDetail {
	out := &v1.PullRequestDetail{
		PullRequest:            pullRequestToProto(slug, &d.PullRequest),
		Body:                   d.Body,
		CommitCount:            int32(d.CommitCount),
		CommentsTruncated:      d.CommentsTruncated,
		ReviewThreadsTruncated: d.ThreadsTruncated,
		Checks:                 checkRunsToProto(d.Checks),
		MergeCommitSha:         d.MergeCommitSHA,
		MergedBy:               d.MergedBy,
		ClosedAt:               timestamp(d.ClosedAt),
		NodeId:                 d.PullRequest.ID,
		ViewerCanUpdate:        d.ViewerCanUpdate(),
		ViewerPermission:       strings.ToLower(d.ViewerPermission),
		ViewerCanClose:         d.ViewerCanClose,
		ViewerCanReopen:        d.ViewerCanReopen,
		FetchedAt:              timestamp(d.FetchedAt),
		LastError:              d.LastError,
		FetchFailed:            d.FetchFailed,
		Refreshing:             d.Refreshing,
		LabelsTruncated:        d.LabelsTruncated,
		ReviewersTruncated:     d.ReviewersTruncated,
		ChecksTruncated:        d.ChecksTruncated,
		AutoMergeEnabled:       d.AutoMerge,
		AutoMergeAllowed:       d.AutoMergeAllowed,
		AutoMergeMethod:        mergeMethodToProto(d.AutoMergeMethod),
		Mergeability:           mergeabilityToProto(d.Mergeability()),
		DefaultBranch:          d.DefaultBranch,
	}
	for _, m := range d.MergeMethods {
		out.MergeMethodsAllowed = append(out.MergeMethodsAllowed, mergeMethodToProto(m))
	}
	for _, l := range d.Labels {
		out.Labels = append(out.Labels, &v1.PullRequestLabel{Name: l.Name, Color: l.Color})
	}
	for _, r := range d.Reviewers {
		out.Reviewers = append(out.Reviewers, &v1.PullRequestReviewer{
			Login: r.Login, IsTeam: r.Team, IsBot: r.Bot, AvatarUrl: r.AvatarURL, State: reviewStateOf(r.State),
			SubmittedAt: timestamp(r.SubmittedAt), Requested: r.Requested, Stale: r.Stale,
		})
	}
	for _, c := range d.Commits {
		out.Commits = append(out.Commits, &v1.PullRequestCommit{
			Sha: c.SHA, Headline: c.Headline, AuthorLogin: c.AuthorLogin, AuthorName: c.AuthorName, CommittedAt: timestamp(c.CommittedAt),
		})
	}
	for i := range d.Comments {
		out.Comments = append(out.Comments, commentToProto(&d.Comments[i]))
	}
	for _, t := range d.Threads {
		pt := &v1.PullRequestReviewThread{
			Id: t.ID, Path: t.Path, Line: int32(t.Line), Side: enumOf[v1.DiffSide](v1.DiffSide_value, "DIFF_SIDE_", t.Side),
			IsResolved: t.Resolved, IsOutdated: t.Outdated, CommentsTruncated: t.CommentsTruncated,
		}
		for i := range t.Comments {
			pt.Comments = append(pt.Comments, commentToProto(&t.Comments[i]))
		}
		out.ReviewThreads = append(out.ReviewThreads, pt)
	}
	return out
}

func commentToProto(c *gh.Comment) *v1.PullRequestComment {
	return &v1.PullRequestComment{
		Id:              c.ID,
		Kind:            enumOf[v1.PullRequestCommentKind](v1.PullRequestCommentKind_value, "PULL_REQUEST_COMMENT_KIND_", string(c.Kind)),
		Author:          c.Author,
		AuthorIsBot:     c.AuthorBot,
		AuthorAvatarUrl: c.AuthorAvatar,
		Body:            c.Body,
		CreatedAt:       timestamp(c.CreatedAt),
		Url:             c.URL,
		Path:            c.Path,
		ReviewState:     reviewStateOf(c.ReviewState),
		ReviewId:        c.ReviewID,
	}
}
