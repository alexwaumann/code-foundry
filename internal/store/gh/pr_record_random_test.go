package gh

import (
	"context"
	"encoding/json"
	"fmt"
	"math/rand"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/alexwaumann/code-foundry/internal/bus"
)

// Random sequences of what can happen to a pull request: edits on GitHub, with and without a
// later updatedAt, changes made here, and polls, fast polls and reads, also with answers that
// overlap. Whatever the order, nothing that a client sees changes without its event, the
// announced changes follow from one another, and once it is quiet everything shows what
// GitHub has, with no request but the polls. A failure prints its steps; the seed repeats
// them. Raise the number of seeds to look for more.
func TestRandomSequences(t *testing.T) {
	const seeds = 30
	for seed := range int64(seeds) {
		t.Run(fmt.Sprint(seed), func(t *testing.T) {
			t.Parallel()
			newRandomWorld(t, seed).run()
		})
	}
}

type randomWorld struct {
	fastPollWorld
	t     *testing.T
	clk   *stepClock
	rnd   *rand.Rand
	steps []string

	dash     *bus.Subscription[DashboardUpdated]
	branches *bus.Subscription[BranchPullRequestsUpdated]
	details  *bus.Subscription[PullRequestDetailUpdated]
	changes  *bus.Subscription[PullRequestChanged]
	// What clients have been told of so far, and the values that the changes ended in.
	dashSaw, branchSaw, detailSaw string
	announced                     map[ChangeKind]string

	// What is made here only grows, so nothing may ever show less of it.
	comments, reviews int

	mu    sync.Mutex
	holds map[string]*heldAnswer // by operation
}

// heldAnswer stops one request, before or after GitHub makes its answer.
type heldAnswer struct {
	after            bool
	reached, release chan struct{}
}

func newRandomWorld(t *testing.T, seed int64) *randomWorld {
	w := &randomWorld{t: t, clk: &stepClock{}, rnd: rand.New(rand.NewSource(seed)), holds: map[string]*heldAnswer{}}
	w.fastPollWorld = newFastPollWorld(t, func(o *Options) {
		o.DetailTTL, o.MinGap, o.UserGap = time.Nanosecond, time.Microsecond, time.Microsecond
		o.Now = w.clk.now // a write asks for a poll soon, and only the steps poll here
	})
	w.dash = bus.Subscribe[DashboardUpdated](w.b, 1024)
	w.branches = bus.Subscribe[BranchPullRequestsUpdated](w.b, 1024)
	w.details = bus.Subscribe[PullRequestDetailUpdated](w.b, 1024)
	w.changes = bus.Subscribe[PullRequestChanged](w.b, 1024)
	answer := answerPullRequest(w.g)
	w.f.setDoc(func(op, doc string, vars map[string]any) (json.RawMessage, error) {
		w.stop(op, false)
		if op == "Poll" { // the searches are for open ones
			open := []string{}
			if onGitHub(w.g).State == PullRequestOpen {
				open = append(open, "PR_a")
			}
			w.g.mu.Lock()
			w.g.sections[sectionAuthored], w.g.sections[sectionProjectOpen] = open, open
			w.g.mu.Unlock()
		}
		data, err := answer(op, doc, vars)
		w.stop(op, true)
		return data, err
	})
	w.dashSaw, w.branchSaw, w.detailSaw = w.dashRow(), w.branchRow(), w.detailRow()
	w.announced = ends(onGitHub(w.g))
	return w
}

func (w *randomWorld) hold(op string) *heldAnswer {
	h := &heldAnswer{w.rnd.Intn(2) == 0, make(chan struct{}), make(chan struct{})}
	w.mu.Lock()
	defer w.mu.Unlock()
	w.holds[op] = h
	return h
}

func (w *randomWorld) stop(op string, after bool) {
	w.mu.Lock()
	h := w.holds[op]
	if h == nil || h.after != after {
		w.mu.Unlock()
		return
	}
	delete(w.holds, op)
	w.mu.Unlock()
	close(h.reached)
	<-h.release
}

func (w *randomWorld) say(f string, a ...any) { w.steps = append(w.steps, fmt.Sprintf(f, a...)) }

