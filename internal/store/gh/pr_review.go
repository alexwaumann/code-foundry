package gh

import (
	"cmp"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"slices"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/alexwaumann/code-foundry/internal/refuse"
)

// Reviewing and commenting from the detail panel (SubmitPullRequestReview,
// AddPullRequestComment): one GraphQL mutation each, on the pull request's node id from
// the cached detail. Both are paced requests on the store's worker and never retried;
// the same review or comment sent again within writeMemoTTL gets the first's outcome
// instead of posting twice. A review is of one commit by one person, so after a push, or
// as another viewer, the same words are another review.
// GitHub decides who may review: the store does not check authorship or access, it
// relays GitHub's refusal.

// Query names of the review documents (queries/).
const (
	queryAddPullRequestReview = "add_pull_request_review"
	queryAddComment           = "add_comment"
)

// MaxCommentChars is the longest review or comment body GitHub accepts, in characters
// ("Body is too long (maximum is 65536 characters)").
const MaxCommentChars = 65536

// ReviewEvent is GitHub's PullRequestReviewEvent (DISMISS aside).
type ReviewEvent string

// Review events.
const (
	ReviewEventApprove        ReviewEvent = "APPROVE"
	ReviewEventRequestChanges ReviewEvent = "REQUEST_CHANGES"
	ReviewEventComment        ReviewEvent = "COMMENT"
)

// ReviewSubmission is the review SubmitPullRequestReview sends.
type ReviewSubmission struct {
	Event ReviewEvent
	// Body is Markdown, trimmed by the store. Required for REQUEST_CHANGES and COMMENT.
	Body string
	// ExpectedHeadSHA is the head commit the reviewer was shown (a full SHA): the review is
	// of that commit, and refused when the pull request has another head by now. Empty
	// reviews whatever head GitHub has.
	ExpectedHeadSHA string
}

// SubmittedReview is the review GitHub created.
type SubmittedReview struct {
	// ID is GitHub's node id.
	ID  string
	URL string
	// State is GitHub's PullRequestReviewState: APPROVED, CHANGES_REQUESTED, COMMENTED.
	State string
	// Author is the viewer's login.
	Author      string
	SubmittedAt time.Time
	// CommitSHA is the commit that was reviewed; empty when GitHub did not say.
	CommitSHA string
}

// PostedComment is the comment GitHub created.
type PostedComment struct {
	// ID is GitHub's node id.
	ID        string
	URL       string
	CreatedAt time.Time
}

