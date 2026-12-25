package gh

import (
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/alexwaumann/code-foundry/internal/bus"
)

// writeWorld is a store that has polled the dashboards and the project lists of o/r once:
//
//	#1 the viewer's, open        #5 a teammate's, reviewed by the viewer, with a team asked
//	#2 asks the viewer           #6 a teammate's, closed, read before
//	#3 asks a team               #7 the viewer's draft
//	#4 a teammate's, asks nobody
//
// No search has #5 in the viewer's review requests, so they are not in that team.
type writeWorld struct {
	g   *fakeGitHub
	w   *fakeWriter
	s   *Store
	clk *stepClock
	t0  time.Time
	b   *bus.Bus
}

func newWriteWorld(t *testing.T) *writeWorld {
	t.Helper()
	g := newFakeGitHub()
	w := &writeWorld{g: g, t0: time.Date(2026, 10, 8, 12, 0, 0, 0, time.UTC), clk: &stepClock{}, b: bus.New()}
	g.setRepo("o/r", &fakeRepo{branch: "main", sha: "m1"})
	add := func(n int, edit func(*PullRequest), sections ...string) {
		p := fakePR(fmt.Sprintf("PR_%d", n), "o/r", n, w.t0)
		p.Author, p.Comments, p.Reviews = "kim", 3, 1
		if edit != nil {
			edit(&p)
		}
		g.addPR(p, sections...)
	}
	mine := func(p *PullRequest) { p.Author = "octocat" }
	// What the tests merge: approved and clean, so that GitHub would.
	ready := func(p *PullRequest) { p.ReviewDecision, p.MergeStateStatus = ReviewApproved, "CLEAN" }
	add(1, func(p *PullRequest) { mine(p); ready(p) }, sectionAuthored)
	add(2, func(p *PullRequest) { p.ReviewRequests = []string{"octocat"} }, sectionReview)
	add(3, func(p *PullRequest) { p.ReviewRequests = []string{"octocat", "o/team"} }, sectionReview)
	add(4, ready, sectionProjectOpen)
	add(5, func(p *PullRequest) {
		ready(p)
		p.LatestReviews = []Review{{Author: "octocat", State: "COMMENTED", SubmittedAt: w.t0, CommitSHA: p.HeadSHA}}
		p.ReviewRequests = []string{"o/team"}
	}, sectionReviewed)
	add(6, func(p *PullRequest) { p.State = PullRequestClosed })
	add(7, func(p *PullRequest) { p.Author, p.Draft, p.MergeStateStatus = "octocat", true, "DRAFT" }, sectionAuthored)
	for n := 1; n <= 7; n++ {
		g.setBody(fmt.Sprintf("PR_%d", n), "- [ ] one")
	}
	w.w = &fakeWriter{fakeRunner: (&fakeRunner{}).serve(g), body: g.requestOp}
	opts := testOptions(openTestDB(t), w.w, w.b)
	opts.Now, opts.MinGap, opts.UserGap = w.clk.now, time.Microsecond, time.Microsecond
	w.s = startStore(t, opts)
	if err := w.s.Track("o/r"); err != nil {
		t.Fatal(err)
	}
	firstPollDone(t, w.s)
	w.s.WatchProjects()
	w.poll(t)
	return w
}

func (w *writeWorld) poll(t *testing.T) {
	t.Helper()
	w.clk.advance(time.Second)
	pollOnce(t, w.s, w.w.fakeRunner)
}

// lists are the shown lists, each as "name: numbers/total".
func (w *writeWorld) lists() string {
	snap := w.s.Snapshot()
	d, p := snap.Dashboard, snap.Projects
	var out []string
	add := func(name string, prs []PullRequest, total int) {
		var ns []string
		for _, p := range prs {
			ns = append(ns, fmt.Sprint(p.Number))
		}
		slices.Sort(ns)
		out = append(out, fmt.Sprintf("%s %s/%d", name, strings.Join(ns, ","), total))
	}
	add("authored", d.Authored, d.AuthoredTotal)
	add("review", d.ReviewRequested, d.ReviewRequestedTotal)
	add("reviewed", d.Reviewed, max(len(d.Reviewed), d.ReviewedTotal-d.ReviewedElsewhere))
	add("merged", d.RecentlyMerged, d.RecentlyMergedTotal)
	add("open", p.Open.PullRequests, p.Open.Total)
	add("projectMerged", p.Merged.PullRequests, p.Merged.Total)
	return strings.Join(out, " ")
}

// summary is what a pull request's fields say that a write may change.
func (w *writeWorld) summary(p PullRequest) string {
	var latest []string
	for _, r := range p.LatestReviews {
		latest = append(latest, r.Author+" "+r.State)
	}
	return fmt.Sprintf("%s draft=%t %s %s comments=%d reviews=%d latest=%v asked=%v merged=%t +%v", p.State, p.Draft, p.MergeStateStatus,
		cmp.Or(string(p.ReviewDecision), "-"), p.Comments, p.Reviews, latest, p.ReviewRequests, !p.MergedAt.IsZero(), p.UpdatedAt.Sub(w.t0))
}

// listed are the summaries of k in every list that has it: they are the record's, whatever
// the list.
func (w *writeWorld) listed(number int) []string {
	snap := w.s.Snapshot()
	var out []string
	for _, l := range slices.Concat(dashboardLists(snap.Dashboard), [][]PullRequest{snap.Projects.Open.PullRequests, snap.Projects.Merged.PullRequests}) {
		for _, p := range l {
			if p.Number == number {
				out = append(out, w.summary(p))
			}
		}
	}
	return out
}

// detail is what a cached detail has besides.
func detailOf(d FullPullRequest) string {
	var said, by []string
	for _, c := range d.Comments {
		said = append(said, c.Body)
	}
	for _, r := range d.Reviewers {
		by = append(by, strings.TrimSpace(fmt.Sprintf("%s %s asked=%t", r.Login, r.State, r.Requested)))
	}
	return fmt.Sprintf("body=%q auto=%t%s closed=%t mergedBy=%s reopen=%t said=%v reviewers=%v", d.Body, d.AutoMerge, d.AutoMergeMethod,
		!d.ClosedAt.IsZero(), d.MergedBy, d.ViewerCanReopen, said, by)
}

