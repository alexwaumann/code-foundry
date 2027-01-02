package gh

import (
	"context"
	"errors"
	"fmt"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/alexwaumann/code-foundry/internal/bus"
)

// reviewWorld is the fake GitHub for reviews and comments: on o/r, #1 open by kim, #2
// open by the viewer (octocat), #3 merged by kim.
func reviewWorld(t *testing.T) (*fakeGitHub, *fakeRunner, *Store, *bus.Subscription[PullRequestDetailUpdated]) {
	t.Helper()
	g, r, s, _, events := reviewWorldClock(t)
	return g, r, s, events
}

// reviewWorldClock is reviewWorld with the store's clock.
func reviewWorldClock(t *testing.T) (*fakeGitHub, *fakeRunner, *Store, *testClock, *bus.Subscription[PullRequestDetailUpdated]) {
	t.Helper()
	g := newFakeGitHub()
	t0 := time.Date(2026, 10, 15, 9, 0, 0, 0, time.UTC)
	g.setRepo("o/r", &fakeRepo{branch: "main", sha: "m1"})
	theirs := fakePR("PR_1", "o/r", 1, t0)
	theirs.Author = "kim"
	g.addPR(theirs)
	g.addPR(fakePR("PR_2", "o/r", 2, t0))
	merged := fakePR("PR_3", "o/r", 3, t0)
	merged.Author, merged.State, merged.MergedAt = "kim", PullRequestMerged, t0
	g.addPR(merged)
	r := (&fakeRunner{}).serve(g)
	b := bus.New()
	events := bus.Subscribe[PullRequestDetailUpdated](b, 64)
	clk := &testClock{}
	opts := testOptions(openTestDB(t), r, b)
	opts.Now = clk.now
	return g, r, startStore(t, opts), clk, events
}

func TestNormalizeReview(t *testing.T) {
	long := strings.Repeat("x", MaxCommentChars)
	tests := []struct {
		name  string
		in    ReviewSubmission
		want  string // the trimmed body
		error bool
	}{
		{name: "approve without a body", in: ReviewSubmission{Event: ReviewEventApprove}},
		{name: "approve, blank body", in: ReviewSubmission{Event: ReviewEventApprove, Body: " \n\t "}},
		{name: "approve with a body, trimmed", in: ReviewSubmission{Event: ReviewEventApprove, Body: "  lgtm\n"}, want: "lgtm"},
		{name: "request changes needs a body", in: ReviewSubmission{Event: ReviewEventRequestChanges, Body: "  "}, error: true},
		{name: "request changes", in: ReviewSubmission{Event: ReviewEventRequestChanges, Body: "fix x"}, want: "fix x"},
		{name: "comment needs a body", in: ReviewSubmission{Event: ReviewEventComment}, error: true},
		{name: "comment at the limit", in: ReviewSubmission{Event: ReviewEventComment, Body: " " + long + " "}, want: long},
		{name: "comment over the limit", in: ReviewSubmission{Event: ReviewEventComment, Body: long + "y"}, error: true},
		{name: "approve over the limit", in: ReviewSubmission{Event: ReviewEventApprove, Body: long + "é"}, error: true},
		{name: "the limit is characters, not bytes", in: ReviewSubmission{Event: ReviewEventComment, Body: strings.Repeat("é", MaxCommentChars)},
			want: strings.Repeat("é", MaxCommentChars)},
		{name: "no event", in: ReviewSubmission{Body: "x"}, error: true},
		{name: "dismiss is not an event here", in: ReviewSubmission{Event: "DISMISS", Body: "x"}, error: true},
		{name: "lower case event", in: ReviewSubmission{Event: "approve"}, error: true},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			got, err := NormalizeReview(tt.in)
			if tt.error {
				if !errors.Is(err, ErrInvalidArgument) {
					t.Errorf("err = %v, want invalid argument", err)
				}
				return
			}
			if err != nil || got.Body != tt.want || got.Event != tt.in.Event {
				t.Errorf("got %+v, %v; want body %q", got, err, tt.want)
			}
		})
	}
}

func TestNormalizeComment(t *testing.T) {
	for _, tt := range []struct {
		in, want string
		error    bool
	}{
		{in: "  hello\n", want: "hello"},
		{in: "", error: true},
		{in: "\n \t", error: true},
		{in: strings.Repeat("é", MaxCommentChars), want: strings.Repeat("é", MaxCommentChars)}, // characters, not bytes
		{in: strings.Repeat("🙂", MaxCommentChars-1) + "x", want: strings.Repeat("🙂", MaxCommentChars-1) + "x"},
		{in: strings.Repeat("é", MaxCommentChars) + "x", error: true},
	} {
		got, err := NormalizeComment(tt.in)
		if tt.error != (err != nil) || got != tt.want || (err != nil && !errors.Is(err, ErrInvalidArgument)) {
			t.Errorf("NormalizeComment(%.20q) = %.20q, %v", tt.in, got, err)
		}
	}
}