// SubmitPullRequestReview implements Service. GitHub's refusals (approving one's own
// pull request, a closed or locked one) are ErrFailedPrecondition with its message, as is
// a pull request whose head is no longer r.ExpectedHeadSHA (checkReviewHead).
func (s *Store) SubmitPullRequestReview(ctx context.Context, slug string, number int, r ReviewSubmission) (SubmittedReview, error) {
	k, err := fullKeyOf(slug, number)
	if err != nil {
		return SubmittedReview{}, err
	}
	if r, err = NormalizeReview(r); err != nil {
		return SubmittedReview{}, err
	}
	vars := map[string]any{"event": string(r.Event), "body": nil, "commit": nil}
	if r.Body != "" {
		vars["body"] = r.Body
	}
	head := r.ExpectedHeadSHA
	if head != "" {
		vars["commit"] = head
	} else if head = s.knownHead(ctx, k); head == "" {
		// The first review of a pull request nothing has read yet: the fetch that finds its
		// node id also tells the head, so a repeat does not look like one of another commit.
		if _, err := s.nodeID(ctx, k); err != nil {
			return SubmittedReview{}, err
		}
		head = s.knownHead(ctx, k)
	}
	viewer := ""
	if v := s.Snapshot().Viewer.Viewer; v != nil {
		viewer = v.Login
	}
	res, err := writeOnPullRequest(ctx, s, k, prWrite[SubmittedReview]{
		memo: &s.full.reviews, body: r.Body,
		// One sent before the store knew its viewer is the viewer's too.
		ops:  []string{reviewOp(r.Event, viewer, head), reviewOp(r.Event, "", head)},
		what: "review", doc: queryAddPullRequestReview, vars: vars, decode: decodeReview,
		check: func(ctx context.Context) error { return s.checkReviewHead(ctx, k, r.ExpectedHeadSHA) },
		landed: func(res SubmittedReview) []string {
			by, of := cmp.Or(res.Author, viewer), cmp.Or(res.CommitSHA, head)
			return []string{reviewOp(r.Event, by, of), reviewOp(r.Event, by, head), reviewOp(r.Event, viewer, of)}
		},
		confirmed: func(ctx context.Context, _ SubmittedReview, data []byte) {
			det, err := decodeReviewDetail(data, r.Body)
			if err != nil {
				s.unsure(ctx, k)
				return
			}
			det.Submitted.Author = cmp.Or(det.Submitted.Author, viewer)
			s.reviewers.reviewed(k, det.Submitted.Author, det.Requests, s.opts.Now(), det.UpdatedAt)
			was, _ := s.records.get(k)
			s.confirm(ctx, k, confirmed{
				own: ownWrite{decision: det.ReviewDecision, updatedAt: det.UpdatedAt,
					rest: []func(*PullRequest){det.summary(was)}},
				detail: func(d *FullPullRequest) { patchPullRequestReview(d, det) },
				lists:  reviewLists,
			})
		},
	})
	if err != nil {
		return SubmittedReview{}, err
	}
	s.log.Info("gh pull request review submitted", "pr", k.String(), "event", r.Event, "review", res.ID, "commit", res.CommitSHA)
	return res, nil
}

// reviewOp names a review for its memo: the verdict, who gave it and the commit it is of.
func reviewOp(event ReviewEvent, viewer, commit string) string {
	return "review|" + string(event) + "|" + strings.ToLower(viewer) + "|" + strings.ToLower(commit)
}

// knownHead is k's head commit as its record has it, or "".
func (s *Store) knownHead(ctx context.Context, k fullKey) string {
	p, _ := s.records.get(k)
	if p.HeadSHA == "" {
		e, _ := s.cachedFull(ctx, k)
		p = e.d.PullRequest
	}
	return p.HeadSHA
}

// checkReviewHead refuses a review of a commit that is no longer k's head. A known head
// that agrees costs nothing: the mutation names the commit, so a push nobody has seen yet
// still leaves the review on what the reviewer read. The store may be the one behind (the
// reviewer pushed a moment ago), so only a fresh look may refuse, and it must succeed;
// that also brings clients the new state.
func (s *Store) checkReviewHead(ctx context.Context, k fullKey, expected string) error {
	same := func() (string, bool) {
		head := s.knownHead(ctx, k)
		return head, head == "" || strings.EqualFold(head, expected)
	}
	if expected == "" {
		return nil
	}
	if _, ok := same(); ok {
		return nil
	}
	if _, err := s.fetchFullJob(ctx, k); err != nil {
		return fmt.Errorf("pull request #%d: cannot confirm that %s is still its head: %w", k.number, short(expected), err)
	}
	head, ok := same()
	if ok {
		return nil
	}
	return refuse.Changed("%w: pull request #%d has new commits since it was shown (head %s, shown %s), so nothing was posted; look at them before you review it",
		ErrFailedPrecondition, k.number, short(head), short(expected))
}