// section is the search that finds the list lists calls name.
var sectionOf = map[string]string{"authored": sectionAuthored, "review": sectionReview, "reviewed": sectionReviewed,
	"merged": sectionMerged, "open": sectionProjectOpen, "projectMerged": sectionProjectMerged}

// What a write did is in the record, the dashboards, the project lists and the detail when its
// caller gets the reply, whether or not a detail was cached, and everyone who shows one of them
// has been told. Searches that still find what was before change nothing of it, and once they
// have it they count again.
func TestWriteShowsEverywhereAtOnce(t *testing.T) {
	ctx := context.Background()
	review := func(n int, event ReviewEvent) func(*Store) error {
		return func(s *Store) error {
			_, err := s.SubmitPullRequestReview(ctx, "o/r", n, ReviewSubmission{Event: event, Body: "looked"})
			return err
		}
	}
	request := func(n int, kind ReviewerKind, login string, on bool) func(*Store) error {
		return func(s *Store) error {
			_, err := s.SetReviewRequest(ctx, "o/r", n, ReviewRequest{Kind: kind, Login: login, Requested: on})
			return err
		}
	}
	merge := func(n int) func(*Store) error {
		return func(s *Store) error {
			_, err := s.MergePullRequest(ctx, "o/r", n, MergeRequest{Method: MergeSquash})
			return err
		}
	}
	closed := func(n int, closed bool) func(*Store) error {
		return func(s *Store) error { _, err := s.SetPullRequestClosed(ctx, "o/r", n, closed); return err }
	}
	draft := func(n int, draft bool) func(*Store) error {
		return func(s *Store) error { _, err := s.SetPullRequestDraft(ctx, "o/r", n, draft); return err }
	}
	merged := func(p *PullRequest) { p.State, p.MergedAt = PullRequestMerged, p.UpdatedAt }
	reviewed := func(state string) func(*PullRequest) {
		return func(p *PullRequest) {
			p.Reviews++
			p.LatestReviews = []Review{{Author: "octocat", State: state}}
			p.ReviewRequests = slices.DeleteFunc(slices.Clone(p.ReviewRequests), func(r string) bool { return r == "octocat" })
		}
	}
	said := func(by string) func(*FullPullRequest) {
		return func(d *FullPullRequest) {
			d.Comments = append(d.Comments, Comment{Body: "looked"})
			d.Reviewers = []Reviewer{{Login: "octocat", State: by}}
		}
	}
	const all = "authored 1,7/2 review 2,3/2 reviewed 5/1 merged /0 open 4/1 projectMerged /0"
	tests := []struct {
		name   string
		number int
		do     func(*Store) error
		pr     func(*PullRequest)     // what it changes of the record
		detail func(*FullPullRequest) // and of a detail
		lists  string                 // the ones that change, as lists has them
		// found is what the search for reviewed finds in the end when the list leaves some out.
		found []string
	}{
		{"merge one's own", 1, merge(1), merged, nil, "authored 7/1 merged 1/1 projectMerged 1/1", nil},
		{"merge one that one has reviewed", 5, merge(5), merged, nil, "reviewed /0 merged 5/1 projectMerged 5/1", nil},
		{"merge another's", 4, merge(4), merged, nil, "open /0 projectMerged 4/1", nil},
		{"close", 1, closed(1, true), func(p *PullRequest) { p.State = PullRequestClosed },
			func(d *FullPullRequest) { d.ViewerCanReopen = true }, "authored 7/1", nil},
		{"reopen", 6, closed(6, false), func(p *PullRequest) { p.State = PullRequestOpen },
			func(d *FullPullRequest) { d.ViewerCanReopen = false }, "open 4,6/2", nil},
		{"convert to draft", 1, draft(1, true), func(p *PullRequest) { p.Draft, p.MergeStateStatus = true, "DRAFT" }, nil, "", nil},
		{"mark ready", 7, draft(7, false), func(p *PullRequest) { p.Draft, p.MergeStateStatus = false, "CLEAN" }, nil, "", nil},
		{"turn auto-merge on", 1, func(s *Store) error {
			_, err := s.SetPullRequestAutoMerge(ctx, "o/r", 1, AutoMergeChange{Enabled: true, Method: MergeSquash})
			return err
		}, nil, func(d *FullPullRequest) { d.AutoMerge, d.AutoMergeMethod = true, MergeSquash }, "", nil},
		{"tick a box", 1, func(s *Store) error {
			_, err := s.SetPullRequestCheckbox(ctx, "o/r", 1, CheckboxChange{Text: "one", Checked: true})
			return err
		}, nil, func(d *FullPullRequest) { d.Body = "- [x] one" }, "", nil},
		{"comment", 4, func(s *Store) error { _, err := s.AddPullRequestComment(ctx, "o/r", 4, "looked"); return err },
			func(p *PullRequest) { p.Comments++ },
			func(d *FullPullRequest) { d.Comments = append(d.Comments, Comment{Body: "looked"}) }, "", nil},
		{"approve one that asks the viewer", 2, review(2, ReviewEventApprove), func(p *PullRequest) {
			reviewed("APPROVED")(p)
			p.ReviewDecision = ReviewApproved
		}, said("APPROVED"), "review 3/1 reviewed 2,5/2", nil},
		{"comment on one that asks a team too", 3, review(3, ReviewEventComment), reviewed("COMMENTED"), func(d *FullPullRequest) {
			d.Comments = append(d.Comments, Comment{Body: "looked"})
			d.Reviewers = []Reviewer{{Login: "o/team", Requested: true}, {Login: "octocat", State: "COMMENTED"}}
		}, "", []string{"PR_5", "PR_3"}},
		{"review one that asks nobody", 4, review(4, ReviewEventComment), reviewed("COMMENTED"), said("COMMENTED"), "reviewed 4,5/2 open /0", nil},
		{"ask the viewer", 4, request(4, ReviewerUser, "octocat", true), func(p *PullRequest) { p.ReviewRequests = []string{"octocat"} },
			func(d *FullPullRequest) { d.Reviewers = []Reviewer{{Login: "octocat", Requested: true}} }, "review 2,3,4/3 open /0", nil},
		{"ask the viewer no more", 2, request(2, ReviewerUser, "octocat", false), func(p *PullRequest) { p.ReviewRequests = nil },
			func(d *FullPullRequest) { d.Reviewers = nil }, "review 3/1 open 2,4/2", nil},
		{"ask somebody else", 4, request(4, ReviewerUser, "lee", true), func(p *PullRequest) { p.ReviewRequests = []string{"lee"} },
			func(d *FullPullRequest) { d.Reviewers = []Reviewer{{Login: "lee", Requested: true}} }, "", nil},
	}
	for _, tt := range tests {
		for _, detail := range []string{"detail cached", "detail in SQLite only", "no detail"} {
			t.Run(tt.name+", "+detail, func(t *testing.T) {
				w := newWriteWorld(t)
				k := fullKey{"o/r", tt.number}
				if got := w.lists(); got != all {
					t.Fatalf("the lists before:\n%s, want\n%s", got, all)
				}
				var d FullPullRequest
				if detail != "no detail" || tt.number == 6 { // no search had #6
					var err error
					if d, err = w.s.FullPullRequest(ctx, "o/r", tt.number, false); err != nil {
						t.Fatal(err)
					}
				}
				if _, err := w.s.PullRequestSummary(ctx, "o/r", tt.number); err != nil {
					t.Fatal(err)
				}
				if detail != "detail cached" {
					w.s.full.mu.Lock()
					delete(w.s.full.m, k)
					w.s.full.mu.Unlock()
				}
				want, _ := w.s.records.get(k)
				dash := bus.Subscribe[DashboardUpdated](w.b, 16)
				details := bus.Subscribe[PullRequestDetailUpdated](w.b, 16)
				followed := bus.Subscribe[PullRequestUpdated](w.b, 16)
				polls := w.w.count("Poll")

				if err := tt.do(w.s); err != nil {
					t.Fatal(err)
				}
				got, _ := w.s.records.get(k)
				if a, b, c := drain(dash), drain(followed), drain(details); a != 1 || b != 1 || c != 1 {
					t.Errorf("events with the reply: %d of the lists, %d of the pull request, %d of the detail, want one each", a, b, c)
				}
				want.UpdatedAt = want.UpdatedAt.Add(time.Second)
				if tt.pr != nil {
					tt.pr(&want)
				}
				lists := withLists(all, tt.lists)
				check := func(when string) {
					t.Helper()
					now, _ := w.s.records.get(k)
					if g, h := w.summary(now), w.summary(want); g != h {
						t.Errorf("%s, the record:\n%s, want\n%s", when, g, h)
					}
					if g := w.lists(); g != lists {
						t.Errorf("%s, the lists:\n%s, want\n%s", when, g, lists)
					}
					for _, row := range w.listed(tt.number) {
						if row != w.summary(want) {
							t.Errorf("%s, in a list:\n%s, want\n%s", when, row, w.summary(want))
						}
					}
				}
				check("with the reply")
				if e, ok := w.s.full.entry(k); ok != (detail != "no detail" || tt.number == 6) {
					t.Errorf("a detail is cached: %t", ok)
				} else if ok {
					if tt.detail != nil {
						tt.detail(&d)
					}
					if want.State == PullRequestMerged {
						d.ClosedAt, d.MergedBy = got.MergedAt, "octocat"
					}
					if want.State == PullRequestClosed {
						d.ClosedAt = w.t0
					}
					if want.State == PullRequestOpen {
						d.ClosedAt = time.Time{}
					}
					if g, h := detailOf(e.d), detailOf(d); g != h {
						t.Errorf("the detail:\n%s, want\n%s", g, h)
					}
					for _, p := range []PullRequest{e.d.PullRequest, e.d.Now} {
						if g := w.summary(p); g != w.summary(want) {
							t.Errorf("the detail's pull request:\n%s, want\n%s", g, w.summary(want))
						}
					}
				}
				if n := w.w.count("Poll"); n != polls {
					t.Fatal("a poll ran before the test looked")
				}

				w.poll(t)
				check("after searches from before it")
				w.g.mu.Lock()
				for name, ids := range listedIDs(lists) {
					w.g.sections[sectionOf[name]] = ids
				}
				if tt.found != nil {
					w.g.sections[sectionReviewed] = tt.found
				}
				w.g.mu.Unlock()
				w.poll(t)
				check("after searches that have it")
				// Lists that never had it otherwise may be behind by more than this write: those are
				// only believed after a while.
				w.clk.advance(mergeMarkTTL)
				w.s.WatchProjects()
				w.poll(t)
				check("later")
				w.s.snapMu.Lock()
				defer w.s.snapMu.Unlock()
				if len(w.s.marks) != 0 {
					t.Errorf("%d marks are left", len(w.s.marks))
				}
			})
		}
	}
}

