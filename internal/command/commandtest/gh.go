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
	Merge  *v1.MergePullRequestResponse
	// Draft and AutoMerge are SetPullRequestDraft's and SetPullRequestAutoMerge's
	// answers (defaults: see those).
	Draft     *v1.SetPullRequestDraftResponse
	AutoMerge *v1.SetPullRequestAutoMergeResponse
}

var _ command.GhBackend = (*Gh)(nil)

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
func (f *Gh) SetReviewRequest(_ context.Context, r *connect.Request[v1.SetReviewRequestRequest]) (*connect.Response[v1.SetReviewRequestResponse], error) {
	f.record(r.Msg)
	if f.Err != nil {
		return nil, f.Err
	}
	res := &v1.SetReviewRequestResponse{}
	if r.Msg.GetRequested() {
		res.Requested = []string{r.Msg.GetLogin()}
	}
	return connect.NewResponse(res), nil
}

// RevertPullRequest implements command.GhBackend.
func (f *Gh) RevertPullRequest(_ context.Context, r *connect.Request[v1.RevertPullRequestRequest]) (*connect.Response[v1.RevertPullRequestResponse], error) {
	f.record(r.Msg)
	if f.Err != nil {
		return nil, f.Err
	}
	return connect.NewResponse(&v1.RevertPullRequestResponse{Number: 99, Url: "https://github.com/o/r/pull/99"}), nil
}

// MergePullRequest implements command.GhBackend: merged, sha "5e1f00d…", and the
// daemon's message for the request (Merge, when set, replaces the answer).
func (f *Gh) MergePullRequest(_ context.Context, r *connect.Request[v1.MergePullRequestRequest]) (*connect.Response[v1.MergePullRequestResponse], error) {
	f.record(r.Msg)
	if f.Err != nil {
		return nil, f.Err
	}
	if f.Merge != nil {
		return connect.NewResponse(proto.CloneOf(f.Merge)), nil
	}
	res := &v1.MergePullRequestResponse{Merged: true, Sha: "5e1f00d5e1f00d5e1f00d5e1f00d5e1f00d5e1f0"}
	res.Message = "Merged #" + strconv.Itoa(int(r.Msg.GetNumber())) + " (5e1f00d)"
	if r.Msg.GetDeleteBranch() {
		res.BranchDeleted = true
		res.Message += "; deleted origin/b"
	}
	return connect.NewResponse(res), nil
}

// SubmitPullRequestReview implements command.GhBackend: review "PRR_1" by "octocat" in
// the event's state, of the expected head when there is one.
func (f *Gh) SubmitPullRequestReview(_ context.Context, r *connect.Request[v1.SubmitPullRequestReviewRequest]) (*connect.Response[v1.SubmitPullRequestReviewResponse], error) {
	f.record(r.Msg)
	if f.Err != nil {
		return nil, f.Err
	}
	state := map[v1.PullRequestReviewEvent]v1.PullRequestReviewState{
		v1.PullRequestReviewEvent_PULL_REQUEST_REVIEW_EVENT_APPROVE:         v1.PullRequestReviewState_PULL_REQUEST_REVIEW_STATE_APPROVED,
		v1.PullRequestReviewEvent_PULL_REQUEST_REVIEW_EVENT_REQUEST_CHANGES: v1.PullRequestReviewState_PULL_REQUEST_REVIEW_STATE_CHANGES_REQUESTED,
		v1.PullRequestReviewEvent_PULL_REQUEST_REVIEW_EVENT_COMMENT:         v1.PullRequestReviewState_PULL_REQUEST_REVIEW_STATE_COMMENTED,
	}[r.Msg.GetEvent()]
	return connect.NewResponse(&v1.SubmitPullRequestReviewResponse{
		Id: "PRR_1", Url: "https://github.com/o/r/pull/" + strconv.Itoa(int(r.Msg.GetNumber())) + "#pullrequestreview-1",
		State: state, Author: "octocat", CommitSha: r.Msg.GetExpectedHeadSha(),
	}), nil
}