func (w *randomWorld) fail(f string, a ...any) {
	w.t.Helper()
	w.t.Fatalf("%s\n  %s", fmt.Sprintf(f, a...), strings.Join(w.steps, "\n  "))
}

// seen is what a client sees of p.
func seen(p PullRequest) string {
	s := fmt.Sprintf("%s %s %q %s %+v comments %d reviews %d", p.UpdatedAt.Format("04:05"), p.State, p.Title, p.HeadSHA[34:], p.Checks, p.Comments, p.Reviews)
	if p.State == PullRequestOpen {
		s += fmt.Sprintf(" draft %v %s %s %s", p.Draft, p.ReviewDecision, p.Mergeable, p.MergeStateStatus)
	}
	return s
}

func (w *randomWorld) dashRow() string {
	for _, p := range w.s.Snapshot().Dashboard.Authored {
		if p.ID == "PR_a" {
			return seen(p)
		}
	}
	return ""
}

func (w *randomWorld) branchRow() string {
	got, err := w.s.BranchPullRequests(context.Background(), "o/r", w.head)
	if err != nil || len(got.PullRequests) != 1 {
		w.fail("the branch has %+v, %v", got, err)
	}
	return seen(got.PullRequests[0])
}

func (w *randomWorld) detailRow() string {
	e, ok := w.s.full.entry(fullKey{"o/r", 1})
	if !ok {
		return ""
	}
	p := e.d.PullRequest
	if shown := e.d.Commits[len(e.d.Commits)-1].SHA; p.HeadSHA != shown {
		w.fail("the detail says %s and has the commits up to %s", p.HeadSHA, shown)
	}
	if now, _ := w.s.records.get(fullKey{"o/r", 1}); now.HeadSHA != p.HeadSHA && !e.stale {
		w.fail("the detail of %s counts as current, with %s pushed", p.HeadSHA, now.HeadSHA)
	}
	return seen(p)
}

// ends is what the announced changes have to end in for p.
func ends(p PullRequest) map[ChangeKind]string {
	return map[ChangeKind]string{
		ChangeChecks: fmt.Sprint(p.Checks), ChangeHeadPushed: p.HeadSHA, ChangeTitle: p.Title,
		ChangeDraft: fmt.Sprint(p.Draft), ChangeClosed: string(p.State),
	}
}

// check compares what clients see with what they were told, after everything under way.
func (w *randomWorld) check() {
	w.t.Helper()
	settleWorker(w.t, w.s)
	w.clk.advance(time.Millisecond)
	if p, _ := w.s.records.get(fullKey{"o/r", 1}); p.Comments < w.comments || p.Reviews < w.reviews {
		w.fail("%d comments and %d reviews, after %d and %d", p.Comments, p.Reviews, w.comments, w.reviews)
	}
	if e, ok := w.s.full.entry(fullKey{"o/r", 1}); ok && len(e.d.Comments) < w.comments {
		w.fail("the detail has %d comments of %d", len(e.d.Comments), w.comments)
	}
	for _, v := range []struct {
		what   string
		saw    *string
		now    string
		events int
	}{
		{"dashboard", &w.dashSaw, w.dashRow(), drain(w.dash)},
		{"branch list", &w.branchSaw, w.branchRow(), drain(w.branches)},
		{"detail", &w.detailSaw, w.detailRow(), drain(w.details)},
	} {
		if v.events == 0 && *v.saw != "" && v.now != *v.saw {
			w.fail("the %s changed without an event:\n  %s\n  %s\n", v.what, *v.saw, v.now)
		}
		*v.saw = v.now
	}
	for _, e := range changedEvents(w.changes) {
		for _, c := range e.Changes {
			kind, was, now := c.Kind, "", ""
			switch c.Kind {
			case ChangeChecks:
				was, now = fmt.Sprint(c.OldChecks), fmt.Sprint(c.NewChecks)
			case ChangeHeadPushed:
				was, now = c.OldHeadSHA, c.NewHeadSHA
			case ChangeTitle:
				was, now = c.OldTitle, c.NewTitle
			case ChangeDraft:
				was, now = fmt.Sprint(c.OldDraft), fmt.Sprint(c.NewDraft)
			case ChangeClosed, ChangeReopened:
				kind, was, now = ChangeClosed, string(c.OldState), string(c.NewState)
			default:
				continue
			}
			w.say("  announced %s: %s to %s", c.Kind, was, now)
			if w.announced[kind] != was {
				w.fail("announced %s from %s, and the last one ended in %s", c.Kind, was, w.announced[kind])
			}
			w.announced[kind] = now
		}
	}
}