// withLists is all with the lists of changed in place of its own.
func withLists(all, changed string) string {
	out, with := strings.Fields(all), strings.Fields(changed)
	for i := 0; i < len(with); i += 2 {
		out[slices.Index(out, with[i])+1] = with[i+1]
	}
	return strings.Join(out, " ")
}

// listedIDs are the node ids of lists by the name of each list.
func listedIDs(lists string) map[string][]string {
	out := map[string][]string{}
	f := strings.Fields(lists)
	for i := 0; i < len(f); i += 2 {
		numbers, _, _ := strings.Cut(f[i+1], "/")
		out[f[i]] = nil
		for _, n := range strings.FieldsFunc(numbers, func(r rune) bool { return r == ',' }) {
			out[f[i]] = append(out[f[i]], "PR_"+n)
		}
	}
	return out
}

// barrier returns once the worker is done with what was queued before.
func barrier(t *testing.T, s *Store) {
	t.Helper()
	onWorker(t, s, func(context.Context) {})
}

// hold stops the requests of op, REST ones being "REST", until release is called. GitHub has
// not seen them by then.
func (w *writeWorld) hold(op string) (reached <-chan struct{}, release func()) {
	in, out := make(chan struct{}), make(chan struct{})
	var once sync.Once
	stop := func() {
		once.Do(func() { close(in) })
		<-out
	}
	if op == "REST" {
		w.w.setAnswer(func(string, string) error { stop(); return nil })
	} else {
		w.w.setDoc(func(o, doc string, vars map[string]any) (json.RawMessage, error) {
			if o == op {
				stop()
			}
			return w.g.respond(o, doc, vars)
		})
	}
	return in, sync.OnceFunc(func() { close(out) })
}