func TestDecodeReview(t *testing.T) {
	got, err := decodeReview(fixtureData(t, "add_pull_request_review_synthetic.json"))
	want := SubmittedReview{ID: "PRR_kwDOVAtW7M7Bm4Qz", URL: "https://github.com/alexwaumann/code-foundry/pull/120#pullrequestreview-3245901875",
		State: "CHANGES_REQUESTED", Author: "kim", CommitSHA: "5eb1d0a142000000000000000000000000000000", SubmittedAt: time.Date(2026, 10, 15, 9, 41, 7, 0, time.UTC)}
	if err != nil || got != want {
		t.Errorf("fixture: %+v, %v; want %+v", got, err, want)
	}
	for _, tt := range []struct {
		name, data string
		want       SubmittedReview
		err        string
	}{
		{name: "deleted author", data: `{"addPullRequestReview":{"pullRequestReview":{"id":"PRR_1","url":"u","state":"APPROVED","submittedAt":"2026-10-15T09:00:00Z","author":null}}}`,
			want: SubmittedReview{ID: "PRR_1", URL: "u", State: "APPROVED", SubmittedAt: time.Date(2026, 10, 15, 9, 0, 0, 0, time.UTC)}},
		{name: "null payload", data: `{"addPullRequestReview":null}`, err: "no review"},
		{name: "null review", data: `{"addPullRequestReview":{"pullRequestReview":null}}`, err: "no review"},
		{name: "not JSON", data: `{`, err: "decode review"},
	} {
		t.Run(tt.name, func(t *testing.T) {
			got, err := decodeReview([]byte(tt.data))
			if tt.err != "" {
				if err == nil || !strings.Contains(err.Error(), tt.err) {
					t.Errorf("err = %v, want %q", err, tt.err)
				}
				return
			}
			if err != nil || got != tt.want {
				t.Errorf("got %+v, %v; want %+v", got, err, tt.want)
			}
		})
	}
}

func TestDecodeComment(t *testing.T) {
	got, err := decodeComment(fixtureData(t, "add_comment_synthetic.json"))
	want := PostedComment{ID: "IC_kwDOVAtW7M7NQ3fT", URL: "https://github.com/alexwaumann/code-foundry/pull/120#issuecomment-3406284243",
		CreatedAt: time.Date(2026, 10, 15, 9, 42, 30, 0, time.UTC)}
	if err != nil || got != want {
		t.Errorf("fixture: %+v, %v; want %+v", got, err, want)
	}
	for _, data := range []string{`{"addComment":null}`, `{"addComment":{"commentEdge":null}}`, `{"addComment":{"commentEdge":{"node":null}}}`, `[]`} {
		if _, err := decodeComment([]byte(data)); err == nil {
			t.Errorf("decodeComment(%s): want error", data)
		}
	}
}

func TestWriteRefused(t *testing.T) {
	// The captured-style refusal: GitHub's UNPROCESSABLE part next to a null payload.
	_, err := parseGraphQLResponse(httpResult{status: 200, body: fixture(t, "add_pull_request_review_own_synthetic.json")})
	var pe *PartialError
	if !errors.As(err, &pe) {
		t.Fatalf("fixture: %v, want a partial error", err)
	}
	if got := writeRefused(pe); !errors.Is(got, ErrFailedPrecondition) || got.Error() != "failed precondition: Review Can not approve your own pull request" {
		t.Errorf("fixture refusal = %v", got)
	}
	for _, tt := range []struct {
		typ  string
		want error
	}{
		{"UNPROCESSABLE", ErrFailedPrecondition},
		{"", ErrFailedPrecondition},
		{"SOMETHING_NEW", ErrFailedPrecondition},
		{"FORBIDDEN", ErrPermissionDenied},
		{"NOT_FOUND", ErrNotFound},
		{"RATE_LIMITED", ErrRateLimited},
	} {
		got := writeRefused(&PartialError{Errors: []graphQLError{{Type: tt.typ, Message: "GitHub says no"}}})
		if !errors.Is(got, tt.want) || !strings.Contains(got.Error(), "GitHub says no") {
			t.Errorf("type %q: %v, want %v", tt.typ, got, tt.want)
		}
	}
}

// The mutations declare exactly the variables the store sends.
func TestReviewQueryVariables(t *testing.T) {
	for _, tt := range []struct {
		name string
		vars map[string]any
	}{
		{queryAddPullRequestReview, map[string]any{"id": "PR_x", "event": "APPROVE", "body": nil, "commit": nil}},
		{queryAddComment, map[string]any{"id": "PR_x", "body": "hi"}},
	} {
		q, err := query(tt.name)
		if err != nil {
			t.Fatal(err)
		}
		checkDoc(t, tt.name, q, tt.vars)
	}
}