// edit is somebody's on GitHub. One of the checks or of the mergeability moves no updatedAt.
func (w *randomWorld) edit() {
	what := w.rnd.Intn(8)
	w.g.edit("PR_a", func(p *PullRequest) {
		if what > 2 {
			p.UpdatedAt = p.UpdatedAt.Add(time.Second)
		}
		switch open := p.State == PullRequestOpen; {
		case what == 3:
			p.Title = fmt.Sprint("title ", w.rnd.Intn(1000))
		case what == 4 && open:
			p.Draft = !p.Draft
		case what == 5 && open:
			p.HeadSHA = fmt.Sprintf("%040d", w.rnd.Intn(100000))
			p.Mergeable, p.MergeStateStatus = MergeableUnknown, "UNKNOWN"
		case what == 6 && open:
			p.ReviewDecision = []ReviewDecision{ReviewApproved, ReviewRequired, ReviewChangesRequested}[w.rnd.Intn(3)]
		case what == 7 && open:
			p.State = PullRequestClosed
		case what == 7:
			p.State = PullRequestOpen
		default:
			n := w.rnd.Intn(12)
			p.Checks = CheckRollup{State: RollupPending, Total: 12, Passed: n, Pending: 12 - n}
		}
	})
	w.say("GitHub: %s", seen(onGitHub(w.g)))
}

// resolve has GitHub know the mergeability of a push. It comes after the first poll that
// could see the push, so that only asking again finds it, and well before the polls give up.
func (w *randomWorld) resolve() {
	if p := onGitHub(w.g); p.State != PullRequestOpen || !unresolved(p) {
		return
	}
	w.g.edit("PR_a", func(p *PullRequest) {
		p.Mergeable, p.MergeStateStatus = MergeableMergeable, "BLOCKED"
		if w.rnd.Intn(2) == 0 {
			p.Mergeable, p.MergeStateStatus = MergeableConflicting, "DIRTY"
		}
	})
	w.say("GitHub: %s", seen(onGitHub(w.g)))
}

func (w *randomWorld) poll() {
	w.say("poll")
	pollOnce(w.t, w.s, w.f)
	w.resolve()
}

func (w *randomWorld) read() {
	ctx := context.Background()
	switch w.rnd.Intn(4) {
	case 0:
		w.say("refresh of the detail")
		_, _ = w.s.FullPullRequest(ctx, "o/r", 1, true)
	case 1:
		w.say("detail")
		_, _ = w.s.FullPullRequest(ctx, "o/r", 1, false)
	case 2:
		w.say("light read")
		_, _ = w.s.PullRequest(ctx, "o/r", 1)
	case 3:
		w.say("lookup")
		_, _ = w.s.LookupPullRequest(ctx, "o/r", 1)
	}
}

// write is a change made here.
func (w *randomWorld) write() {
	ctx, p := context.Background(), onGitHub(w.g)
	var err error
	switch text := fmt.Sprint("text ", len(w.steps)); w.rnd.Intn(4) {
	case 0:
		_, err = w.s.SetPullRequestDraft(ctx, "o/r", 1, !p.Draft)
	case 1:
		_, err = w.s.SetPullRequestClosed(ctx, "o/r", 1, p.State == PullRequestOpen)
	case 2:
		_, err = w.s.AddPullRequestComment(ctx, "o/r", 1, text)
	case 3:
		_, err = w.s.SubmitPullRequestReview(ctx, "o/r", 1, ReviewSubmission{Event: ReviewEventComment, Body: text})
	}
	now := onGitHub(w.g)
	w.comments, w.reviews = now.Comments, now.Reviews
	w.say("made here (%v): %s", err, seen(now))
}