// The head branch of a merge is deleted after the merge is shown, and whatever comes of it the
// merge stands. Who merges it again meanwhile gets the complete result.
func TestMergeIsShownWhileItsBranchIsDeleted(t *testing.T) {
	for _, tt := range []struct {
		name string
		fail error
		want string
	}{
		{"deleted", nil, "Merged #1 (5e1f000); deleted origin/branch-1"},
		{"not deleted", fmt.Errorf("%w: no", ErrPermissionDenied), "Merged #1 (5e1f000); kept origin/branch-1: " + ErrPermissionDenied.Error() + ": no"},
	} {
		t.Run(tt.name, func(t *testing.T) {
			w := newWriteWorld(t)
			details := bus.Subscribe[PullRequestDetailUpdated](w.b, 16)
			reached, release := w.hold("REST")
			defer release()
			held := w.w.answer
			w.w.setAnswer(func(m, p string) error { return errors.Join(held(m, p), tt.fail) })
			type outcome struct {
				res MergeResult
				err error
			}
			merge := func(ctx context.Context) <-chan outcome {
				out := make(chan outcome, 1)
				go func() {
					res, err := w.s.MergePullRequest(ctx, "o/r", 1, MergeRequest{Method: MergeSquash, DeleteBranch: true})
					out <- outcome{res, err}
				}()
				return out
			}
			ctx, leave := context.WithCancel(context.Background())
			first := merge(ctx)
			await(t, "the delete", reached)
			shown := func(when string) {
				t.Helper()
				if got := w.lists(); !strings.Contains(got, "authored 7/1 ") || !strings.Contains(got, "merged 1/1 ") {
					t.Errorf("%s: %s", when, got)
				}
				if p, _ := w.s.records.get(fullKey{"o/r", 1}); p.State != PullRequestMerged {
					t.Errorf("%s: the record is %s", when, p.State)
				}
			}
			shown("during the delete")
			if n := drain(details); n != 1 {
				t.Errorf("%d events of the detail during the delete, want 1", n)
			}
			leave()
			if o := <-first; !errors.Is(o.err, context.Canceled) {
				t.Fatalf("the first caller got %+v", o)
			}
			gone, left := context.WithCancel(context.Background())
			left()
			if o := <-merge(gone); !errors.Is(o.err, context.Canceled) {
				t.Errorf("one that does not wait got %+v", o)
			}
			second := merge(context.Background())
			waitFor(t, "the second merge", func() bool {
				w.s.full.mergeLocks.mu.Lock()
				defer w.s.full.mergeLocks.mu.Unlock()
				return len(w.s.full.mergeLocks.m) == 1
			})
			release()
			o := <-second
			if o.err != nil || o.res.Message != tt.want || o.res.BranchDeleted != (tt.fail == nil) {
				t.Errorf("the second merge got %+v, want %q", o, tt.want)
			}
			if n := len(w.g.merges()); n != 1 {
				t.Errorf("%d merges sent", n)
			}
			shown("after it")
		})
	}
}

// A merge or a revert that GitHub took and answered with something unreadable is not sent again:
// a second revert would open another pull request. Nobody knows what came of it, so it is read
// again.
func TestUnreadableAnswerIsAnUnknownOutcome(t *testing.T) {
	ctx := context.Background()
	for _, tt := range []struct {
		name, op string
		do       func(*Store) error
		again    bool // a repeat is sent: it can do no harm
	}{
		{"merge", "MergePullRequest", func(s *Store) error {
			_, err := s.MergePullRequest(ctx, "o/r", 1, MergeRequest{Method: MergeSquash})
			return err
		}, false},
		{"revert", "RevertPullRequest", func(s *Store) error { _, err := s.RevertPullRequest(ctx, "o/r", 1); return err }, false},
		{"close", "ClosePullRequest", func(s *Store) error { _, err := s.SetPullRequestClosed(ctx, "o/r", 1, true); return err }, true},
		{"review request", "REST", func(s *Store) error {
			_, err := s.SetReviewRequest(ctx, "o/r", 1, ReviewRequest{Login: "lee", Requested: true})
			return err
		}, true},
	} {
		t.Run(tt.name, func(t *testing.T) {
			w := newWriteWorld(t)
			if tt.name == "revert" {
				w.g.edit("PR_1", func(p *PullRequest) { p.State, p.MergedAt = PullRequestMerged, w.t0 })
			}
			if _, err := w.s.FullPullRequest(ctx, "o/r", 1, true); err != nil {
				t.Fatal(err)
			}
			sent := 0
			w.w.setDoc(func(op, doc string, vars map[string]any) (json.RawMessage, error) {
				if op == tt.op {
					sent++
					return json.RawMessage(`{}`), nil
				}
				return w.g.respond(op, doc, vars)
			})
			w.w.body = func(string, string, any) any { sent++; return "?" }
			details := bus.Subscribe[PullRequestDetailUpdated](w.b, 16)
			err := tt.do(w.s)
			if err == nil || !strings.Contains(err.Error(), "could not be read") {
				t.Fatalf("err = %v", err)
			}
			e, ok := w.s.full.entry(fullKey{"o/r", 1})
			if !ok || !e.written || drain(details) != 1 {
				t.Errorf("the detail is not to be read again (cached %t, %+v)", ok, e.copyState)
			}
			w.asked(t)
			if tt.again {
				return
			}
			if again := tt.do(w.s); again == nil || again.Error() != err.Error() || sent != 1 {
				t.Errorf("a repeat: %v, %d sent; want the same error and nothing sent", again, sent)
			}
		})
	}
}