// AddPullRequestComment implements Service. Errors as for SubmitPullRequestReview.
func (s *Store) AddPullRequestComment(ctx context.Context, slug string, number int, body string) (PostedComment, error) {
	k, err := fullKeyOf(slug, number)
	if err != nil {
		return PostedComment{}, err
	}
	if body, err = NormalizeComment(body); err != nil {
		return PostedComment{}, err
	}
	res, err := writeOnPullRequest(ctx, s, k, prWrite[PostedComment]{
		memo: &s.full.comments, ops: []string{"comment"}, body: body,
		what: "comment", doc: queryAddComment, vars: map[string]any{"body": body}, decode: decodeComment,
		confirmed: func(ctx context.Context, _ PostedComment, data []byte) {
			det, err := decodeCommentDetail(data, body)
			if err != nil {
				s.unsure(ctx, k)
				return
			}
			was, _ := s.records.get(k)
			total := countAfter(det.Total, was, was.Comments)
			s.confirm(ctx, k, confirmed{
				own: ownWrite{updatedAt: det.UpdatedAt, rest: []func(*PullRequest){func(p *PullRequest) { total(&p.Comments) }}},
				detail: func(d *FullPullRequest) {
					if !slices.ContainsFunc(d.Comments, func(c Comment) bool { return c.ID == det.Comment.ID }) {
						d.Comments = append(slices.Clone(d.Comments), det.Comment)
					}
				},
			})
		},
	})
	if err != nil {
		return PostedComment{}, err
	}
	s.log.Info("gh pull request comment added", "pr", k.String(), "comment", res.ID)
	return res, nil
}

// countAfter sets a count to what it is after a write that adds one: what GitHub answered, or
// one more than known, the count of was. It leaves one that nobody knows.
func countAfter(answered *int, was PullRequest, known int) func(*int) {
	return func(n *int) {
		switch {
		case answered != nil:
			*n = *answered
		case !was.Partial && was.ID != "":
			*n = known + 1
		}
	}
}

// writeKey identifies one write for its memo: the pull request, and op (reviewOp,
// "comment") with a hash of the body.
type writeKey struct {
	k   fullKey
	sig string
}

func newWriteKey(k fullKey, op, body string) writeKey {
	sum := sha256.Sum256([]byte(body))
	return writeKey{k: k, sig: op + "|" + hex.EncodeToString(sum[:8])}
}

// prWrite is one write for writeOnPullRequest.
type prWrite[T any] struct {
	memo *writeMemos[writeKey, T]
	// ops and body identify the write (writeKey): it goes by the first op, and an outcome
	// remembered under any of them answers it.
	ops  []string
	body string
	// what names the write in errors ("review", "comment").
	what string
	// doc is the mutation; vars are its variables but for the node id.
	doc    string
	vars   map[string]any
	decode func([]byte) (T, error)
	// check, when set, may refuse the write before it is sent. A repeat is answered
	// without it.
	check func(context.Context) error
	// landed, when set, are the ops that the result turned out to be too, each remembered:
	// GitHub may know a newer head than the store did, or the viewer before the store does,
	// and a repeat sent once the store has caught up on either is still the same write.
	landed func(T) []string
	// confirmed shows what the answer says (Store.confirm).
	confirmed func(context.Context, T, []byte)
}

