package api

import (
	"context"
	"slices"
	"strings"
	"testing"
	"time"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/command/commandtest"
	"github.com/alexwaumann/code-foundry/internal/store/gh"
)

func TestGhSubmitPullRequestReview(t *testing.T) {
	ctx := context.Background()
	at := time.Date(2026, 10, 15, 12, 0, 0, 0, time.UTC)
	const (
		approve = v1.PullRequestReviewEvent_PULL_REQUEST_REVIEW_EVENT_APPROVE
		changes = v1.PullRequestReviewEvent_PULL_REQUEST_REVIEW_EVENT_REQUEST_CHANGES
		comment = v1.PullRequestReviewEvent_PULL_REQUEST_REVIEW_EVENT_COMMENT
	)
	head := strings.Repeat("a", 40)
	tests := []struct {
		name    string
		req     command.SubmitPullRequestReviewParams
		storeEr error
		code    connect.Code
		errHas  string
		want    *command.SubmitPullRequestReviewResult
		wantRec string // what the store was asked; "" for nothing
	}{
		{name: "approve without a body", req: command.SubmitPullRequestReviewParams{RepoSlug: "O/R", Number: 8, Event: approve},
			want: &command.SubmitPullRequestReviewResult{ID: "PRR_8_0", URL: "https://github.com/o/r/pull/8#pullrequestreview-0",
				State: v1.PullRequestReviewState_PULL_REQUEST_REVIEW_STATE_APPROVED, Author: "octocat", SubmittedAt: at, CommitSHA: head},
			wantRec: "review-submit o/r#8 APPROVE "},
		{name: "of the commit shown", req: command.SubmitPullRequestReviewParams{RepoSlug: "o/r", Number: 9, Event: approve, ExpectedHeadSHA: head},
			want: &command.SubmitPullRequestReviewResult{ID: "PRR_9_0", URL: "https://github.com/o/r/pull/9#pullrequestreview-0",
				State: v1.PullRequestReviewState_PULL_REQUEST_REVIEW_STATE_APPROVED, Author: "octocat", SubmittedAt: at, CommitSHA: head},
			wantRec: "review-submit o/r#9 APPROVE  @" + head},
		{name: "new commits since: failed precondition", req: command.SubmitPullRequestReviewParams{RepoSlug: "o/r", Number: 9, Event: approve, ExpectedHeadSHA: strings.Repeat("c", 40)},
			code: connect.CodeFailedPrecondition, errHas: "#9 has new commits", wantRec: "review-submit o/r#9 APPROVE  @" + strings.Repeat("c", 40)},
		{name: "request changes", req: command.SubmitPullRequestReviewParams{RepoSlug: "o/r", Number: 8, Event: changes, Body: " fix x "},
			want: &command.SubmitPullRequestReviewResult{ID: "PRR_8_0", URL: "https://github.com/o/r/pull/8#pullrequestreview-0",
				State: v1.PullRequestReviewState_PULL_REQUEST_REVIEW_STATE_CHANGES_REQUESTED, Author: "octocat", SubmittedAt: at, CommitSHA: head},
			wantRec: "review-submit o/r#8 REQUEST_CHANGES fix x"},
		{name: "comment on one's own", req: command.SubmitPullRequestReviewParams{RepoSlug: "o/r", Number: 7, Event: comment, Body: "note"},
			want: &command.SubmitPullRequestReviewResult{ID: "PRR_7_2", URL: "https://github.com/o/r/pull/7#pullrequestreview-2",
				State: v1.PullRequestReviewState_PULL_REQUEST_REVIEW_STATE_COMMENTED, Author: "octocat", SubmittedAt: at, CommitSHA: "abc"},
			wantRec: "review-submit o/r#7 COMMENT note"},
		{name: "approving one's own: failed precondition with GitHub's message", req: command.SubmitPullRequestReviewParams{RepoSlug: "o/r", Number: 7, Event: approve},
			code: connect.CodeFailedPrecondition, errHas: "Can not approve your own pull request", wantRec: "review-submit o/r#7 APPROVE "},
		{name: "no event: invalid argument, store not asked", req: command.SubmitPullRequestReviewParams{RepoSlug: "o/r", Number: 8, Body: "x"},
			code: connect.CodeInvalidArgument},
		{name: "comment without a body: invalid argument", req: command.SubmitPullRequestReviewParams{RepoSlug: "o/r", Number: 8, Event: comment, Body: "  "},
			code: connect.CodeInvalidArgument},
		{name: "request changes without a body: invalid argument", req: command.SubmitPullRequestReviewParams{RepoSlug: "o/r", Number: 8, Event: changes},
			code: connect.CodeInvalidArgument},
		{name: "too long: invalid argument", req: command.SubmitPullRequestReviewParams{RepoSlug: "o/r", Number: 8, Event: approve, Body: strings.Repeat("x", gh.MaxCommentChars+1)},
			code: connect.CodeInvalidArgument},
		{name: "unknown pull request", req: command.SubmitPullRequestReviewParams{RepoSlug: "o/r", Number: 10, Event: approve},
			code: connect.CodeNotFound, wantRec: "review-submit o/r#10 APPROVE "},
		{name: "bad slug", req: command.SubmitPullRequestReviewParams{RepoSlug: "x", Number: 8, Event: approve}, code: connect.CodeInvalidArgument},
		{name: "no write access is permission denied", req: command.SubmitPullRequestReviewParams{RepoSlug: "o/r", Number: 8, Event: approve},
			storeEr: gh.ErrPermissionDenied, code: connect.CodePermissionDenied, wantRec: "review-submit o/r#8 APPROVE "},
		{name: "rate limited", req: command.SubmitPullRequestReviewParams{RepoSlug: "o/r", Number: 8, Event: approve},
			storeEr: gh.ErrRateLimited, code: connect.CodeResourceExhausted, wantRec: "review-submit o/r#8 APPROVE "},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			store, h, _, b := newGhTestBus(t)
			store.SetViewer(gh.ViewerState{Authenticated: true, Viewer: &gh.Viewer{Login: "octocat"}})
			store.SetFullPullRequest("o/r", detailFixture(time.Time{})) // #7 by octocat, two comments
			store.SetFullPullRequest("o/r", gh.FullPullRequest{PullRequest: gh.PullRequest{ID: "PR_8", Number: 8, Author: "kim", State: gh.PullRequestOpen, HeadSHA: head}})
			store.SetFullPullRequest("o/r", gh.FullPullRequest{PullRequest: gh.PullRequest{ID: "PR_9", Number: 9, Author: "kim", State: gh.PullRequestOpen, HeadSHA: head}})
			store.SetError(tt.storeEr)
			stream := ghEvents(t, ctx, store, b)
			res, err := h.SubmitPullRequestReview(ctx, tt.req)
			if rec := reviewCalls(store.Calls()); tt.wantRec == "" && len(rec) != 0 || tt.wantRec != "" && !slices.Equal(rec, []string{tt.wantRec}) {
				t.Errorf("store calls = %q, want %q", rec, tt.wantRec)
			}
			if tt.code != 0 {
				if connect.CodeOf(err) != tt.code || !strings.Contains(err.Error(), tt.errHas) {
					t.Errorf("err = %v, want %v containing %q", err, tt.code, tt.errHas)
				}
				return
			}
			if err != nil {
				t.Fatal(err)
			}
			if !commandtest.Equal(res, tt.want) {
				t.Errorf("got %v, want %v", res, tt.want)
			}
			waitDetailEvent(t, stream, int32(tt.req.Number))
		})
	}
}