// asked checks that a poll comes soon.
func (w *writeWorld) asked(t *testing.T) {
	t.Helper()
	w.s.mu.Lock()
	defer w.s.mu.Unlock()
	if in := w.s.pollNext.Sub(w.clk.now()); in > pollDebounce {
		t.Errorf("the next poll is %v away", in)
	}
}

// A caller who stops waiting changes nothing of what follows a write.
func TestWriteFinishesWithoutItsCaller(t *testing.T) {
	for _, tt := range []struct {
		op     string
		do     func(context.Context, *Store) error
		number int
		merged bool
	}{
		{"AddPullRequestReview", func(ctx context.Context, s *Store) error {
			_, err := s.SubmitPullRequestReview(ctx, "o/r", 4, ReviewSubmission{Event: ReviewEventApprove})
			return err
		}, 4, false},
		{"AddComment", func(ctx context.Context, s *Store) error {
			_, err := s.AddPullRequestComment(ctx, "o/r", 4, "looked")
			return err
		}, 4, false},
		{"ClosePullRequest", func(ctx context.Context, s *Store) error {
			_, err := s.SetPullRequestClosed(ctx, "o/r", 1, true)
			return err
		}, 1, false},
		{"EnableAutoMerge", func(ctx context.Context, s *Store) error {
			_, err := s.SetPullRequestAutoMerge(ctx, "o/r", 1, AutoMergeChange{Enabled: true, Method: MergeSquash})
			return err
		}, 1, false},
		{"UpdatePullRequestBody", func(ctx context.Context, s *Store) error {
			_, err := s.SetPullRequestCheckbox(ctx, "o/r", 1, CheckboxChange{Text: "one", Checked: true})
			return err
		}, 1, false},
		{"REST", func(ctx context.Context, s *Store) error {
			_, err := s.SetReviewRequest(ctx, "o/r", 4, ReviewRequest{Login: "octocat", Requested: true})
			return err
		}, 4, false},
		{"RevertPullRequest", func(ctx context.Context, s *Store) error {
			_, err := s.RevertPullRequest(ctx, "o/r", 1)
			return err
		}, 1, true},
	} {
		t.Run(tt.op, func(t *testing.T) {
			w := newWriteWorld(t)
			if tt.merged {
				w.g.edit("PR_1", func(p *PullRequest) { p.State, p.MergedAt = PullRequestMerged, w.t0 })
			}
			if _, err := w.s.FullPullRequest(context.Background(), "o/r", tt.number, true); err != nil {
				t.Fatal(err)
			}
			before, _ := w.s.records.get(fullKey{"o/r", tt.number})
			details := bus.Subscribe[PullRequestDetailUpdated](w.b, 16)
			reached, release := w.hold(tt.op)
			defer release()
			ctx, leave := context.WithCancel(context.Background())
			done := make(chan error, 1)
			go func() { done <- tt.do(ctx, w.s) }()
			await(t, "the write", reached)
			leave()
			if err := <-done; !errors.Is(err, context.Canceled) {
				t.Fatalf("err = %v", err)
			}
			release()
			barrier(t, w.s)
			if n := drain(details); n != 1 {
				t.Errorf("%d events of the detail, want 1", n)
			}
			if p, _ := w.s.records.get(fullKey{"o/r", tt.number}); !tt.merged && !p.UpdatedAt.After(before.UpdatedAt) {
				t.Errorf("the record is still of %v", p.UpdatedAt)
			}
			w.asked(t)
		})
	}
}

// A read of GitHub that has not caught up with a write changes nothing of it, and neither does
// one that fails. The next one that has it counts again.
func TestDetailReadsAfterAWrite(t *testing.T) {
	ctx := context.Background()
	w := newWriteWorld(t)
	k := fullKey{"o/r", 4}
	if _, err := w.s.FullPullRequest(ctx, "o/r", 4, false); err != nil {
		t.Fatal(err)
	}
	var old json.RawMessage
	w.w.setDoc(func(op, doc string, vars map[string]any) (json.RawMessage, error) {
		data, err := w.g.respond(op, doc, vars)
		if op == "PullRequestFull" && err == nil {
			if old == nil {
				old = data
			}
			data = old // a replica that stands still
		}
		return data, err
	})
	if _, err := w.s.FullPullRequest(ctx, "o/r", 4, true); err != nil {
		t.Fatal(err)
	}
	if _, err := w.s.AddPullRequestComment(ctx, "o/r", 4, "looked"); err != nil {
		t.Fatal(err)
	}
	if _, err := w.s.SubmitPullRequestReview(ctx, "o/r", 4, ReviewSubmission{Event: ReviewEventComment, Body: "read"}); err != nil {
		t.Fatal(err)
	}
	check := func(when string) {
		t.Helper()
		e, _ := w.s.full.entry(k)
		if p := e.d.PullRequest; p.Comments != 4 || p.Reviews != 2 || len(p.LatestReviews) != 1 {
			t.Errorf("%s: %s", when, w.summary(p))
		}
		if got := detailOf(e.d); !strings.Contains(got, "said=[looked read] reviewers=[octocat COMMENTED asked=false]") {
			t.Errorf("%s: %s", when, got)
		}
	}
	check("with the reply")
	if _, err := w.s.FullPullRequest(ctx, "o/r", 4, true); err != nil {
		t.Fatal(err)
	}
	check("after an answer from before it")
	w.g.failNext("PullRequestFull", errors.New("no"))
	if d, err := w.s.FullPullRequest(ctx, "o/r", 4, true); err != nil || !d.FetchFailed {
		t.Errorf("the failed read: %+v, %v", d.FetchFailed, err)
	}
	check("after a read that failed")

	w.w.serve(w.g)
	w.g.edit("PR_4", func(p *PullRequest) { p.Comments, p.UpdatedAt = 1, p.UpdatedAt.Add(time.Second) }) // deleted since
	if d, err := w.s.FullPullRequest(ctx, "o/r", 4, true); err != nil || d.PullRequest.Comments != 1 || d.Refreshing {
		t.Errorf("after an answer that has what came since: %s, refreshing %t, %v", w.summary(d.PullRequest), d.Refreshing, err)
	}
}