// writeOnPullRequest sends w, one of the review mutations, for k: its vars plus the pull
// request's node id as $id.
//
// The same write (op and body) within writeMemoTTL returns the first's outcome: its
// result or, when GitHub did not answer, the error saying it may have been posted. The
// memo is checked and written on the serial worker, so a duplicate sent while the first
// is in flight (a double click, or a retry after the caller gave up waiting) waits for
// it and gets its answer. Refusals are not remembered: nothing was posted.
//
// Afterwards, and when GitHub refused in the pull request's state, could not find it,
// or did not answer, the detail is invalidated so clients re-read.
func writeOnPullRequest[T any](ctx context.Context, s *Store, k fullKey, w prWrite[T]) (T, error) {
	var zero T
	wk := newWriteKey(k, w.ops[0], w.body)
	recent := func() (writeMemo[T], bool) {
		for _, op := range w.ops {
			if m, ok := w.memo.recent(newWriteKey(k, op, w.body), s.opts.Now()); ok {
				return m, true
			}
		}
		return writeMemo[T]{}, false
	}
	if m, ok := recent(); ok {
		return m.res, m.err
	}
	id, err := s.nodeID(ctx, k)
	if err != nil {
		return zero, err
	}
	if w.check != nil {
		if err := w.check(ctx); err != nil {
			return zero, err
		}
	}
	w.vars["id"] = id
	// The job id carries the hash, never the body. Patching/invalidation runs on the
	// worker too: a caller that stopped waiting still leaves clients updated.
	return submitFunc(ctx, s, w.ops[0]+"|"+k.String()+"|"+wk.sig, func(ctx context.Context) (T, error) {
		if m, ok := recent(); ok {
			return m.res, m.err
		}
		data, err := s.call(ctx, w.doc, w.vars)
		var pe *PartialError
		switch {
		case errors.As(err, &pe):
			// GitHub refused the write: nothing was posted, but the pull request may not
			// be what the client showed (closed, locked, or gone since).
			if err = writeRefused(pe); errors.Is(err, ErrFailedPrecondition) || errors.Is(err, ErrNotFound) {
				s.invalidateFull(ctx, k)
			}
			return zero, err
		case outcomeUnknown(err):
			now := s.opts.Now()
			err = fmt.Errorf("pull request #%d: GitHub did not confirm the %s, and it may have been posted; "+
				"check GitHub before trying again (until %s the same %s returns this error): %w",
				k.number, w.what, tryAgainAt(now), w.what, err)
			w.memo.remember(wk, writeMemo[T]{err: err, at: now})
			s.unsure(ctx, k)
			return zero, err
		case err != nil:
			return zero, err
		}
		res, err := w.decode(data)
		if err != nil {
			// Posted, but unreadable: invalidate so clients re-read, and still never post again.
			s.unsure(ctx, k)
			err = fmt.Errorf("pull request #%d: GitHub posted the %s but its answer could not be read: %w", k.number, w.what, err)
		} else {
			w.confirmed(ctx, res, data)
		}
		done := writeMemo[T]{res: res, err: err, at: s.opts.Now()}
		w.memo.remember(wk, done)
		if err == nil && w.landed != nil {
			for _, op := range w.landed(res) {
				w.memo.remember(newWriteKey(k, op, w.body), done)
			}
		}
		return res, err
	})
}

// nodeID returns k's GraphQL node id from its record or the SQLite detail cache (whatever
// its age: the id never changes), or fetches the detail when nothing is cached; that fetch
// must succeed.
func (s *Store) nodeID(ctx context.Context, k fullKey) (string, error) {
	if p, ok := s.records.get(k); ok && p.ID != "" {
		return p.ID, nil
	}
	if e, ok := s.cachedFull(ctx, k); ok && e.d.PullRequest.ID != "" {
		return e.d.PullRequest.ID, nil
	}
	d, err := s.fetchFullJob(ctx, k)
	if err != nil {
		return "", err
	}
	if d.PullRequest.ID == "" {
		return "", fmt.Errorf("pull request #%d: no node id", k.number)
	}
	return d.PullRequest.ID, nil
}

// NormalizeReview validates a review's event and expected head and trims its body:
// required for REQUEST_CHANGES and COMMENT, optional for APPROVE, at most MaxCommentChars.
// Errors wrap ErrInvalidArgument.
func NormalizeReview(r ReviewSubmission) (ReviewSubmission, error) {
	var err error
	switch r.Event {
	case ReviewEventApprove:
		r.Body, err = commentBody(r.Body, false)
	case ReviewEventRequestChanges, ReviewEventComment:
		r.Body, err = commentBody(r.Body, true)
	default:
		err = fmt.Errorf("%w: review event %q (want APPROVE, REQUEST_CHANGES, or COMMENT)", ErrInvalidArgument, r.Event)
	}
	if err == nil && r.ExpectedHeadSHA != "" && !IsCommitSHA(r.ExpectedHeadSHA) {
		err = fmt.Errorf("%w: expected head %q is not a full commit SHA", ErrInvalidArgument, r.ExpectedHeadSHA)
	}
	return r, err
}

// NormalizeComment trims a comment's body, which is required and at most
// MaxCommentChars. Errors wrap ErrInvalidArgument.
func NormalizeComment(body string) (string, error) { return commentBody(body, true) }