func TestSubmitPullRequestReview(t *testing.T) {
	ctx := context.Background()
	at := time.Date(2026, 10, 15, 12, 0, 0, 0, time.UTC)
	tests := []struct {
		name   string
		number int
		req    ReviewSubmission
		setup  func(g *fakeGitHub)
		// want: the result, or err (with errHas in its message).
		want   SubmittedReview
		err    error
		errHas string
		// sent: the mutation's call, when one is sent.
		sent  *fakeReviewCall
		event bool // pull_request_detail_updated sent
	}{
		{name: "approve without a body sends null", number: 1, req: ReviewSubmission{Event: ReviewEventApprove, Body: "  "},
			want: SubmittedReview{ID: "PRR_1", URL: "https://github.com/o/r/pull/1#pullrequestreview-1", CommitSHA: fmt.Sprintf("%040d", 1), State: "APPROVED", Author: "octocat", SubmittedAt: at},
			sent: &fakeReviewCall{op: "AddPullRequestReview", id: "PR_1", event: "APPROVE"}, event: true},
		{name: "request changes, body trimmed", number: 1, req: ReviewSubmission{Event: ReviewEventRequestChanges, Body: "\n please fix x \n"},
			want: SubmittedReview{ID: "PRR_1", URL: "https://github.com/o/r/pull/1#pullrequestreview-1", CommitSHA: fmt.Sprintf("%040d", 1), State: "CHANGES_REQUESTED", Author: "octocat", SubmittedAt: at},
			sent: &fakeReviewCall{op: "AddPullRequestReview", id: "PR_1", event: "REQUEST_CHANGES", body: "please fix x"}, event: true},
		{name: "a comment review on one's own pull request", number: 2, req: ReviewSubmission{Event: ReviewEventComment, Body: "note"},
			want: SubmittedReview{ID: "PRR_1", URL: "https://github.com/o/r/pull/2#pullrequestreview-1", CommitSHA: fmt.Sprintf("%040d", 2), State: "COMMENTED", Author: "octocat", SubmittedAt: at},
			sent: &fakeReviewCall{op: "AddPullRequestReview", id: "PR_2", event: "COMMENT", body: "note"}, event: true},
		{name: "a merged pull request is left to GitHub", number: 3, req: ReviewSubmission{Event: ReviewEventComment, Body: "late"},
			want: SubmittedReview{ID: "PRR_1", URL: "https://github.com/o/r/pull/3#pullrequestreview-1", CommitSHA: fmt.Sprintf("%040d", 3), State: "COMMENTED", Author: "octocat", SubmittedAt: at},
			sent: &fakeReviewCall{op: "AddPullRequestReview", id: "PR_3", event: "COMMENT", body: "late"}, event: true},
		{name: "approving one's own pull request: GitHub's refusal", number: 2, req: ReviewSubmission{Event: ReviewEventApprove},
			err: ErrFailedPrecondition, errHas: "failed precondition: Review Can not approve your own pull request",
			sent: &fakeReviewCall{op: "AddPullRequestReview", id: "PR_2", event: "APPROVE"}, event: true},
		{name: "a refusal without a type is a failed precondition", number: 1, req: ReviewSubmission{Event: ReviewEventApprove},
			setup: func(g *fakeGitHub) { g.refuseReviews("", "Pull request is locked") },
			err:   ErrFailedPrecondition, errHas: "Pull request is locked",
			sent: &fakeReviewCall{op: "AddPullRequestReview", id: "PR_1", event: "APPROVE"}, event: true},
		{name: "FORBIDDEN is permission denied", number: 1, req: ReviewSubmission{Event: ReviewEventApprove},
			setup: func(g *fakeGitHub) { g.refuseReviews("FORBIDDEN", "Resource not accessible by integration") },
			err:   ErrPermissionDenied, errHas: "Resource not accessible",
			sent: &fakeReviewCall{op: "AddPullRequestReview", id: "PR_1", event: "APPROVE"}},
		{name: "gone since it was cached: not found, detail invalidated", number: 1, req: ReviewSubmission{Event: ReviewEventApprove},
			setup: func(g *fakeGitHub) {
				g.refuseReviews("NOT_FOUND", "Could not resolve to a node with the global id of 'PR_1'")
			},
			err: ErrNotFound, errHas: "Could not resolve",
			sent: &fakeReviewCall{op: "AddPullRequestReview", id: "PR_1", event: "APPROVE"}, event: true},
		{name: "GitHub timed out: it may have been posted", number: 1, req: ReviewSubmission{Event: ReviewEventApprove},
			setup: func(g *fakeGitHub) { g.failNext("AddPullRequestReview", fmt.Errorf("%w: HTTP 502", ErrServerTimeout)) },
			err:   ErrServerTimeout, errHas: "GitHub did not confirm the review, and it may have been posted; check GitHub", event: true},
		{name: "unknown pull request: no mutation", number: 99, req: ReviewSubmission{Event: ReviewEventApprove},
			err: ErrNotFound},
		{name: "comment without a body: nothing sent", number: 1, req: ReviewSubmission{Event: ReviewEventComment, Body: " "},
			err: ErrInvalidArgument, errHas: "a body is required"},
		{name: "no event: nothing sent", number: 1, req: ReviewSubmission{Body: "x"}, err: ErrInvalidArgument},
		{name: "too long: nothing sent", number: 1, req: ReviewSubmission{Event: ReviewEventComment, Body: strings.Repeat("x", MaxCommentChars+1)},
			err: ErrInvalidArgument, errHas: "65537 characters, GitHub accepts at most 65536"},
		{name: "a short head: nothing sent", number: 1, req: ReviewSubmission{Event: ReviewEventApprove, ExpectedHeadSHA: "0000000"},
			err: ErrInvalidArgument, errHas: `expected head "0000000" is not a full commit SHA`},
		{name: "bad number", number: 0, req: ReviewSubmission{Event: ReviewEventApprove}, err: ErrInvalidArgument},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			g, _, s, events := reviewWorld(t)
			if tt.setup != nil {
				tt.setup(g)
			}
			got, err := s.SubmitPullRequestReview(ctx, "O/R", tt.number, tt.req)
			if tt.err != nil {
				if !errors.Is(err, tt.err) || !strings.Contains(err.Error(), tt.errHas) {
					t.Errorf("err = %v, want %v containing %q", err, tt.err, tt.errHas)
				}
			} else if err != nil || got != tt.want {
				t.Errorf("got %+v, %v; want %+v", got, err, tt.want)
			}
			checkReviewCalls(t, g, tt.sent)
			if n := drain(events); (n > 0) != tt.event {
				t.Errorf("detail events = %d, want any: %t", n, tt.event)
			}
		})
	}
}