// writeInPoll has a change made here run between two requests of a poll: what the poll asked
// before is applied after it.
func (w *randomWorld) writeInPoll() {
	w.edit()
	h := w.hold("Poll")
	polled, wrote := make(chan struct{}), make(chan struct{})
	go func() { defer close(polled); _ = w.s.Refresh(context.Background(), "o/any") }()
	await(w.t, "the poll", h.reached)
	w.say("poll under way, answered %v", h.after)
	go func() { defer close(wrote); w.write() }()
	waitFor(w.t, "the write in the queue", func() bool {
		select {
		case <-wrote:
			return true
		default:
		}
		w.s.mu.Lock()
		defer w.s.mu.Unlock()
		return len(w.s.queue) > 0
	})
	close(h.release)
	await(w.t, "the write", wrote)
	await(w.t, "the poll", polled)
	w.resolve()
}

// overlap has a read and a poll under way together, with edits between their answers.
func (w *randomWorld) overlap() {
	ctx := context.Background()
	start := func(op string, fn func()) (*heldAnswer, <-chan struct{}) {
		w.s.mu.Lock()
		w.s.allowance = gapAllowance{} // or the read would wait for the poll
		w.s.mu.Unlock()
		h, done := w.hold(op), make(chan struct{})
		go func() { defer close(done); fn() }()
		select {
		case <-h.reached:
			w.say("%s under way, answered %v", op, h.after)
		case <-done: // it needed no request
		}
		return h, done
	}
	end := func(op string, h *heldAnswer, done <-chan struct{}) {
		close(h.release)
		await(w.t, op, done)
		w.mu.Lock()
		delete(w.holds, op)
		w.mu.Unlock()
		w.say("%s landed", op)
	}
	w.resolve()
	poll, polled := start("Poll", func() { _ = w.s.Refresh(ctx, "o/any") })
	if w.rnd.Intn(2) == 0 {
		w.edit()
	}
	op, fn := "PullRequestFull", func() { _, _ = w.s.FullPullRequest(ctx, "o/r", 1, true) }
	if w.rnd.Intn(2) == 0 {
		op, fn = "PullRequest", func() { _, _ = w.s.LookupPullRequest(ctx, "o/r", 1) }
	}
	read, done := start(op, fn)
	for range w.rnd.Intn(3) {
		w.edit()
	}
	end("Poll", poll, polled)
	switch w.rnd.Intn(3) {
	case 0:
		w.edit()
	case 1:
		w.edit()
		_ = w.s.Refresh(ctx, "o/any")
		w.say("poll")
	}
	end(op, read, done)
}

func (w *randomWorld) run() {
	for range 30 {
		switch w.rnd.Intn(12) {
		case 0, 1, 2, 3:
			w.edit()
		case 4, 5:
			w.poll()
		case 6:
			w.say("fast poll")
			onWorker(w.t, w.s, w.s.hotPoll)
		case 7, 8:
			w.read()
		case 9:
			w.write()
			_, _ = w.s.FullPullRequest(context.Background(), "o/r", 1, false) // as the panel does
		case 10:
			w.writeInPoll()
		default:
			w.overlap()
		}
		w.check()
	}
	for range 4 { // one may have an old answer, and GitHub may be computing the mergeability
		w.poll()
		w.check()
	}
	_, _ = w.s.FullPullRequest(context.Background(), "o/r", 1, false)
	w.check()

	p := onGitHub(w.g)
	if w.branchSaw != seen(p) || w.detailSaw != seen(p) || w.dashSaw != seen(p) && (p.State == PullRequestOpen || w.dashSaw != "") {
		w.fail("at the end GitHub has\n  %s\nthe dashboard, the branch list and the detail\n  %s\n  %s\n  %s\n", seen(p), w.dashSaw, w.branchSaw, w.detailSaw)
	}
	if p.State != PullRequestOpen {
		w.announced[ChangeDraft] = fmt.Sprint(p.Draft) // nobody hears of a closed one's
	}
	for kind, want := range ends(p) {
		if w.announced[kind] != want {
			w.fail("GitHub has %s for %s, and the last one announced ended in %s", want, kind, w.announced[kind])
		}
	}
	from := w.f.ncalls()
	pollOnce(w.t, w.s, w.f)
	for _, op := range w.f.opsSince(from) {
		if op != "Poll" {
			w.fail("nothing changes, and a poll asks for %s", op)
		}
	}
}