// commentBody trims body and checks it against GitHub's limits.
func commentBody(body string, required bool) (string, error) {
	body = strings.TrimSpace(body)
	switch {
	case required && body == "":
		return "", fmt.Errorf("%w: a body is required", ErrInvalidArgument)
	case utf8.RuneCountInString(body) > MaxCommentChars:
		return "", fmt.Errorf("%w: the body is %d characters, GitHub accepts at most %d", ErrInvalidArgument,
			utf8.RuneCountInString(body), MaxCommentChars)
	}
	return body, nil
}

// writeRefused maps GitHub's refusal of a mutation. Rate limits, permissions and a
// missing object keep their kinds; anything else (UNPROCESSABLE, or a part with no or
// an unknown type) is a failed precondition with GitHub's message.
func writeRefused(pe *PartialError) error {
	cls := pe.Unwrap()
	if errors.Is(cls, ErrRateLimited) || errors.Is(cls, ErrPermissionDenied) || errors.Is(cls, ErrNotFound) {
		return cls
	}
	msgs := make([]string, 0, len(pe.Errors))
	for _, e := range pe.Errors {
		msgs = append(msgs, e.Message)
	}
	return fmt.Errorf("%w: %s", ErrFailedPrecondition, strings.Join(msgs, "; "))
}

// loggedVars is vars for the debug log: a review's or comment's body (the user's text,
// up to 64 KB) becomes its size.
func loggedVars(vars map[string]any) map[string]any {
	body, ok := vars["body"].(string)
	if !ok {
		return vars
	}
	out := maps.Clone(vars)
	out["body"] = fmt.Sprintf("<%d bytes>", len(body))
	return out
}

type reviewDetail struct {
	Submitted      SubmittedReview
	Body           string
	AuthorBot      bool
	AuthorAvatar   string
	ReviewDecision ReviewDecision
	UpdatedAt      time.Time
	// What the pull request has after the review; nil when GitHub did not say.
	Comments, Reviews, Latest, Requests *int
}

// decodeReview maps an AddPullRequestReview mutation response.
func decodeReview(data []byte) (SubmittedReview, error) {
	det, err := decodeReviewDetail(data, "")
	if err != nil {
		return SubmittedReview{}, err
	}
	return det.Submitted, nil
}

func decodeReviewDetail(data []byte, fallbackBody string) (reviewDetail, error) {
	var d struct {
		AddPullRequestReview *struct {
			PullRequestReview *struct {
				ID          string     `json:"id"`
				URL         string     `json:"url"`
				State       string     `json:"state"`
				Body        string     `json:"body"`
				SubmittedAt time.Time  `json:"submittedAt"`
				Author      *actorJSON `json:"author"`
				Commit      *oidJSON   `json:"commit"`
				PullRequest *struct {
					ReviewDecision ReviewDecision `json:"reviewDecision"`
					UpdatedAt      time.Time      `json:"updatedAt"`
					Comments       *int           `json:"totalCommentsCount"`
					Reviews        *totalJSON     `json:"reviews"`
					LatestReviews  *totalJSON     `json:"latestReviews"`
					ReviewRequests *totalJSON     `json:"reviewRequests"`
				} `json:"pullRequest"`
			} `json:"pullRequestReview"`
		} `json:"addPullRequestReview"`
	}
	if err := json.Unmarshal(data, &d); err != nil {
		return reviewDetail{}, fmt.Errorf("decode review: %w", err)
	}
	if d.AddPullRequestReview == nil || d.AddPullRequestReview.PullRequestReview == nil || d.AddPullRequestReview.PullRequestReview.ID == "" {
		return reviewDetail{}, errors.New("decode review: no review in the response")
	}
	r := d.AddPullRequestReview.PullRequestReview
	out := reviewDetail{
		Submitted: SubmittedReview{ID: r.ID, URL: r.URL, State: r.State, SubmittedAt: r.SubmittedAt},
		Body:      cmp.Or(r.Body, fallbackBody),
	}
	if r.Author != nil {
		out.Submitted.Author = r.Author.Login
		out.AuthorBot = r.Author.Typename == "Bot"
		out.AuthorAvatar = r.Author.AvatarURL
	}
	if r.Commit != nil {
		out.Submitted.CommitSHA = r.Commit.Oid
	}
	if r.PullRequest != nil {
		out.ReviewDecision = r.PullRequest.ReviewDecision
		out.UpdatedAt = r.PullRequest.UpdatedAt
		out.Comments = r.PullRequest.Comments
		if n := r.PullRequest.Reviews; n != nil {
			out.Reviews = &n.TotalCount
		}
		if n := r.PullRequest.LatestReviews; n != nil {
			out.Latest = &n.TotalCount
		}
		if n := r.PullRequest.ReviewRequests; n != nil {
			out.Requests = &n.TotalCount
		}
	}
	return out, nil
}