func TestAddPullRequestComment(t *testing.T) {
	ctx := context.Background()
	tests := []struct {
		name   string
		number int
		body   string
		setup  func(g *fakeGitHub)
		want   PostedComment
		err    error
		errHas string
		sent   *fakeReviewCall
		event  bool
	}{
		{name: "posted, body trimmed", number: 1, body: "  thanks!\n",
			want: PostedComment{ID: "IC_1", URL: "https://github.com/o/r/pull/1#issuecomment-1", CreatedAt: time.Date(2026, 10, 15, 12, 0, 0, 0, time.UTC)},
			sent: &fakeReviewCall{op: "AddComment", id: "PR_1", body: "thanks!"}, event: true},
		{name: "on one's own merged pull request too", number: 3, body: "shipped",
			want: PostedComment{ID: "IC_1", URL: "https://github.com/o/r/pull/3#issuecomment-1", CreatedAt: time.Date(2026, 10, 15, 12, 0, 0, 0, time.UTC)},
			sent: &fakeReviewCall{op: "AddComment", id: "PR_3", body: "shipped"}, event: true},
		{name: "locked: GitHub's refusal", number: 1, body: "x",
			setup: func(g *fakeGitHub) {
				g.refuseReviews("UNPROCESSABLE", "Unable to create comment because issue is locked.")
			},
			err: ErrFailedPrecondition, errHas: "issue is locked", sent: &fakeReviewCall{op: "AddComment", id: "PR_1", body: "x"}, event: true},
		{name: "rate limited keeps its kind", number: 1, body: "x",
			setup: func(g *fakeGitHub) { g.refuseReviews("RATE_LIMITED", "was submitted too quickly") },
			err:   ErrRateLimited, sent: &fakeReviewCall{op: "AddComment", id: "PR_1", body: "x"}},
		{name: "network error: it may have been posted", number: 1, body: "x",
			setup: func(g *fakeGitHub) { g.failNext("AddComment", fmt.Errorf("%w: connection reset", ErrNetwork)) },
			err:   ErrNetwork, errHas: "GitHub did not confirm the comment, and it may have been posted", event: true},
		{name: "empty body: nothing sent", number: 1, body: "\n", err: ErrInvalidArgument},
		{name: "too long: nothing sent", number: 1, body: strings.Repeat("x", MaxCommentChars+1), err: ErrInvalidArgument},
		{name: "unknown pull request", number: 99, body: "x", err: ErrNotFound},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			g, _, s, events := reviewWorld(t)
			if tt.setup != nil {
				tt.setup(g)
			}
			got, err := s.AddPullRequestComment(ctx, "o/r", tt.number, tt.body)
			if tt.err != nil {
				if !errors.Is(err, tt.err) || !strings.Contains(err.Error(), tt.errHas) {
					t.Errorf("err = %v, want %v containing %q", err, tt.err, tt.errHas)
				}
			} else if err != nil || got != tt.want {
				t.Errorf("got %+v, %v; want %+v", got, err, tt.want)
			}
			checkReviewCalls(t, g, tt.sent)
			if n := drain(events); (n > 0) != tt.event {
				t.Errorf("detail events = %d, want any: %t", n, tt.event)
			}
		})
	}
}