// An answer may have one write and be from before the next. What somebody did in between is in
// it, and the first write does not hide it because the second one is recent.
func TestEachWriteGoesByItsOwnTime(t *testing.T) {
	t0 := time.Date(2026, 10, 8, 12, 0, 0, 0, time.UTC)
	now := t0
	rs := records{now: func() time.Time { return now }}
	k := fullKey{"o/r", 1}
	p := fakePR("PR_1", "o/r", 1, t0)
	rs.observe(k, readAnswer(p, 1, now))
	rs.write(k, ownWrite{state: PullRequestOpen, updatedAt: t0.Add(time.Second)})
	// Somebody closes it, and then the comment is made.
	rs.write(k, ownWrite{updatedAt: t0.Add(3 * time.Second), rest: []func(*PullRequest){func(p *PullRequest) { p.Comments = 1 }}})
	p.State, p.UpdatedAt = PullRequestClosed, t0.Add(2*time.Second)
	if got := rs.observe(k, readAnswer(p, 2, now)).pr; got.State != PullRequestClosed || got.Comments != 1 || !got.UpdatedAt.Equal(t0.Add(3*time.Second)) {
		t.Errorf("%s with %d comments at %v, want it closed with the comment", got.State, got.Comments, got.UpdatedAt.Sub(t0))
	}
	now = now.Add(mergeMarkTTL)
	p.UpdatedAt = t0.Add(2 * time.Second)
	if got := rs.observe(k, readAnswer(p, 3, now)).pr; got.Comments != 0 {
		t.Errorf("%d comments, want GitHub's after a while", got.Comments)
	}
}

// The pending requests that a review request left are in its answer, so the list of reviewers
// needs no request after it; only who has not come up before has no name there.
func TestReviewersAfterARequest(t *testing.T) {
	ctx := context.Background()
	w := newWriteWorld(t)
	w.g.detail.assignable = []ReviewerCandidate{{ID: "U_lee", Login: "lee", Name: "Lee"}}
	names := func() string {
		t.Helper()
		got, err := w.s.ReviewerCandidates(ctx, "o/r", 2, "")
		if err != nil {
			t.Fatal(err)
		}
		var out []string
		for _, c := range got.Candidates {
			out = append(out, fmt.Sprintf("%s %q %t", c.Login, c.Name, c.Requested))
		}
		return strings.Join(out, ", ")
	}
	names()
	for _, tt := range []struct {
		r     ReviewRequest
		want  string
		reads int
	}{
		{ReviewRequest{Login: "lee", Requested: true}, `lee "Lee" true, octocat "" true`, 0},
		{ReviewRequest{Login: "octocat"}, `lee "Lee" true`, 0},
		{ReviewRequest{Login: "stranger", Requested: true}, `lee "" true, stranger "" true`, 1}, // the fake names none
	} {
		from := w.w.count("ReviewerCandidates")
		if _, err := w.s.SetReviewRequest(ctx, "o/r", 2, tt.r); err != nil {
			t.Fatal(err)
		}
		if got := names(); got != tt.want {
			t.Errorf("after %+v: %s, want %s", tt.r, got, tt.want)
		}
		if n := w.w.count("ReviewerCandidates") - from; n != tt.reads {
			t.Errorf("after %+v: %d requests, want %d", tt.r, n, tt.reads)
		}
	}
}

// A read that waits in the queue behind a review request has what that leaves, and so has the one
// after it: neither asks GitHub.
func TestReviewersReadBehindARequest(t *testing.T) {
	ctx := t.Context()
	w := newWriteWorld(t)
	w.g.detail.assignable = []ReviewerCandidate{{ID: "U_lee", Login: "lee", Name: "Lee"}}
	read := func() string {
		got, err := w.s.ReviewerCandidates(ctx, "o/r", 2, "")
		if err != nil {
			t.Error(err)
		}
		var out []string
		for _, c := range got.Candidates {
			out = append(out, c.Login)
		}
		return strings.Join(out, " ")
	}
	read()
	from := w.w.count("ReviewerCandidates")
	writing, write := make(chan struct{}), make(chan struct{})
	w.w.setAnswer(func(string, string) error {
		close(writing)
		<-write
		return nil
	})
	var wg sync.WaitGroup
	wg.Go(func() {
		if _, err := w.s.SetReviewRequest(ctx, "o/r", 2, ReviewRequest{Login: "lee", Requested: true}); err != nil {
			t.Error(err)
		}
	})
	<-writing
	var behind string
	wg.Go(func() { behind = read() })
	waitFor(t, "the read to queue", func() bool {
		w.s.mu.Lock()
		defer w.s.mu.Unlock()
		return len(w.s.queue) == 1
	})
	close(write)
	wg.Wait()
	if after := read(); behind != "lee octocat" || after != behind {
		t.Errorf("the read behind the request: %q, the next one: %q; want lee octocat", behind, after)
	}
	if n := w.w.count("ReviewerCandidates") - from; n != 0 {
		t.Errorf("GitHub was asked %d times, want 0", n)
	}
}