// AddPullRequestComment implements command.GhBackend: comment "IC_1".
func (f *Gh) AddPullRequestComment(_ context.Context, r *connect.Request[v1.AddPullRequestCommentRequest]) (*connect.Response[v1.AddPullRequestCommentResponse], error) {
	f.record(r.Msg)
	if f.Err != nil {
		return nil, f.Err
	}
	return connect.NewResponse(&v1.AddPullRequestCommentResponse{
		Id: "IC_1", Url: "https://github.com/o/r/pull/" + strconv.Itoa(int(r.Msg.GetNumber())) + "#issuecomment-1",
	}), nil
}

// SetPullRequestDraft implements command.GhBackend: the requested state and the
// daemon's message for it (Draft, when set, replaces the answer).
func (f *Gh) SetPullRequestDraft(_ context.Context, r *connect.Request[v1.SetPullRequestDraftRequest]) (*connect.Response[v1.SetPullRequestDraftResponse], error) {
	f.record(r.Msg)
	if f.Err != nil {
		return nil, f.Err
	}
	if f.Draft != nil {
		return connect.NewResponse(proto.CloneOf(f.Draft)), nil
	}
	msg := "Marked #" + strconv.Itoa(int(r.Msg.GetNumber())) + " ready for review"
	if r.Msg.GetDraft() {
		msg = "Converted #" + strconv.Itoa(int(r.Msg.GetNumber())) + " to a draft"
	}
	return connect.NewResponse(&v1.SetPullRequestDraftResponse{Draft: r.Msg.GetDraft(), Message: msg}), nil
}

// SetPullRequestCheckbox implements command.GhBackend: a change and a message for it.
func (f *Gh) SetPullRequestCheckbox(_ context.Context, r *connect.Request[v1.SetPullRequestCheckboxRequest]) (*connect.Response[v1.SetPullRequestCheckboxResponse], error) {
	f.record(r.Msg)
	if f.Err != nil {
		return nil, f.Err
	}
	return connect.NewResponse(&v1.SetPullRequestCheckboxResponse{
		Changed: true, Message: "Changed task " + strconv.Itoa(int(r.Msg.GetIndex())+1) + " on #" + strconv.Itoa(int(r.Msg.GetNumber())),
	}), nil
}

// SetPullRequestAutoMerge implements command.GhBackend: the requested state and a
// message for it (AutoMerge, when set, replaces the answer).
func (f *Gh) SetPullRequestAutoMerge(_ context.Context, r *connect.Request[v1.SetPullRequestAutoMergeRequest]) (*connect.Response[v1.SetPullRequestAutoMergeResponse], error) {
	f.record(r.Msg)
	if f.Err != nil {
		return nil, f.Err
	}
	if f.AutoMerge != nil {
		return connect.NewResponse(proto.CloneOf(f.AutoMerge)), nil
	}
	n := strconv.Itoa(int(r.Msg.GetNumber()))
	if !r.Msg.GetEnabled() {
		return connect.NewResponse(&v1.SetPullRequestAutoMergeResponse{Message: "Auto-merge off for #" + n}), nil
	}
	return connect.NewResponse(&v1.SetPullRequestAutoMergeResponse{Enabled: true, Method: r.Msg.GetMethod(), Message: "Auto-merge on for #" + n}), nil
}

// SetPullRequestClosed implements command.GhBackend: the requested state and the
// daemon's message for it.
func (f *Gh) SetPullRequestClosed(_ context.Context, r *connect.Request[v1.SetPullRequestClosedRequest]) (*connect.Response[v1.SetPullRequestClosedResponse], error) {
	f.record(r.Msg)
	if f.Err != nil {
		return nil, f.Err
	}
	n := strconv.Itoa(int(r.Msg.GetNumber()))
	if r.Msg.GetClosed() {
		return connect.NewResponse(&v1.SetPullRequestClosedResponse{State: v1.PullRequestState_PULL_REQUEST_STATE_CLOSED, Message: "Closed #" + n}), nil
	}
	return connect.NewResponse(&v1.SetPullRequestClosedResponse{State: v1.PullRequestState_PULL_REQUEST_STATE_OPEN, Message: "Reopened #" + n}), nil
}