func TestGhAddPullRequestComment(t *testing.T) {
	ctx := context.Background()
	at := time.Date(2026, 10, 15, 12, 0, 0, 0, time.UTC)
	tests := []struct {
		name    string
		req     commandtest.AddPullRequestComment
		code    connect.Code
		want    *command.AddPullRequestCommentResult
		wantRec string
	}{
		{name: "posted, trimmed", req: commandtest.AddPullRequestComment{RepoSlug: "O/R", Number: 7, Body: "\n thanks \n"},
			want:    &command.AddPullRequestCommentResult{ID: "IC_7_2", URL: "https://github.com/o/r/pull/7#issuecomment-2", CreatedAt: at},
			wantRec: "comment o/r#7 thanks"},
		{name: "empty body: invalid argument, store not asked", req: commandtest.AddPullRequestComment{RepoSlug: "o/r", Number: 7, Body: " "},
			code: connect.CodeInvalidArgument},
		{name: "too long: invalid argument", req: commandtest.AddPullRequestComment{RepoSlug: "o/r", Number: 7, Body: strings.Repeat("é", gh.MaxCommentChars+1)},
			code: connect.CodeInvalidArgument},
		{name: "unknown pull request", req: commandtest.AddPullRequestComment{RepoSlug: "o/r", Number: 10, Body: "x"},
			code: connect.CodeNotFound, wantRec: "comment o/r#10 x"},
		{name: "bad number", req: commandtest.AddPullRequestComment{RepoSlug: "o/r", Number: 0, Body: "x"}, code: connect.CodeInvalidArgument},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			store, h, client, b := newGhTestBus(t)
			store.SetFullPullRequest("o/r", detailFixture(time.Time{}))
			stream := ghEvents(t, ctx, store, b)
			res, err := h.AddPullRequestComment(ctx, tt.req.RepoSlug, tt.req.Number, tt.req.Body)
			if rec := reviewCalls(store.Calls()); tt.wantRec == "" && len(rec) != 0 || tt.wantRec != "" && !slices.Equal(rec, []string{tt.wantRec}) {
				t.Errorf("store calls = %q, want %q", rec, tt.wantRec)
			}
			if tt.code != 0 {
				if connect.CodeOf(err) != tt.code {
					t.Errorf("err = %v, want %v", err, tt.code)
				}
				return
			}
			if err != nil {
				t.Fatal(err)
			}
			if !commandtest.Equal(res, tt.want) {
				t.Errorf("got %v, want %v", res, tt.want)
			}
			waitDetailEvent(t, stream, int32(tt.req.Number))
			// The comment is in the detail clients re-read.
			d, err := client.GetPullRequestDetail(ctx, connect.NewRequest(&v1.GetPullRequestDetailRequest{RepoSlug: "o/r", Number: 7}))
			if err != nil {
				t.Fatal(err)
			}
			if cs := d.Msg.GetDetail().GetComments(); len(cs) != 3 || cs[2].GetBody() != "thanks" ||
				cs[2].GetKind() != v1.PullRequestCommentKind_PULL_REQUEST_COMMENT_KIND_ISSUE_COMMENT {
				t.Errorf("comments after = %v", cs)
			}
		})
	}
}

// reviewCalls keeps the fake store's review and comment calls.
func reviewCalls(calls []string) []string {
	var out []string
	for _, c := range calls {
		if strings.HasPrefix(c, "review-submit ") || strings.HasPrefix(c, "comment ") {
			out = append(out, c)
		}
	}
	return out
}

// waitDetailEvent reads the gh events until pull_request_detail_updated for o/r#n.
func waitDetailEvent(t *testing.T, stream *sourceStream[*v1.GhEvent], n int32) {
	t.Helper()
	for stream.Receive() {
		if ev := stream.Msg().GetPullRequestDetailUpdated(); ev != nil && ev.GetNumber() == n {
			if ev.GetRepoSlug() != "o/r" {
				t.Errorf("event = %v", ev)
			}
			return
		}
	}
	t.Errorf("no detail event for #%d: %v", n, stream.Err())
}