// A review answers the request for it, so what is pending after it needs no request either, as
// long as GitHub counts as many. A request needs none also when the list itself is out of date.
func TestReviewersAfterAReview(t *testing.T) {
	ctx := context.Background()
	for _, tt := range []struct {
		name    string
		pending []string
		since   func(*writeWorld) // after the list was read
		do      func(*Store) error
		want    string
		reads   int
	}{
		{name: "the only one", pending: []string{"octocat"}},
		{name: "one of two", pending: []string{"octocat", "lee"}, want: "lee"},
		{name: "a team stays", pending: []string{"octocat", "o/core"}, want: "o/core"},
		{name: "nobody asked for it", pending: []string{"lee"}, want: "lee"},
		{name: "somebody else was asked since", pending: []string{"octocat"}, want: "lee", reads: 1, since: func(w *writeWorld) {
			w.g.edit("PR_2", func(p *PullRequest) { p.ReviewRequests = []string{"octocat", "lee"} })
		}},
		{name: "out of date", pending: []string{"octocat", "lee"}, want: "lee", reads: 1, since: func(w *writeWorld) {
			w.s.reviewers.invalidatePR(fullKey{"o/r", 2})
		}},
		{name: "out of date, and none is left", pending: []string{"octocat"}, since: func(w *writeWorld) {
			w.s.reviewers.invalidatePR(fullKey{"o/r", 2})
		}},
		{name: "a request when out of date", pending: []string{"octocat"}, want: "lee octocat", since: func(w *writeWorld) {
			w.s.reviewers.invalidatePR(fullKey{"o/r", 2})
		}, do: func(s *Store) error {
			_, err := s.SetReviewRequest(ctx, "o/r", 2, ReviewRequest{Login: "lee", Requested: true})
			return err
		}},
	} {
		t.Run(tt.name, func(t *testing.T) {
			w := newWriteWorld(t)
			w.g.detail.assignable = []ReviewerCandidate{{ID: "U_lee", Login: "lee", Name: "Lee"}}
			w.g.edit("PR_2", func(p *PullRequest) { p.ReviewRequests = tt.pending })
			list := func() string {
				t.Helper()
				got, err := w.s.ReviewerCandidates(ctx, "o/r", 2, "")
				if err != nil {
					t.Fatal(err)
				}
				var out []string
				for _, c := range got.Candidates {
					out = append(out, c.Login)
				}
				return strings.Join(out, " ")
			}
			list()
			if tt.since != nil {
				tt.since(w)
			}
			from := w.w.count("ReviewerCandidates")
			do := tt.do
			if do == nil {
				do = func(s *Store) error {
					_, err := s.SubmitPullRequestReview(ctx, "o/r", 2, ReviewSubmission{Event: ReviewEventApprove})
					return err
				}
			}
			if err := do(w.s); err != nil {
				t.Fatal(err)
			}
			if got := list(); got != tt.want {
				t.Errorf("%q, want %q", got, tt.want)
			}
			if n := w.w.count("ReviewerCandidates") - from; n != tt.reads {
				t.Errorf("%d requests, want %d", n, tt.reads)
			}
		})
	}
}

// What a pull request says of the searches, and what it leaves open.
func TestMembership(t *testing.T) {
	t0 := time.Date(2026, 10, 8, 12, 0, 0, 0, time.UTC)
	v := viewpoint{login: "Octocat", tracked: map[string]bool{"o/r": true}, now: t0}
	by := []Review{{Author: "octocat", State: "COMMENTED"}}
	ten := slices.Repeat([]string{"lee"}, detailNodes)
	for _, tt := range []struct {
		name     string
		edit     func(*PullRequest)
		reviewed bool
		want     string
	}{
		{"nobody asked", func(*PullRequest) {}, false, "authored- merged- project_merged- project_open+ review- reviewed-"},
		{"asked", func(p *PullRequest) { p.ReviewRequests = []string{"octocat"} }, false,
			"authored- merged- project_merged- project_open- review+"}, // GitHub hides an earlier review
		{"a team asked", func(p *PullRequest) { p.ReviewRequests = []string{"o/team"} }, false, "authored- merged- project_merged- reviewed-"},
		{"reviewed, a team asked", func(p *PullRequest) { p.ReviewRequests, p.LatestReviews = []string{"o/team"}, by }, false,
			"authored- merged- project_merged- project_open- reviewed+"},
		{"reviewed by the searches alone", func(*PullRequest) {}, true, "authored- merged- project_merged- project_open- review- reviewed+"},
		{"more asked than are read", func(p *PullRequest) { p.ReviewRequests = ten }, false, "authored- merged- project_merged- reviewed-"},
		{"never read whole", func(p *PullRequest) { p.Partial = true }, false, "authored- merged- project_merged-"},
		{"one's own, reviewed", func(p *PullRequest) { p.Author, p.LatestReviews = "octocat", by }, false,
			"authored+ merged- project_merged- project_open- review- reviewed-"},
		{"not tracked", func(p *PullRequest) { p.Repo = "o/s" }, false, "authored- merged- project_merged- project_open- review- reviewed-"},
		{"another's, merged", func(p *PullRequest) { p.State, p.MergedAt = PullRequestMerged, t0 }, false, // who is assigned?
			"authored- project_merged+ project_open- review- reviewed-"},
		{"merged long ago", func(p *PullRequest) { p.State, p.MergedAt = PullRequestMerged, t0.Add(-recentlyMergedWindow) }, true,
			"authored- merged- project_merged- project_open- review- reviewed-"},
		{"closed", func(p *PullRequest) { p.State = PullRequestClosed }, true, "authored- merged- project_merged- project_open- review- reviewed-"},
	} {
		t.Run(tt.name, func(t *testing.T) {
			p := fakePR("PR_1", "o/r", 1, t0)
			p.Author = "kim"
			tt.edit(&p)
			var got []string
			in := v.membership(p, tt.reviewed)
			for _, section := range slices.Sorted(maps.Keys(in)) {
				got = append(got, section+map[bool]string{true: "+", false: "-"}[in[section]])
			}
			if s := strings.Join(got, " "); s != tt.want {
				t.Errorf("%s, want %s", s, tt.want)
			}
		})
	}
}