// The same review or comment within writeMemoTTL returns the first's outcome instead of
// posting again; anything else posts.
func TestReviewWritesIdempotent(t *testing.T) {
	ctx := context.Background()
	type write struct {
		comment bool // AddPullRequestComment; else SubmitPullRequestReview
		number  int
		event   ReviewEvent
		body    string
	}
	send := func(s *Store, w write) (string, error) {
		if w.comment {
			c, err := s.AddPullRequestComment(ctx, "o/r", w.number, w.body)
			return c.ID, err
		}
		r, err := s.SubmitPullRequestReview(ctx, "o/r", w.number, ReviewSubmission{Event: w.event, Body: w.body})
		return r.ID, err
	}
	comment := func(n int, body string) write { return write{comment: true, number: n, body: body} }
	review := func(n int, e ReviewEvent, body string) write { return write{number: n, event: e, body: body} }
	tests := []struct {
		name   string
		first  write
		setup  func(g *fakeGitHub, clk *testClock) // between the two writes
		second write
		// mutations: how many were sent in all; same: the second answered with the
		// first's id and error.
		mutations int
		same      bool
	}{
		{name: "the same comment again", first: comment(1, "thanks"), second: comment(1, "thanks"), mutations: 1, same: true},
		{name: "the same comment, other whitespace", first: comment(1, "thanks"), second: comment(1, " thanks\n"), mutations: 1, same: true},
		{name: "the same review again", first: review(1, ReviewEventApprove, ""), second: review(1, ReviewEventApprove, " "), mutations: 1, same: true},
		{name: "another comment", first: comment(1, "thanks"), second: comment(1, "thanks!"), mutations: 2},
		{name: "the same text on another pull request", first: comment(1, "thanks"), second: comment(3, "thanks"), mutations: 2},
		{name: "the same text as another verdict", first: review(1, ReviewEventComment, "hm"), second: review(1, ReviewEventRequestChanges, "hm"), mutations: 2},
		{name: "a review and a comment with the same text", first: review(1, ReviewEventComment, "hm"), second: comment(1, "hm"), mutations: 2},
		{name: "the same comment after the window", first: comment(1, "thanks"), second: comment(1, "thanks"),
			setup: func(_ *fakeGitHub, clk *testClock) { clk.advance(writeMemoTTL + time.Second) }, mutations: 2},
		// Sent again, and refused again with the same message.
		{name: "a refusal is not remembered", first: review(2, ReviewEventApprove, ""), second: review(2, ReviewEventApprove, ""), mutations: 2, same: true},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			g, _, s, clk, _ := reviewWorldClock(t)
			id1, err1 := send(s, tt.first)
			if tt.setup != nil {
				tt.setup(g, clk)
			}
			id2, err2 := send(s, tt.second)
			if n := len(g.reviewCalls()); n != tt.mutations {
				t.Errorf("mutations = %d, want %d", n, tt.mutations)
			}
			if got := id1 == id2 && fmt.Sprint(err1) == fmt.Sprint(err2); got != tt.same {
				t.Errorf("second = %q, %v; first = %q, %v; want the same: %t", id2, err2, id1, err1, tt.same)
			}
		})
	}
}

