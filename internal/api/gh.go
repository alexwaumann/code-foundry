package api

import (
	"cmp"
	"context"
	"errors"
	"strings"
	"time"

	"connectrpc.com/connect"
	"google.golang.org/protobuf/types/known/timestamppb"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1/codefoundryv1connect"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/refuse"
	"github.com/alexwaumann/code-foundry/internal/store/gh"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// ghWatchBuffer is the per-stream bus buffer. Events are notifications to re-read, so a
// dropped one only delays a refresh until the next poll.
const ghWatchBuffer = 64

// Gh implements codefoundryv1connect.GhServiceHandler over a gh.Service.
type Gh struct {
	store gh.Service
}

var _ codefoundryv1connect.GhServiceHandler = (*Gh)(nil)

// NewGh returns a GhService handler.
func NewGh(store gh.Service) *Gh {
	return &Gh{store: store}
}

// Route mounts the service.
func (h *Gh) Route(opts ...connect.HandlerOption) Route {
	path, handler := codefoundryv1connect.NewGhServiceHandler(h, opts...)
	return Route{Path: path, Handler: handler}
}

// GetViewer returns the cached viewer and auth state.
func (h *Gh) GetViewer(context.Context, *connect.Request[v1.GetViewerRequest]) (*connect.Response[v1.GetViewerResponse], error) {
	vs := h.store.Snapshot().Viewer
	res := &v1.GetViewerResponse{
		Authenticated: vs.Authenticated,
		FetchedAt:     timestamp(vs.FetchedAt),
		LastError:     vs.LastError,
	}
	if v := vs.Viewer; v != nil {
		res.Viewer = &v1.GhViewer{Login: v.Login, Name: v.Name, AvatarUrl: v.AvatarURL, Url: v.URL}
	}
	return connect.NewResponse(res), nil
}

// GetPullRequest returns one pull request with its checks.
func (h *Gh) GetPullRequest(ctx context.Context, repoSlug string, number int) (*command.GetPullRequestResult, error) {
	d, err := h.store.PullRequest(ctx, repoSlug, number)
	return pullRequestResult(repoSlug, d, err)
}

// PullRequestChecks is GetPullRequest for who reads again whenever gh.PullRequestUpdated says
// so: it keeps the pull request polled, and asks GitHub only for what moved.
func (h *Gh) PullRequestChecks(ctx context.Context, repoSlug string, number int) (*command.GetPullRequestResult, error) {
	d, err := h.store.PullRequestChecks(ctx, repoSlug, number)
	return pullRequestResult(repoSlug, d, err)
}

// PullRequestSummary is one pull request as the lists have it, without asking GitHub when it
// is known. It keeps it polled, and gh.PullRequestUpdated says when to read it again.
func (h *Gh) PullRequestSummary(ctx context.Context, slug string, number int) (*v1.PullRequest, error) {
	p, err := h.store.PullRequestSummary(ctx, slug, number)
	if err != nil {
		return nil, ghError(err)
	}
	return h.summary(p), nil
}

// PullRequestDetail is GetPullRequestDetail with the pull request as PullRequestSummary has it
// at the same moment. The two differ after a push, until what the detail has of the new commit
// is fetched.
func (h *Gh) PullRequestDetail(ctx context.Context, slug string, number int) (d *v1.PullRequestDetail, now *v1.PullRequest, err error) {
	full, err := h.store.FullPullRequest(ctx, slug, number, false)
	if err != nil {
		return nil, nil, ghError(err)
	}
	slug, _ = gh.NormalizeSlug(slug)
	return fullPullRequestToProto(slug, &full), h.summary(full.Now), nil
}

// freshPollFloor is how long a poll stays fresh enough for pr.list --fresh: a page that asks in
// a loop polls GitHub at most once in that time, as the read costs no gesture.
const freshPollFloor = 10 * time.Second

// PollLists polls GitHub now and waits for the answer: what pr.list --fresh asks for. A poll
// that ended moments ago is fresh enough.
func (h *Gh) PollLists(ctx context.Context) error {
	if at := h.store.Snapshot().Poll.FetchedAt; !at.IsZero() && time.Since(at) < freshPollFloor {
		return nil
	}
	// Refresh waits for the poll when it is given a repository, which it only checks: every
	// poll is of all of them.
	if err := h.store.Refresh(ctx, "code-foundry/poll"); err != nil {
		return ghError(err)
	}
	return nil
}

// summary is p as the lists have it, named as the local repository is.
func (h *Gh) summary(p gh.PullRequest) *v1.PullRequest {
	return searchPullRequestsToProto(localRepos(h.store.Snapshot(), []gh.PullRequest{p}), nil)[0]
}

func pullRequestResult(repoSlug string, d gh.PullRequestDetail, err error) (*command.GetPullRequestResult, error) {
	if err != nil {
		return nil, ghError(err)
	}
	slug, _ := gh.NormalizeSlug(repoSlug)
	return &command.GetPullRequestResult{
		PullRequest:     pullRequestToProto(slug, &d.PullRequest),
		Checks:          checkRunsToProto(d.Checks),
		FetchedAt:       d.FetchedAt,
		LastError:       d.LastError,
		ChecksTruncated: d.ChecksTruncated,
	}, nil
}

// ghPolledEvent and ghViewerEvent map gh bus events; shared with EventService.
func ghPolledEvent(e gh.Polled) *v1.GhEvent {
	return &v1.GhEvent{Event: &v1.GhEvent_Polled_{Polled: &v1.GhEvent_Polled{
		FetchedAt: timestamp(e.FetchedAt), LastError: e.LastError,
		ProjectsFetchedAt: timestamp(e.ProjectsFetchedAt), ProjectsLastError: e.ProjectsLastError,
	}}}
}

func ghViewerEvent(e gh.ViewerUpdated) *v1.GhEvent {
	return &v1.GhEvent{Event: &v1.GhEvent_ViewerUpdated_{ViewerUpdated: &v1.GhEvent_ViewerUpdated{
		FetchedAt: timestamp(e.FetchedAt),
	}}}
}

// ghErrorCodes maps store errors to Connect codes, first match wins. PermissionDenied
// means GitHub refused the viewer; FailedPrecondition that the pull request's state
// forbids the operation or that gh needs `gh auth login`. The latter deliberately does
// not use Unauthenticated: the GUI treats that code as "the daemon's bearer token is
// stale" and drops its endpoint (gui/frontend/src/api/endpoint.ts).
var ghErrorCodes = []struct {
	err  error
	code connect.Code
}{
	{gh.ErrInvalidSlug, connect.CodeInvalidArgument},
	{gh.ErrInvalidArgument, connect.CodeInvalidArgument},
	{gh.ErrNotFound, connect.CodeNotFound},
	{gh.ErrFailedPrecondition, connect.CodeFailedPrecondition},
	{gh.ErrPermissionDenied, connect.CodePermissionDenied},
	{gh.ErrRateLimited, connect.CodeResourceExhausted},
	{gh.ErrNetwork, connect.CodeUnavailable},
	{gh.ErrServerTimeout, connect.CodeUnavailable},
	{context.Canceled, connect.CodeCanceled},
	{context.DeadlineExceeded, connect.CodeDeadlineExceeded},
}

func ghError(err error) error {
	if errors.Is(err, gh.ErrNotAuthenticated) && !errors.Is(err, gh.ErrFailedPrecondition) {
		// Signed out passes once the user signs in, which a page's watch waits for.
		return refuse.Said(pageapi.Unavailable, err)
	}
	for _, m := range ghErrorCodes {
		if errors.Is(err, m.err) {
			return refuse.Connect(m.code, err)
		}
	}
	return connect.NewError(connect.CodeUnknown, err)
}

// timestamp is t on the wire, nil when zero.
func timestamp(t time.Time) *timestamppb.Timestamp {
	if t.IsZero() {
		return nil
	}
	return timestamppb.New(t)
}

// enumOf maps GitHub's enum string to the proto enum whose value names are
// prefix+GitHub's name; unknown or empty strings map to UNSPECIFIED (0).
func enumOf[E ~int32](values map[string]int32, prefix, s string) E {
	if s == "" {
		return 0
	}
	return E(values[prefix+s])
}

// wordEnumOf is enumOf for the store's own words, which are in lower case with hyphens.
func wordEnumOf[E ~int32, S ~string](values map[string]int32, prefix string, s S) E {
	return enumOf[E](values, prefix, strings.ToUpper(strings.ReplaceAll(string(s), "-", "_")))
}

func pullRequestToProto(slug string, p *gh.PullRequest) *v1.PullRequest {
	out := &v1.PullRequest{
		RepoSlug:          cmp.Or(p.Repo, slug),
		Number:            int32(p.Number),
		Title:             p.Title,
		Author:            p.Author,
		HeadRef:           p.HeadRef,
		HeadSha:           p.HeadSHA,
		BaseRef:           p.BaseRef,
		BaseSha:           p.BaseSHA,
		Draft:             p.Draft,
		ReviewDecision:    enumOf[v1.ReviewDecision](v1.ReviewDecision_value, "REVIEW_DECISION_", string(p.ReviewDecision)),
		Mergeable:         enumOf[v1.Mergeable](v1.Mergeable_value, "MERGEABLE_", string(p.Mergeable)),
		MergeStateStatus:  enumOf[v1.MergeStateStatus](v1.MergeStateStatus_value, "MERGE_STATE_STATUS_", string(p.MergeStateStatus)),
		IsCrossRepository: p.IsCrossRepository,
		HeadRepoSlug:      p.HeadRepoSlug,
		Url:               p.URL,
		UpdatedAt:         timestamp(p.UpdatedAt),
		Checks:            rollupToProto(p.Checks),
		State:             enumOf[v1.PullRequestState](v1.PullRequestState_value, "PULL_REQUEST_STATE_", string(p.State)),
		CreatedAt:         timestamp(p.CreatedAt),
		MergedAt:          timestamp(p.MergedAt),
		Additions:         int32(p.Additions),
		Deletions:         int32(p.Deletions),
		ChangedFiles:      int32(p.ChangedFiles),
		CommentCount:      int32(p.Comments),
		ReviewCount:       int32(p.Reviews),
		ReviewRequests:    p.ReviewRequests,
		Partial:           p.Partial,
		NodeId:            p.ID,
		Revision:          float64(p.Revision),
		Status:            wordEnumOf[v1.PullRequestStatus](v1.PullRequestStatus_value, "PULL_REQUEST_STATUS_", p.Status),
	}
	for _, n := range p.Needs {
		out.Needs = append(out.Needs, &v1.PullRequestNeed{
			Kind:        wordEnumOf[v1.PullRequestNeedKind](v1.PullRequestNeedKind_value, "PULL_REQUEST_NEED_KIND_", n.Kind),
			Reason:      wordEnumOf[v1.ReviewReason](v1.ReviewReason_value, "REVIEW_REASON_", n.Reason),
			PushedSince: n.PushedSince})
	}
	if p.LatestReviewsTotal != nil {
		out.LatestReviewsTotal = new(int32(*p.LatestReviewsTotal))
	}
	if p.ReviewRequestsTotal != nil {
		out.ReviewRequestsTotal = new(int32(*p.ReviewRequestsTotal))
	}
	for _, r := range p.LatestReviews {
		out.LatestReviews = append(out.LatestReviews, &v1.PullRequestReview{
			Author:      r.Author,
			State:       enumOf[v1.PullRequestReviewState](v1.PullRequestReviewState_value, "PULL_REQUEST_REVIEW_STATE_", r.State),
			SubmittedAt: timestamp(r.SubmittedAt),
			CommitSha:   r.CommitSHA,
		})
	}
	return out
}

func rollupToProto(r gh.CheckRollup) *v1.CheckRollup {
	return &v1.CheckRollup{
		State:   enumOf[v1.CheckRollupState](v1.CheckRollupState_value, "CHECK_ROLLUP_STATE_", string(r.State)),
		Total:   int32(r.Total),
		Passed:  int32(r.Passed),
		Failed:  int32(r.Failed),
		Pending: int32(r.Pending),
		Skipped: int32(r.Skipped),
	}
}

func checkRunsToProto(runs []gh.CheckRun) []*v1.CheckRun {
	out := make([]*v1.CheckRun, 0, len(runs))
	for _, r := range runs {
		out = append(out, &v1.CheckRun{
			Id:            r.ID,
			CheckRunId:    r.CheckRunID,
			WorkflowRunId: r.WorkflowRunID,
			Name:          r.Name,
			Workflow:      r.Workflow,
			App:           r.App,
			Status:        enumOf[v1.CheckStatus](v1.CheckStatus_value, "CHECK_STATUS_", string(r.Status)),
			Conclusion:    enumOf[v1.CheckConclusion](v1.CheckConclusion_value, "CHECK_CONCLUSION_", string(r.Conclusion)),
			Url:           r.URL,
			Description:   r.Description,
			StartedAt:     timestamp(r.StartedAt),
			CompletedAt:   timestamp(r.CompletedAt),
		})
	}
	return out
}
