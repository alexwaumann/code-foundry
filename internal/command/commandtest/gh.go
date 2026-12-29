package commandtest

import (
	"context"
	"strconv"

	"connectrpc.com/connect"
	"google.golang.org/protobuf/proto"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/command"
)

// Gh is a fake command.GhBackend. Every call records its request. Err, when set, is
// returned instead of a response. Detail is GetPullRequestDetail's answer (default: a
// pull request titled "t"); Merge is MergePullRequest's (default: see
// MergePullRequest).
type Gh struct {
	Calls
	Err    error
	Detail *v1.PullRequestDetail
	Merge  *command.MergePullRequestResult
	// Draft and AutoMerge are SetPullRequestDraft's and SetPullRequestAutoMerge's
	// answers (defaults: see those).
	Draft     *command.SetPullRequestDraftResult
	AutoMerge *command.SetPullRequestAutoMergeResult
	// AutoMergeErr is SetPullRequestAutoMerge's refusal alone (GitHub's clean status).
	AutoMergeErr error
	// Titles are PullRequestTitle's answers by "owner/name#123".
	Titles map[string]string
}

var _ command.GhBackend = (*Gh)(nil)

// GetBranchesPullRequests implements command.GhBackend: each branch with no pull requests, in the
// order asked.
func (f *Gh) GetBranchesPullRequests(_ context.Context, r *connect.Request[v1.GetBranchesPullRequestsRequest]) (*connect.Response[v1.GetBranchesPullRequestsResponse], error) {
	f.record(r.Msg)
	if f.Err != nil {
		return nil, f.Err
	}
	out := &v1.GetBranchesPullRequestsResponse{}
	for _, b := range r.Msg.GetBranches() {
		out.Entries = append(out.Entries, &v1.BranchPullRequestsEntry{RepoSlug: b.GetRepoSlug(), HeadRef: b.GetHeadRef()})
	}
	return connect.NewResponse(out), nil
}

// GetPullRequestDetail implements command.GhBackend.
func (f *Gh) GetPullRequestDetail(_ context.Context, r *connect.Request[v1.GetPullRequestDetailRequest]) (*connect.Response[v1.GetPullRequestDetailResponse], error) {
	f.record(r.Msg)
	if f.Err != nil {
		return nil, f.Err
	}
	d := &v1.PullRequestDetail{PullRequest: &v1.PullRequest{Number: r.Msg.GetNumber(), Title: "t"}}
	if f.Detail != nil {
		d = proto.CloneOf(f.Detail)
	}
	return connect.NewResponse(&v1.GetPullRequestDetailResponse{Detail: d}), nil
}

// SetReviewRequest implements command.GhBackend. It answers with the login as the only
// pending request when requested, none otherwise.
func (f *Gh) SetReviewRequest(_ context.Context, p command.SetReviewRequestParams) ([]string, error) {
	f.record(p)
	if f.Err != nil {
		return nil, f.Err
	}
	var res []string
	if p.Requested {
		res = []string{p.Login}
	}
	return res, nil
}

// RevertPullRequest is a call of Gh.RevertPullRequest.
type RevertPullRequest struct {
	RepoSlug string
	Number   int
}

// RevertPullRequest implements command.GhBackend.
func (f *Gh) RevertPullRequest(_ context.Context, repoSlug string, number int) (*command.RevertPullRequestResult, error) {
	f.record(RevertPullRequest{repoSlug, number})
	if f.Err != nil {
		return nil, f.Err
	}
	return &command.RevertPullRequestResult{Number: 99, URL: "https://github.com/o/r/pull/99"}, nil
}

// PullRequestTitle implements command.GhBackend: Titles' entry.
func (f *Gh) PullRequestTitle(repoSlug string, number int) string {
	return f.Titles[repoSlug+"#"+strconv.Itoa(number)]
}

// MergePullRequest implements command.GhBackend: merged, sha "5e1f00d…", and the
// daemon's message for the request (Merge, when set, replaces the answer).
func (f *Gh) MergePullRequest(_ context.Context, p command.MergePullRequestParams) (*command.MergePullRequestResult, error) {
	f.record(p)
	if f.Err != nil {
		return nil, f.Err
	}
	if f.Merge != nil {
		res := *f.Merge
		return &res, nil
	}
	res := &command.MergePullRequestResult{Merged: true, SHA: "5e1f00d5e1f00d5e1f00d5e1f00d5e1f00d5e1f0"}
	res.Message = "Merged #" + strconv.Itoa(p.Number) + " (5e1f00d)"
	if p.DeleteBranch {
		res.BranchDeleted = true
		res.Message += "; deleted origin/b"
	}
	return res, nil
}

