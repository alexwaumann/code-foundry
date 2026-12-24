package gh

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"sync"
	"testing"
	"time"

	"github.com/alexwaumann/code-foundry/internal/bus"
)

// FastPollWorld is fastPollWorld for tests with the daemon's handlers, which import gh.
type FastPollWorld struct{ w fastPollWorld }

func NewFastPollWorld(t *testing.T) FastPollWorld { return FastPollWorld{newFastPollWorld(t)} }

func (w FastPollWorld) Store() *Store { return w.w.s }
func (w FastPollWorld) Bus() *bus.Bus { return w.w.b }

// FastPoll has n of the twelve checks of o/r#1 passed and the fast poll see it.
func (w FastPollWorld) FastPoll(t *testing.T, n int) {
	w.w.passed(n)
	onWorker(t, w.w.s, w.w.s.hotPoll)
}

// NewFakeGitHub is a GitHub for tests with the whole daemon. It has o/web: #1 is of the user's,
// with two tasks in it, and #2 of kim's, who asks them for a review. #90 is there once the
// stand-in for `gh pr create` has made the file opened, and a comment of kim's on #1 once there
// is the file commented.
func NewFakeGitHub() func(*Options) {
	g := newFakeGitHub()
	g.setRepo("o/web", &fakeRepo{branch: "main", sha: "m1", rollup: CheckRollup{State: RollupSuccess, Total: 1, Passed: 1}})
	g.detail.assignable = []ReviewerCandidate{{ID: "U_kim", Login: "kim"}}
	opened := time.Date(2026, 10, 14, 12, 0, 0, 0, time.UTC) // the day before the fake's answers to writes
	mine, theirs := fakePR("PR_1", "o/web", 1, opened), fakePR("PR_2", "o/web", 2, opened)
	mine.HeadRef, theirs.HeadRef = "feature", "theirs"
	theirs.Author, theirs.ReviewRequests = "kim", []string{"octocat"}
	g.addPR(mine, sectionAuthored, sectionProjectOpen)
	g.addPR(theirs, sectionReview, sectionProjectOpen)
	g.setBranch("o/web", "feature", "PR_1")
	g.setBranch("o/web", "theirs", "PR_2")
	g.setBody("PR_1", "- [ ] One\n- [ ] Two")
	g.detail.named = true
	return func(o *Options) {
		o.Runner = byHand{&fakeWriter{fakeRunner: (&fakeRunner{}).serve(g), body: g.requestOp}, g}
		o.MinGap, o.UserGap = time.Microsecond, time.Microsecond
	}
}

type byHand struct {
	*fakeWriter
	g *fakeGitHub
}

// said reports that the file is there, once.
func (o byHand) said(name string) bool {
	return os.Remove(filepath.Join(os.Getenv("HOME"), "fake", name)) == nil
}

func (o byHand) GraphQL(ctx context.Context, q string, vars map[string]any) (json.RawMessage, error) {
	if o.said("opened") {
		o.g.mu.Lock()
		o.g.openPR("o/web", 90, "side")
		o.g.mu.Unlock()
	}
	if o.said("commented") {
		o.g.addComment("PR_1", "Look")
		o.g.edit("PR_1", func(p *PullRequest) { p.Comments++; p.UpdatedAt = p.UpdatedAt.Add(time.Second) })
	}
	// An answer takes its time, as GitHub's does. So a reply that comes before the page has what
	// the action did, because that is asked for again, does so each time.
	time.Sleep(5 * time.Millisecond)
	return o.fakeWriter.GraphQL(ctx, q, vars)
}

// CheckGate is NewFakeGitHub with the one check of o/web#1 queued, one pending of one, until
// Run starts it: the counts stay the same. Hold has GitHub's next answer to an operation, as it
// was when asked for, wait until Release.
type CheckGate struct {
	mu            sync.Mutex
	g             *fakeGitHub
	op            string
	held, release chan struct{}
	released      sync.Once
}

func NewCheckGate() (func(*Options), *CheckGate) {
	gate, config := &CheckGate{}, NewFakeGitHub()
	return func(o *Options) {
		config(o)
		h := o.Runner.(byHand)
		h.g.setCheckStatus(string(StatusQueued))
		h.g.edit("PR_1", func(p *PullRequest) { p.Checks = CheckRollup{State: RollupPending, Total: 1, Pending: 1} })
		gate.mu.Lock()
		gate.g = h.g
		gate.mu.Unlock()
		h.fakeRunner.setDoc(func(op, doc string, vars map[string]any) (json.RawMessage, error) {
			data, err := h.g.respond(op, doc, vars)
			gate.mu.Lock()
			hold := op == gate.op
			if hold {
				gate.op = ""
			}
			held, release := gate.held, gate.release
			gate.mu.Unlock()
			if hold {
				close(held)
				<-release
			}
			return data, err
		})
	}, gate
}

// Run has the check run, as it goes from the queue to a runner.
func (c *CheckGate) Run() { c.Set(StatusInProgress) }

// Set gives the check the status st.
func (c *CheckGate) Set(st CheckStatus) {
	c.mu.Lock()
	g := c.g
	c.mu.Unlock()
	g.setCheckStatus(string(st))
}

// Hold has the next answer to op wait until Release. The channel is closed once GitHub answered.
func (c *CheckGate) Hold(op string) <-chan struct{} {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.op, c.held, c.release = op, make(chan struct{}), make(chan struct{})
	return c.held
}

// Release lets the answer held go, once.
func (c *CheckGate) Release() {
	c.mu.Lock()
	release := c.release
	c.mu.Unlock()
	c.released.Do(func() { close(release) })
}

// AskedGitHub is NewFakeGitHub that tells what was asked of GitHub: asked gives the
// operations since its last call.
func AskedGitHub() (config func(*Options), asked func() []string) {
	fake := NewFakeGitHub()
	var mu sync.Mutex
	var r *fakeRunner
	from := 0
	return func(o *Options) {
			fake(o)
			mu.Lock()
			r = o.Runner.(byHand).fakeRunner
			mu.Unlock()
		}, func() []string {
			mu.Lock()
			defer mu.Unlock()
			calls, _ := r.snapshot()
			var out []string
			for _, c := range calls[min(from, len(calls)):] {
				out = append(out, c.op)
			}
			from = len(calls)
			return out
		}
}