// A review is of one commit by one person. The same words are a repeat only for the same
// commit and viewer, and a commit that is no longer the head is not reviewed at all.
func TestReviewBoundToCommit(t *testing.T) {
	ctx := context.Background()
	shown := fmt.Sprintf("%040d", 1) // fakePR's head of #1
	pushed := strings.Repeat("b", 40)
	type world struct {
		t   *testing.T
		g   *fakeGitHub
		r   *fakeRunner
		s   *Store
		ids []string
	}
	approve := func(w *world, head string) error {
		res, err := w.s.SubmitPullRequestReview(ctx, "o/r", 1, ReviewSubmission{Event: ReviewEventApprove, ExpectedHeadSHA: head})
		if err == nil {
			w.ids = append(w.ids, res.ID+" "+res.CommitSHA[:7])
		}
		return err
	}
	must := func(w *world, err error) {
		w.t.Helper()
		if err != nil {
			w.t.Fatal(err)
		}
	}
	read := func(w *world, refresh bool) FullPullRequest {
		w.t.Helper()
		d, err := w.s.FullPullRequest(ctx, "o/r", 1, refresh)
		must(w, err)
		return d
	}
	push := func(w *world) {
		w.g.edit("PR_1", func(p *PullRequest) {
			p.HeadSHA, p.UpdatedAt = pushed, p.UpdatedAt.Add(time.Minute)
		})
	}
	tests := []struct {
		name string
		run  func(w *world)
		// commits is the commit each mutation named (nil: none); ids are the answers.
		commits []any
		ids     []string
	}{
		{name: "a double click posts once", run: func(w *world) {
			must(w, approve(w, shown))
			must(w, approve(w, strings.ToUpper(shown)))
		}, commits: []any{shown}, ids: []string{"PRR_1 0000000", "PRR_1 0000000"}},
		{name: "a head the store agrees with costs no read", run: func(w *world) {
			read(w, false)
			must(w, approve(w, shown))
			if n := w.r.count("PullRequestFull"); n != 1 {
				w.t.Errorf("detail fetches = %d, want the first read's", n)
			}
		}, commits: []any{shown}, ids: []string{"PRR_1 0000000"}},
		{name: "approving again after a push", run: func(w *world) {
			must(w, approve(w, shown))
			push(w)
			read(w, true)
			must(w, approve(w, pushed))
		}, commits: []any{shown, pushed}, ids: []string{"PRR_1 0000000", "PRR_2 bbbbbbb"}},
		{name: "approving again after a push, naming no commit", run: func(w *world) {
			must(w, approve(w, ""))
			push(w)
			read(w, true)
			must(w, approve(w, ""))
		}, commits: []any{nil, nil}, ids: []string{"PRR_1 0000000", "PRR_2 bbbbbbb"}},
		{name: "naming no commit, on a push the store sees only afterwards: still one review", run: func(w *world) {
			read(w, false)
			push(w)
			must(w, approve(w, ""))
			read(w, true)
			must(w, approve(w, ""))
		}, commits: []any{nil}, ids: []string{"PRR_1 bbbbbbb", "PRR_1 bbbbbbb"}},
		{name: "a push nobody has seen leaves the review on the commit shown", run: func(w *world) {
			read(w, false)
			push(w)
			must(w, approve(w, shown))
		}, commits: []any{shown}, ids: []string{"PRR_1 0000000"}},
		{name: "a known push refuses the commit shown before it, and the new state is there", run: func(w *world) {
			push(w)
			read(w, false)
			err := approve(w, shown)
			if !errors.Is(err, ErrFailedPrecondition) || !strings.Contains(err.Error(), "#1 has new commits since it was shown (head bbbbbbb, shown 0000000), so nothing was posted; look at them before you review it") {
				w.t.Errorf("err = %v", err)
			}
			if d := read(w, false); d.PullRequest.HeadSHA != pushed || d.Refreshing {
				w.t.Errorf("detail at %s, refreshing %t", d.PullRequest.HeadSHA, d.Refreshing)
			}
		}},
		{name: "the store is the one behind: a fresh look lets it through", run: func(w *world) {
			read(w, false)
			push(w)
			must(w, approve(w, pushed))
		}, commits: []any{pushed}, ids: []string{"PRR_1 bbbbbbb"}},
		{name: "heads differ and the fresh look fails: nothing posted", run: func(w *world) {
			read(w, false)
			w.g.failNext("PullRequestFull", fmt.Errorf("%w: connection refused", ErrNetwork))
			if err := approve(w, pushed); !errors.Is(err, ErrNetwork) || !strings.Contains(err.Error(), "cannot confirm that bbbbbbb is still its head") {
				w.t.Errorf("err = %v", err)
			}
		}},
		{name: "another viewer gives their own review", run: func(w *world) {
			changed := bus.Subscribe[ViewerUpdated](w.s.opts.Bus, 8)
			signedInAs := func(login string) {
				for w.s.Snapshot().Viewer.Viewer == nil || w.s.Snapshot().Viewer.Viewer.Login != login {
					select {
					case <-changed.C():
					case <-time.After(5 * time.Second):
						w.t.Fatalf("no poll brought %s", login)
					}
				}
			}
			signedInAs("octocat")
			must(w, approve(w, shown))
			w.g.mu.Lock()
			w.g.viewer.Login = "robin"
			w.g.mu.Unlock()
			must(w, w.s.Refresh(ctx, ""))
			signedInAs("robin")
			must(w, approve(w, shown))
		}, commits: []any{shown, shown}, ids: []string{"PRR_1 0000000", "PRR_2 0000000"}},
		{name: "unconfirmed: the same commit is not sent again, the next one is", run: func(w *world) {
			w.g.failNext("AddPullRequestReview", fmt.Errorf("%w: HTTP 502", ErrServerTimeout))
			first := approve(w, shown)
			if !errors.Is(first, ErrServerTimeout) {
				w.t.Fatalf("first: %v", first)
			}
			if again := approve(w, shown); fmt.Sprint(again) != fmt.Sprint(first) {
				w.t.Errorf("retry: %v, want %v", again, first)
			}
			push(w)
			read(w, true)
			must(w, approve(w, pushed))
		}, commits: []any{pushed}, ids: []string{"PRR_1 bbbbbbb"}},
		{name: "the detail shows each review at once, of its commit", run: func(w *world) {
			read(w, false)
			for _, head := range []string{shown, pushed} {
				if head == pushed {
					push(w)
					read(w, true)
				}
				from := w.r.count("PullRequestFull")
				must(w, approve(w, head))
				d := read(w, false)
				if n := w.r.count("PullRequestFull") - from; n != 0 {
					w.t.Errorf("%s: %d fetches after the review", head, n)
				}
				i := slices.IndexFunc(d.Reviewers, func(r Reviewer) bool { return r.Login == "octocat" })
				j := slices.IndexFunc(d.PullRequest.LatestReviews, func(r Review) bool { return r.Author == "octocat" })
				if i < 0 || j < 0 || d.Reviewers[i].State != "APPROVED" || d.Reviewers[i].Stale || d.PullRequest.LatestReviews[j].CommitSHA != head {
					w.t.Errorf("%s: reviewers %+v, latest %+v", head, d.Reviewers, d.PullRequest.LatestReviews)
				}
			}
		}, commits: []any{shown, pushed}, ids: []string{"PRR_1 0000000", "PRR_2 bbbbbbb"}},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			g, r, s, _ := reviewWorld(t)
			w := &world{t: t, g: g, r: r, s: s}
			tt.run(w)
			var commits []any
			for _, c := range g.reviewCalls() {
				commits = append(commits, c.commit)
			}
			if !slices.Equal(commits, tt.commits) || !slices.Equal(w.ids, tt.ids) {
				t.Errorf("mutations of %v answered %q; want %v, %q", commits, w.ids, tt.commits, tt.ids)
			}
		})
	}
}