// SubmitPullRequestReview implements command.GhBackend: review "PRR_1" by "octocat" in
// the event's state, of the expected head when there is one.
func (f *Gh) SubmitPullRequestReview(_ context.Context, p command.SubmitPullRequestReviewParams) (*command.SubmitPullRequestReviewResult, error) {
	f.record(p)
	if f.Err != nil {
		return nil, f.Err
	}
	state := map[v1.PullRequestReviewEvent]v1.PullRequestReviewState{
		v1.PullRequestReviewEvent_PULL_REQUEST_REVIEW_EVENT_APPROVE:         v1.PullRequestReviewState_PULL_REQUEST_REVIEW_STATE_APPROVED,
		v1.PullRequestReviewEvent_PULL_REQUEST_REVIEW_EVENT_REQUEST_CHANGES: v1.PullRequestReviewState_PULL_REQUEST_REVIEW_STATE_CHANGES_REQUESTED,
		v1.PullRequestReviewEvent_PULL_REQUEST_REVIEW_EVENT_COMMENT:         v1.PullRequestReviewState_PULL_REQUEST_REVIEW_STATE_COMMENTED,
	}[p.Event]
	return &command.SubmitPullRequestReviewResult{
		ID: "PRR_1", URL: "https://github.com/o/r/pull/" + strconv.Itoa(p.Number) + "#pullrequestreview-1",
		State: state, Author: "octocat", CommitSHA: p.ExpectedHeadSHA,
	}, nil
}

// AddPullRequestComment is a call of Gh.AddPullRequestComment.
type AddPullRequestComment struct {
	RepoSlug string
	Number   int
	Body     string
}

// AddPullRequestComment implements command.GhBackend: comment "IC_1".
func (f *Gh) AddPullRequestComment(_ context.Context, repoSlug string, number int, body string) (*command.AddPullRequestCommentResult, error) {
	f.record(AddPullRequestComment{repoSlug, number, body})
	if f.Err != nil {
		return nil, f.Err
	}
	return &command.AddPullRequestCommentResult{
		ID: "IC_1", URL: "https://github.com/o/r/pull/" + strconv.Itoa(number) + "#issuecomment-1",
	}, nil
}

// SetPullRequestDraft is a call of Gh.SetPullRequestDraft.
type SetPullRequestDraft struct {
	RepoSlug string
	Number   int
	Draft    bool
}

// SetPullRequestDraft implements command.GhBackend: the requested state and the
// daemon's message for it (Draft, when set, replaces the answer).
func (f *Gh) SetPullRequestDraft(_ context.Context, repoSlug string, number int, draft bool) (*command.SetPullRequestDraftResult, error) {
	f.record(SetPullRequestDraft{repoSlug, number, draft})
	if f.Err != nil {
		return nil, f.Err
	}
	if f.Draft != nil {
		res := *f.Draft
		return &res, nil
	}
	msg := "Marked #" + strconv.Itoa(number) + " ready for review"
	if draft {
		msg = "Converted #" + strconv.Itoa(number) + " to a draft"
	}
	return &command.SetPullRequestDraftResult{Draft: draft, Message: msg}, nil
}

// SetPullRequestCheckbox implements command.GhBackend: a change and a message for it.
func (f *Gh) SetPullRequestCheckbox(_ context.Context, p command.SetPullRequestCheckboxParams) (*command.SetPullRequestCheckboxResult, error) {
	f.record(p)
	if f.Err != nil {
		return nil, f.Err
	}
	return &command.SetPullRequestCheckboxResult{
		Changed: true, Message: "Changed task " + strconv.Itoa(p.Index+1) + " on #" + strconv.Itoa(p.Number),
	}, nil
}

// SetPullRequestAutoMerge implements command.GhBackend: the requested state and a
// message for it (AutoMerge, when set, replaces the answer).
func (f *Gh) SetPullRequestAutoMerge(_ context.Context, p command.SetPullRequestAutoMergeParams) (*command.SetPullRequestAutoMergeResult, error) {
	f.record(p)
	if f.Err != nil {
		return nil, f.Err
	}
	if f.AutoMergeErr != nil {
		return nil, f.AutoMergeErr
	}
	if f.AutoMerge != nil {
		res := *f.AutoMerge
		return &res, nil
	}
	n := strconv.Itoa(p.Number)
	if !p.Enabled {
		return &command.SetPullRequestAutoMergeResult{Message: "Auto-merge off for #" + n}, nil
	}
	return &command.SetPullRequestAutoMergeResult{Enabled: true, Method: p.Method, Message: "Auto-merge on for #" + n}, nil
}

// SetPullRequestClosed is a call of Gh.SetPullRequestClosed.
type SetPullRequestClosed struct {
	RepoSlug string
	Number   int
	Closed   bool
}

// SetPullRequestClosed implements command.GhBackend: the requested state and the
// daemon's message for it.
func (f *Gh) SetPullRequestClosed(_ context.Context, repoSlug string, number int, closed bool) (*command.SetPullRequestClosedResult, error) {
	f.record(SetPullRequestClosed{repoSlug, number, closed})
	if f.Err != nil {
		return nil, f.Err
	}
	n := strconv.Itoa(number)
	if closed {
		return &command.SetPullRequestClosedResult{State: v1.PullRequestState_PULL_REQUEST_STATE_CLOSED, Message: "Closed #" + n}, nil
	}
	return &command.SetPullRequestClosedResult{State: v1.PullRequestState_PULL_REQUEST_STATE_OPEN, Message: "Reopened #" + n}, nil
}