// summary is what the review made of the fields that every list shows. was is the pull
// request before it.
func (det reviewDetail) summary(was PullRequest) func(*PullRequest) {
	sub, reviews := det.Submitted, countAfter(det.Reviews, was, was.Reviews)
	return func(p *PullRequest) {
		reviews(&p.Reviews)
		if det.Comments != nil {
			p.Comments = *det.Comments
		}
		if det.Requests != nil && *det.Requests == 0 {
			p.ReviewRequests = nil
		}
		// A count that is known follows GitHub's, and never says less than the list has.
		if det.Requests != nil && p.ReviewRequestsTotal != nil {
			defer func() { p.ReviewRequestsTotal = new(max(*det.Requests, len(p.ReviewRequests))) }()
		}
		if !det.reviewerOf(*p) {
			return
		}
		latest := slices.Clone(p.LatestReviews)
		rev := Review{Author: sub.Author, State: sub.State, SubmittedAt: sub.SubmittedAt, CommitSHA: cmp.Or(sub.CommitSHA, p.HeadSHA)}
		if i := slices.IndexFunc(latest, func(r Review) bool { return strings.EqualFold(r.Author, sub.Author) }); i < 0 {
			latest = append(latest, rev)
		} else if sub.State != "COMMENTED" || !opinionated(latest[i].State) {
			latest[i] = rev
		}
		p.LatestReviews = latest
		// Without GitHub's count a new reviewer of a whole list is one more. One of a list that
		// was cut short may have been in it already.
		if total := p.LatestReviewsTotal; total != nil {
			p.LatestReviewsTotal = new(max(*cmp.Or(det.Latest, total), len(latest)))
		}
		// The request for it is answered. One for a team stays, unless GitHub counted none.
		p.ReviewRequests = slices.DeleteFunc(slices.Clone(p.ReviewRequests), func(login string) bool {
			return !strings.Contains(login, "/") && strings.EqualFold(login, sub.Author)
		})
	}
}

// reviewerOf reports whether the review makes its author one of p's reviewers. GitHub's
// latestReviews never have the pull request's own author, who may comment on it in a review.
func (det reviewDetail) reviewerOf(p PullRequest) bool {
	return det.Submitted.Author != "" && det.Submitted.State != "PENDING" && !strings.EqualFold(det.Submitted.Author, p.Author)
}

// opinionated reports whether a review of that state is a verdict. A comment after one does not
// replace it.
func opinionated(state string) bool { return state == "APPROVED" || state == "CHANGES_REQUESTED" }