// A comment whose outcome is unknown answers its repeats with that error for the
// window, so it is not posted twice; other text goes through.
func TestReviewWriteOutcomeUnknownRemembered(t *testing.T) {
	ctx := context.Background()
	g, _, s, clk, _ := reviewWorldClock(t)
	g.failNext("AddComment", fmt.Errorf("%w: HTTP 504", ErrServerTimeout))
	_, err := s.AddPullRequestComment(ctx, "o/r", 1, "thanks")
	if !errors.Is(err, ErrServerTimeout) || !strings.Contains(err.Error(), "the same comment returns this error") {
		t.Fatalf("first: %v", err)
	}
	if _, err2 := s.AddPullRequestComment(ctx, "o/r", 1, "thanks"); fmt.Sprint(err2) != fmt.Sprint(err) {
		t.Errorf("repeat: %v, want the first error", err2)
	}
	if _, err := s.AddPullRequestComment(ctx, "o/r", 1, "other"); err != nil {
		t.Errorf("other text: %v", err)
	}
	clk.advance(writeMemoTTL + time.Second)
	if _, err := s.AddPullRequestComment(ctx, "o/r", 1, "thanks"); err != nil {
		t.Errorf("after the window: %v", err)
	}
	// The failed one never reached the fake; "other" and the late retry did.
	if n := len(g.reviewCalls()); n != 2 {
		t.Errorf("mutations = %d, want 2", n)
	}
}

// Duplicates sent while the first is in flight, including one whose caller gave up
// waiting, post once and all get the first's answer.
func TestReviewWriteDuplicatesInFlight(t *testing.T) {
	ctx := context.Background()
	g, r, s, _, _ := reviewWorldClock(t)
	if _, err := s.FullPullRequest(ctx, "o/r", 1, false); err != nil {
		t.Fatal(err)
	}
	r.mu.Lock()
	r.delay = 150 * time.Millisecond
	r.mu.Unlock()
	// The first caller gives up while its mutation is in flight.
	gaveUp, cancel := context.WithCancel(ctx)
	firstDone := make(chan error, 1)
	go func() {
		_, err := s.SubmitPullRequestReview(gaveUp, "o/r", 1, ReviewSubmission{Event: ReviewEventApprove})
		firstDone <- err
	}()
	time.Sleep(50 * time.Millisecond)
	cancel()
	if err := <-firstDone; !errors.Is(err, context.Canceled) {
		t.Fatalf("first caller: %v", err)
	}
	var wg sync.WaitGroup
	ids := make([]string, 4)
	errs := make([]error, 4)
	for i := range ids {
		wg.Go(func() {
			res, err := s.SubmitPullRequestReview(ctx, "o/r", 1, ReviewSubmission{Event: ReviewEventApprove})
			ids[i], errs[i] = res.ID, err
		})
	}
	wg.Wait()
	for i := range ids {
		if errs[i] != nil || ids[i] != "PRR_1" {
			t.Errorf("retry %d: %q, %v; want PRR_1", i, ids[i], errs[i])
		}
	}
	if n := len(g.reviewCalls()); n != 1 {
		t.Errorf("mutations = %d, want 1", n)
	}
}

// The node id comes from the cached detail whatever its age; only a pull request with
// nothing cached is fetched, and that fetch must succeed.
func TestReviewWriteNodeID(t *testing.T) {
	ctx := context.Background()
	t.Run("aged and stale cache: no fetch", func(t *testing.T) {
		g, r, s, clk, _ := reviewWorldClock(t)
		if _, err := s.FullPullRequest(ctx, "o/r", 1, false); err != nil {
			t.Fatal(err)
		}
		clk.advance(2 * time.Hour) // past the poll interval
		s.full.markStale(fullKey{"o/r", 1})
		if _, err := s.AddPullRequestComment(ctx, "o/r", 1, "x"); err != nil {
			t.Fatal(err)
		}
		if n := r.count("PullRequestFull"); n != 1 {
			t.Errorf("detail fetches = %d, want 1", n)
		}
		if calls := g.reviewCalls(); len(calls) != 1 || calls[0].id != "PR_1" {
			t.Errorf("mutations = %+v", calls)
		}
	})
	t.Run("nothing cached: fetched once", func(t *testing.T) {
		g, r, s, _, _ := reviewWorldClock(t)
		if _, err := s.AddPullRequestComment(ctx, "o/r", 1, "x"); err != nil {
			t.Fatal(err)
		}
		if n := r.count("PullRequestFull"); n != 1 || len(g.reviewCalls()) != 1 {
			t.Errorf("detail fetches = %d, mutations = %d", n, len(g.reviewCalls()))
		}
	})
	t.Run("nothing cached and the fetch fails: no write", func(t *testing.T) {
		g, _, s, _, _ := reviewWorldClock(t)
		g.failNext("PullRequestFull", fmt.Errorf("%w: connection refused", ErrNetwork))
		if _, err := s.AddPullRequestComment(ctx, "o/r", 1, "x"); !errors.Is(err, ErrNetwork) {
			t.Errorf("err = %v, want the fetch's", err)
		}
		if n := len(g.reviewCalls()); n != 0 {
			t.Errorf("mutations = %d, want 0", n)
		}
	})
}