// A search lists the first of what it counts. A write to one further down does not count it
// twice.
func TestMarksOfListsCutShort(t *testing.T) {
	t0 := time.Date(2026, 10, 8, 12, 0, 0, 0, time.UTC)
	other, p := fakePR("PR_2", "o/r", 2, t0), fakePR("PR_1", "o/r", 1, t0)
	other.Author, p.Author = "kim", "kim"
	k, v := fullKey{"o/r", 1}, viewpoint{login: "octocat", now: t0}
	for _, tt := range []struct {
		name   string
		latest []Review // before
		total  int
	}{
		{"reviewed before", []Review{{Author: "octocat", State: "COMMENTED"}}, 40},
		{"not reviewed before", nil, 41},
	} {
		t.Run(tt.name, func(t *testing.T) {
			polled := polledLists{dashboard: Dashboard{FetchedAt: t0, Reviewed: []PullRequest{other}, ReviewedListed: 1, ReviewedTotal: 40}}
			was := p
			was.LatestReviews = tt.latest
			now := p
			now.LatestReviews = []Review{{Author: "octocat", State: "APPROVED"}}
			ms := listMarks{}
			ms.set(k, p.ID, reviewLists, v.membership(was, false), polled, t0)
			ms[k].place(now, v)
			d := ms.shownDashboard(polled)
			if len(d.Reviewed) != 2 || d.ReviewedTotal != tt.total {
				t.Errorf("%d listed of %d, want 2 of %d", len(d.Reviewed), d.ReviewedTotal, tt.total)
			}
		})
	}
}

// Closed and open again before any search had the close: the searches agree at once, and then
// find the close, which must not take the pull request out of the lists.
func TestMarkOutlastsAnEarlierWrite(t *testing.T) {
	t0 := time.Date(2026, 10, 8, 12, 0, 0, 0, time.UTC)
	p := fakePR("PR_1", "o/r", 1, t0)
	k, v := fullKey{"o/r", 1}, viewpoint{login: p.Author, now: t0}
	has := polledLists{dashboard: Dashboard{FetchedAt: t0, Authored: []PullRequest{p}, AuthoredTotal: 1}}
	without := polledLists{dashboard: Dashboard{FetchedAt: t0}}
	ms := listMarks{}
	ms.set(k, p.ID, stateLists, v.membership(p, false), has, t0)
	for i, step := range []struct {
		polled polledLists
		marked bool
	}{{has, true}, {without, true}, {has, false}} {
		if m := ms[k]; m != nil {
			m.place(p, v)
		}
		ms.settle(step.polled, searchedDashboard, t0)
		if d := ms.shownDashboard(step.polled); len(d.Authored) != 1 || d.AuthoredTotal != 1 {
			t.Errorf("poll %d: %d listed of %d, want it there", i+1, len(d.Authored), d.AuthoredTotal)
		}
		if m := ms[k]; (m != nil && !m.dashboard.done) != step.marked {
			t.Errorf("poll %d: marked = %v, want %v", i+1, !step.marked, step.marked)
		}
	}
}

// What a write put into the lists stands against searches that trail it, not against what
// somebody does to the pull request on GitHub after it, also when no search finds it by then.
func TestLaterChangeOnGitHubWins(t *testing.T) {
	ctx := context.Background()
	for _, tt := range []struct {
		name   string
		number int
		do     func(*Store) error
		lists  string // before somebody closes it
	}{
		{"reopened", 6, func(s *Store) error { _, err := s.SetPullRequestClosed(ctx, "o/r", 6, false); return err }, "open 4,6/2"},
		{"approved", 2, func(s *Store) error {
			_, err := s.SubmitPullRequestReview(ctx, "o/r", 2, ReviewSubmission{Event: ReviewEventApprove})
			return err
		}, "reviewed 2,5/2"},
	} {
		t.Run(tt.name, func(t *testing.T) {
			w := newWriteWorld(t)
			if err := tt.do(w.s); err != nil {
				t.Fatal(err)
			}
			if got := w.lists(); !strings.Contains(got, tt.lists) {
				t.Fatalf("after the write: %s, want %s", got, tt.lists)
			}
			id := fmt.Sprintf("PR_%d", tt.number)
			w.g.edit(id, func(p *PullRequest) { p.State, p.UpdatedAt = PullRequestClosed, p.UpdatedAt.Add(time.Minute) })
			for section := range w.g.sections {
				w.g.sections[section] = slices.DeleteFunc(slices.Clone(w.g.sections[section]), func(in string) bool { return in == id })
			}
			w.poll(t)
			if got := w.listed(tt.number); len(got) > 0 {
				t.Errorf("closed on GitHub since, and still listed as %v", got)
			}
		})
	}
}

// The first full read of a pull request that is shown already says so when it found something
// else than what is shown, and only then. Whoever reads it on that takes the copy, so that one
// read does not lead to the next.
func TestFirstReadTellsWhatIsNew(t *testing.T) {
	ctx := context.Background()
	for _, tt := range []struct {
		name   string
		number int
		edit   func(*PullRequest)
		want   int
	}{
		{"its checks moved since the poll", 1, func(p *PullRequest) { p.Checks = CheckRollup{State: RollupFailure, Total: 2, Passed: 1, Failed: 1} }, 1},
		{"nothing moved", 1, func(*PullRequest) {}, 0},
		{"nobody shows it", 6, func(*PullRequest) {}, 0},
	} {
		t.Run(tt.name, func(t *testing.T) {
			w := newWriteWorld(t)
			w.g.edit(fmt.Sprintf("PR_%d", tt.number), tt.edit)
			details := bus.Subscribe[PullRequestDetailUpdated](w.b, 16)
			defer details.Close()
			before := w.w.count("PullRequestFull")
			for range 2 {
				if _, err := w.s.FullPullRequest(ctx, "o/r", tt.number, false); err != nil {
					t.Fatal(err)
				}
			}
			var told []PullRequestDetailUpdated
			for len(details.C()) > 0 {
				told = append(told, <-details.C())
			}
			if len(told) != tt.want || tt.want > 0 && told[0] != (PullRequestDetailUpdated{Slug: "o/r", Number: tt.number}) {
				t.Errorf("told %+v, want %d", told, tt.want)
			}
			if n := w.w.count("PullRequestFull") - before; n != 1 {
				t.Errorf("%d requests, want 1", n)
			}
		})
	}
}