// patchPullRequestReview applies a submitted review onto what only a detail has.
func patchPullRequestReview(d *FullPullRequest, det reviewDetail) {
	sub := det.Submitted
	if !(sub.State == "PENDING" || (sub.State == "COMMENTED" && strings.TrimSpace(det.Body) == "")) {
		c := Comment{
			ID:           sub.ID,
			Kind:         CommentReview,
			Author:       sub.Author,
			AuthorBot:    det.AuthorBot,
			AuthorAvatar: det.AuthorAvatar,
			Body:         det.Body,
			CreatedAt:    sub.SubmittedAt,
			URL:          sub.URL,
			ReviewState:  sub.State,
		}
		if !slices.ContainsFunc(d.Comments, func(x Comment) bool { return x.ID == c.ID }) {
			d.Comments = append(slices.Clone(d.Comments), c)
		}
	}
	if det.reviewerOf(d.PullRequest) {
		commitSHA := cmp.Or(sub.CommitSHA, d.PullRequest.HeadSHA)
		stale := d.PullRequest.HeadSHA != "" && commitSHA != "" && commitSHA != d.PullRequest.HeadSHA
		revs := slices.Clone(d.Reviewers)
		if idx := slices.IndexFunc(revs, func(r Reviewer) bool { return !r.Team && strings.EqualFold(r.Login, sub.Author) }); idx >= 0 {
			// A follow-up COMMENTED review never replaces an existing opinionated review
			// (APPROVED / CHANGES_REQUESTED) in GitHub's reviewer summary.
			if !(sub.State == "COMMENTED" && opinionated(revs[idx].State)) {
				revs[idx].State = sub.State
				revs[idx].SubmittedAt = sub.SubmittedAt
				revs[idx].Stale = stale
			}
			revs[idx].Requested = false
			if det.AuthorAvatar != "" {
				revs[idx].AvatarURL = det.AuthorAvatar
			}
		} else {
			revs = append(revs, Reviewer{
				Login:       sub.Author,
				Bot:         det.AuthorBot,
				AvatarURL:   det.AuthorAvatar,
				State:       sub.State,
				SubmittedAt: sub.SubmittedAt,
				Stale:       stale,
			})
		}
		sortReviewers(revs)
		d.Reviewers = revs
	}
}

type commentDetail struct {
	Posted    PostedComment
	Comment   Comment
	UpdatedAt time.Time // the pull request's, zero when GitHub did not say
	Total     *int      // its comments now; nil when GitHub did not say
}

// decodeComment maps an AddComment mutation response.
func decodeComment(data []byte) (PostedComment, error) {
	det, err := decodeCommentDetail(data, "")
	if err != nil {
		return PostedComment{}, err
	}
	return det.Posted, nil
}

func decodeCommentDetail(data []byte, fallbackBody string) (commentDetail, error) {
	var d struct {
		AddComment *struct {
			CommentEdge *struct {
				Node *struct {
					ID          string     `json:"id"`
					Author      *actorJSON `json:"author"`
					Body        string     `json:"body"`
					URL         string     `json:"url"`
					CreatedAt   time.Time  `json:"createdAt"`
					PullRequest *struct {
						UpdatedAt time.Time `json:"updatedAt"`
						Total     *int      `json:"totalCommentsCount"`
					} `json:"pullRequest"`
				} `json:"node"`
			} `json:"commentEdge"`
		} `json:"addComment"`
	}
	if err := json.Unmarshal(data, &d); err != nil {
		return commentDetail{}, fmt.Errorf("decode comment: %w", err)
	}
	if d.AddComment == nil || d.AddComment.CommentEdge == nil || d.AddComment.CommentEdge.Node == nil || d.AddComment.CommentEdge.Node.ID == "" {
		return commentDetail{}, errors.New("decode comment: no comment in the response")
	}
	n := d.AddComment.CommentEdge.Node
	c := Comment{
		ID:        n.ID,
		Kind:      CommentIssue,
		Body:      cmp.Or(n.Body, fallbackBody),
		CreatedAt: n.CreatedAt,
		URL:       n.URL,
	}
	if n.Author != nil {
		c.Author, c.AuthorBot, c.AuthorAvatar = n.Author.Login, n.Author.Typename == "Bot", n.Author.AvatarURL
	}
	out := commentDetail{Posted: PostedComment{ID: n.ID, URL: n.URL, CreatedAt: n.CreatedAt}, Comment: c}
	if n.PullRequest != nil {
		out.UpdatedAt, out.Total = n.PullRequest.UpdatedAt, n.PullRequest.Total
	}
	return out, nil
}