func checkReviewCalls(t *testing.T, g *fakeGitHub, want *fakeReviewCall) {
	t.Helper()
	calls := g.reviewCalls()
	switch {
	case want == nil && len(calls) > 0:
		t.Errorf("mutations = %+v, want none", calls)
	case want != nil && (len(calls) != 1 || calls[0] != *want):
		t.Errorf("mutations = %+v, want [%+v]", calls, *want)
	}
}

// A review keeps the counts of the lists known: GitHub's if it gave them, and never fewer than
// a list has.
func TestReviewSummaryCounts(t *testing.T) {
	kim := Review{Author: "kim", State: "APPROVED"}
	for _, tc := range []struct {
		name               string
		was                PullRequest
		det                reviewDetail
		latest, requests   *int
		latestN, requestsN int
	}{
		{"not counted stays so", PullRequest{ID: "PR_1"}, reviewDetail{Latest: new(5), Requests: new(3)}, nil, nil, 1, 0},
		{"GitHub's counts", PullRequest{ID: "PR_1", LatestReviewsTotal: new(1), ReviewRequestsTotal: new(2), ReviewRequests: []string{"me", "acme/core"}},
			reviewDetail{Latest: new(12), Requests: new(1)}, new(12), new(1), 1, 1},
		{"a new reviewer of a whole list", PullRequest{ID: "PR_1", LatestReviews: []Review{kim}, LatestReviewsTotal: new(1)}, reviewDetail{}, new(2), nil, 2, 0},
		{"a reviewer of a cut list may be one of the rest", PullRequest{ID: "PR_1", LatestReviews: []Review{kim}, LatestReviewsTotal: new(11)}, reviewDetail{}, new(11), nil, 2, 0},
		{"one that was there", PullRequest{ID: "PR_1", LatestReviews: []Review{{Author: "me", State: "COMMENTED"}}, LatestReviewsTotal: new(1)}, reviewDetail{}, new(1), nil, 1, 0},
	} {
		t.Run(tc.name, func(t *testing.T) {
			tc.det.Submitted = SubmittedReview{Author: "me", State: "APPROVED"}
			p := tc.was
			tc.det.summary(tc.was)(&p)
			if !sameCount(p.LatestReviewsTotal, tc.latest) || !sameCount(p.ReviewRequestsTotal, tc.requests) {
				t.Errorf("counts %v, %v; want %v, %v", deref(p.LatestReviewsTotal), deref(p.ReviewRequestsTotal), deref(tc.latest), deref(tc.requests))
			}
			if len(p.LatestReviews) != tc.latestN || len(p.ReviewRequests) != tc.requestsN {
				t.Errorf("lists %v, %v", p.LatestReviews, p.ReviewRequests)
			}
		})
	}
}

// GitHub counts an author's comment review of their own pull request, and does not make them one
// of its reviewers: neither the detail nor the lists may say so until the next read.
func TestReviewOfOnesOwnMakesNoReviewer(t *testing.T) {
	ctx := context.Background()
	_, _, s, _ := reviewWorld(t)
	before, err := s.FullPullRequest(ctx, "o/r", 2, false)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := s.SubmitPullRequestReview(ctx, "o/r", 2, ReviewSubmission{Event: ReviewEventComment, Body: "note"}); err != nil {
		t.Fatal(err)
	}
	for _, refresh := range []bool{false, true} {
		d, err := s.FullPullRequest(ctx, "o/r", 2, refresh)
		if err != nil {
			t.Fatal(err)
		}
		p, _ := s.records.get(fullKey{"o/r", 2})
		if len(d.Reviewers) != 0 || len(d.PullRequest.LatestReviews) != 0 || len(p.LatestReviews) != 0 || deref(p.LatestReviewsTotal) != 0 {
			t.Errorf("refreshed %t: reviewers %+v, latest %+v, listed %+v of %v; want none", refresh, d.Reviewers, d.PullRequest.LatestReviews, p.LatestReviews, deref(p.LatestReviewsTotal))
		}
		if p.Reviews != before.PullRequest.Reviews+1 || !slices.ContainsFunc(d.Comments, func(c Comment) bool { return c.Body == "note" }) {
			t.Errorf("refreshed %t: %d reviews, comments %+v; want the review among them", refresh, p.Reviews, d.Comments)
		}
	}
}
