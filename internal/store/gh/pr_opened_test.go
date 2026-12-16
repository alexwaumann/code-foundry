package gh

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"testing"
	"time"

	"github.com/alexwaumann/code-foundry/internal/bus"
)

// newOpenWorld is newWriteWorld with #1 merged, for reverts.
func newOpenWorld(t *testing.T) *writeWorld {
	t.Helper()
	w := newWriteWorld(t)
	w.g.mu.Lock()
	w.g.detail.now = w.clk.now
	p := w.g.prs["PR_1"]
	p.State, p.MergedAt = PullRequestMerged, w.clk.now()
	w.g.moved(p)
	w.g.sections[sectionAuthored], w.g.sections[sectionMerged] = []string{"PR_7"}, []string{"PR_1"}
	w.g.sections[sectionProjectMerged] = []string{"PR_1"}
	w.g.mu.Unlock()
	w.poll(t)
	return w
}

func (w *writeWorld) open(number int, head string, edit func(*PullRequest)) {
	w.g.mu.Lock()
	defer w.g.mu.Unlock()
	p := w.g.openPR("o/r", number, head)
	if edit != nil {
		edit(p)
	}
}

func (w *writeWorld) branch(t *testing.T, head string) string {
	t.Helper()
	b, err := w.s.BranchPullRequests(context.Background(), "o/r", head)
	if err != nil {
		t.Fatal(err)
	}
	var out []string
	for _, p := range b.PullRequests {
		out = append(out, fmt.Sprintf("#%d %s", p.Number, p.State))
	}
	return strings.Join(out, " ")
}

const (
	withoutNew = "authored 7/1 review 2,3/2 reviewed 5/1 merged 1/1 open 4/1 projectMerged 1/1"
	withNew    = "authored 7,901/2 review 2,3/2 reviewed 5/1 merged 1/1 open 4/1 projectMerged 1/1"
)

// A pull request that was just opened is in the lists, on its branch and has a summary from the
// moment that the store hears of it, and no poll whose searches lack it takes it away. Once
// they have it they count again.
func TestOpenedPullRequestIsListedAtOnce(t *testing.T) {
	ctx := context.Background()
	for _, tt := range []struct {
		name, head string
		do         func(*testing.T, *writeWorld)
		requests   string // what it takes, "op count"
	}{
		{"revert", "revert-1-branch-1", func(t *testing.T, w *writeWorld) {
			if r, err := w.s.RevertPullRequest(ctx, "o/r", 1); err != nil || r.Number != 901 {
				t.Fatalf("revert = %+v, %v", r, err)
			}
		}, "RevertPullRequest 1 PullRequest 0"},
		{"told of", "feature", func(t *testing.T, w *writeWorld) {
			w.open(901, "feature", nil)
			for range 2 { // the second time it is known
				if err := w.s.PullRequestOpened(ctx, "o/r", 901); err != nil {
					t.Fatal(err)
				}
			}
		}, "RevertPullRequest 0 PullRequest 1"},
		{"found on its branch by a poll", "feature", func(t *testing.T, w *writeWorld) {
			w.branch(t, "feature")
			w.open(901, "feature", nil)
			w.poll(t)
			if err := w.s.PullRequestOpened(ctx, "o/r", 901); err != nil {
				t.Fatal(err)
			}
		}, "RevertPullRequest 0 PullRequest 0"},
	} {
		t.Run(tt.name, func(t *testing.T) {
			w := newOpenWorld(t)
			if got := w.lists(); got != withoutNew {
				t.Fatalf("the lists before:\n%s, want\n%s", got, withoutNew)
			}
			dash := bus.Subscribe[DashboardUpdated](w.b, 16)
			branches := bus.Subscribe[BranchPullRequestsUpdated](w.b, 16)
			tt.do(t, w)
			if drain(dash) == 0 || drain(branches) == 0 {
				t.Error("nobody who shows the lists or the branch was told")
			}
			if got := fmt.Sprintf("RevertPullRequest %d PullRequest %d", w.w.count("RevertPullRequest"), w.w.count("PullRequest")); got != tt.requests {
				t.Errorf("requests = %s, want %s", got, tt.requests)
			}
			check := func(when string) {
				t.Helper()
				if got := w.lists(); got != withNew {
					t.Errorf("%s, the lists:\n%s, want\n%s", when, got, withNew)
				}
				if got := w.branch(t, tt.head); got != "#901 OPEN" {
					t.Errorf("%s, the branch has %q", when, got)
				}
				if p, err := w.s.PullRequestSummary(ctx, "o/r", 901); err != nil || p.HeadRef != tt.head || p.Partial {
					t.Errorf("%s, the summary = %+v, %v", when, p, err)
				}
			}
			check("at once")
			w.poll(t)
			check("after searches that lack it")

			w.g.mu.Lock()
			w.g.sections[sectionAuthored] = []string{"PR_901", "PR_7"}
			w.g.mu.Unlock()
			w.poll(t)
			check("after searches that have it")
			w.g.mu.Lock()
			w.g.sections[sectionAuthored] = []string{"PR_7"}
			w.g.mu.Unlock()
			w.poll(t)
			if got := w.lists(); got != withoutNew {
				t.Errorf("searches that had it and have it no more:\n%s, want\n%s", got, withoutNew)
			}
		})
	}
}

// Only a new one of the viewer's is put in a list: of others the searches know more.
func TestOpenedPullRequestThatIsNotListed(t *testing.T) {
	for _, tt := range []struct {
		name   string
		edit   func(*PullRequest)
		branch string
	}{
		{"somebody else's", func(p *PullRequest) { p.Author = "kim" }, ""},
		{"an old one", func(p *PullRequest) { p.CreatedAt = p.CreatedAt.Add(-mergeMarkTTL) }, ""},
		{"closed already", func(p *PullRequest) { p.State = PullRequestClosed }, ""},
	} {
		t.Run(tt.name, func(t *testing.T) {
			w := newOpenWorld(t)
			w.open(901, "feature", tt.edit)
			if err := w.s.PullRequestOpened(context.Background(), "o/r", 901); err != nil {
				t.Fatal(err)
			}
			if got := w.lists(); got != withoutNew {
				t.Errorf("the lists:\n%s, want\n%s", got, withoutNew)
			}
			if got := w.branch(t, "feature"); got != tt.branch {
				t.Errorf("the branch has %q, want %q", got, tt.branch)
			}
		})
	}
}

// One from a fork is the viewer's, and not of this repository's branch of the same name.
func TestOpenedFromAFork(t *testing.T) {
	w := newOpenWorld(t)
	w.open(901, "feature", func(p *PullRequest) { p.IsCrossRepository = true })
	if err := w.s.PullRequestOpened(context.Background(), "o/r", 901); err != nil {
		t.Fatal(err)
	}
	if got := w.lists(); got != withNew {
		t.Errorf("the lists:\n%s, want\n%s", got, withNew)
	}
	if got := w.branch(t, "feature"); got != "" {
		t.Errorf("the branch has %q", got)
	}
}

// What the store put in a list by itself does not stay for ever if GitHub never confirms it.
func TestOpenedPullRequestIsLetGo(t *testing.T) {
	w := newOpenWorld(t)
	if _, err := w.s.RevertPullRequest(context.Background(), "o/r", 1); err != nil {
		t.Fatal(err)
	}
	w.g.setBranch("o/r", "revert-1-branch-1")
	branches := bus.Subscribe[BranchPullRequestsUpdated](w.b, 16)
	w.clk.advance(mergeMarkTTL)
	w.poll(t)
	if got := w.lists(); got != withoutNew {
		t.Errorf("the lists:\n%s, want\n%s", got, withoutNew)
	}
	if got := w.branch(t, "revert-1-branch-1"); got != "" || drain(branches) == 0 {
		t.Errorf("the branch has %q, or nobody was told", got)
	}
}

// The reader of a new pull request may leave; it is read and listed all the same.
func TestOpenedIsReadWithoutItsCaller(t *testing.T) {
	w := newOpenWorld(t)
	w.open(901, "feature", nil)
	reached, release := w.hold("PullRequest")
	defer release()
	ctx, leave := context.WithCancel(context.Background())
	done := make(chan error, 1)
	go func() { done <- w.s.PullRequestOpened(ctx, "o/r", 901) }()
	await(t, "the read", reached)
	leave()
	if err := <-done; !errors.Is(err, context.Canceled) {
		t.Fatalf("err = %v", err)
	}
	release()
	waitFor(t, "the new pull request in the lists", func() bool { return w.lists() == withNew })
}

// Whatever the answer to a revert lacks, the revert was made if GitHub did not refuse it: it is
// not sent again, and what the answer had of the new pull request is used.
func TestRevertAnswers(t *testing.T) {
	ctx := context.Background()
	fail := func(errs *[]map[string]any, errType string, path ...any) {
		*errs = append(*errs, map[string]any{"type": errType, "path": path, "message": "Resource not accessible"})
	}
	for _, tt := range []struct {
		name   string
		answer func(map[string]any, *[]map[string]any) any
		err    string
		lists  string
	}{
		{"only its number", func(pr map[string]any, _ *[]map[string]any) any {
			return map[string]any{"number": pr["number"], "url": pr["url"]}
		}, "", withoutNew},
		{"a field that the viewer may not see", func(pr map[string]any, errs *[]map[string]any) any {
			pr["statusCheckRollup"] = nil
			fail(errs, "FORBIDDEN", "revertPullRequest", "revertPullRequest", "statusCheckRollup")
			return pr
		}, "", withNew},
		{"nothing left of it", func(_ map[string]any, errs *[]map[string]any) any {
			fail(errs, "FORBIDDEN", "revertPullRequest", "revertPullRequest", "author")
			return nil
		}, "its answer could not be read", withoutNew},
	} {
		t.Run(tt.name, func(t *testing.T) {
			w := newOpenWorld(t)
			w.g.mu.Lock()
			w.g.detail.revertAnswer = tt.answer
			w.g.mu.Unlock()
			for range 2 {
				r, err := w.s.RevertPullRequest(ctx, "o/r", 1)
				if tt.err == "" && (err != nil || r.Number != 901) || tt.err != "" && (err == nil || !strings.Contains(err.Error(), tt.err)) {
					t.Fatalf("revert = %+v, %v", r, err)
				}
			}
			if n := w.w.count("RevertPullRequest"); n != 1 {
				t.Errorf("sent %d times", n)
			}
			if got := w.lists(); got != tt.lists {
				t.Errorf("the lists:\n%s, want\n%s", got, tt.lists)
			}
			w.asked(t)
		})
	}
}

// A push that a checkout tells of asks for a poll only if a pull request is known that has
// another head, and pushes together share it.
func TestHeadPushed(t *testing.T) {
	ctx := context.Background()
	w := newOpenWorld(t)
	p, _ := w.s.records.get(fullKey{"o/r", 7})
	for _, tt := range []struct {
		name, slug, head, sha string
		asked                 bool
	}{
		{"what is known", "o/r", p.HeadRef, p.HeadSHA, false},
		{"a branch without a pull request", "o/r", "other", "abc", false},
		{"a merged one's", "o/r", "branch-1", "abc", false},
		{"another repository", "o/other", p.HeadRef, "abc", false},
		{"not a repository", "nope", p.HeadRef, "abc", false},
		{"a new head", "O/R", p.HeadRef, "abc", true},
	} {
		if got := w.s.HeadPushed(ctx, tt.slug, tt.head, tt.sha); got != tt.asked {
			t.Errorf("%s: asked = %t", tt.name, got)
		}
	}
}

// landings are the merges announced by now, as "#n head->base here".
func landings(sub *bus.Subscription[PullRequestLanded]) (out []string) {
	for {
		select {
		case e := <-sub.C():
			out = append(out, fmt.Sprintf("%s#%d %s->%s %t", e.Slug, e.Number, e.HeadRef, e.BaseRef, e.Here))
		default:
			return out
		}
	}
}

// Each merge is announced once, whether it was made here, with the branch dealt with by then,
// or seen by a poll or a read.
func TestLandedIsAnnouncedOnce(t *testing.T) {
	ctx := context.Background()
	merged := func(w *writeWorld) {
		w.g.edit("PR_4", func(p *PullRequest) {
			p.State, p.MergedAt, p.UpdatedAt = PullRequestMerged, w.clk.now().UTC(), p.UpdatedAt.Add(time.Second)
		})
	}
	for _, tt := range []struct {
		name string
		do   func(*testing.T, *writeWorld)
		want string
	}{
		{"made here", func(t *testing.T, w *writeWorld) {
			if _, err := w.s.MergePullRequest(ctx, "o/r", 4, MergeRequest{Method: MergeSquash}); err != nil {
				t.Fatal(err)
			}
		}, "[o/r#4 branch-4->main true]"},
		{"seen by a poll", func(t *testing.T, w *writeWorld) {
			merged(w)
			w.g.mu.Lock()
			w.g.sections[sectionProjectOpen], w.g.sections[sectionMerged] = nil, []string{"PR_4"}
			w.g.mu.Unlock()
			w.poll(t)
		}, "[o/r#4 branch-4->main false]"},
		{"merged between a poll's requests", func(t *testing.T, w *writeWorld) {
			w.g.edit("PR_4", func(p *PullRequest) { p.Title, p.UpdatedAt = "Renamed", p.UpdatedAt.Add(time.Second) })
			w.w.setDoc(func(op, doc string, vars map[string]any) (json.RawMessage, error) {
				if op == "PullRequestDetails" && len(anyStrings(vars["open"])) > 0 {
					merged(w)
				}
				return w.g.respond(op, doc, vars)
			})
			w.poll(t)
			w.w.serve(w.g)
		}, "[o/r#4 branch-4->main false]"},
		{"seen by a read", func(t *testing.T, w *writeWorld) {
			merged(w)
			if _, err := w.s.FullPullRequest(ctx, "o/r", 4, true); err != nil {
				t.Fatal(err)
			}
		}, "[o/r#4 branch-4->main false]"},
		{"merged before anybody asked", func(t *testing.T, w *writeWorld) {
			w.open(901, "feature", func(p *PullRequest) { p.State, p.MergedAt = PullRequestMerged, w.clk.now().UTC() })
			if _, err := w.s.PullRequestSummary(ctx, "o/r", 901); err != nil {
				t.Fatal(err)
			}
		}, "[]"},
	} {
		t.Run(tt.name, func(t *testing.T) {
			w := newWriteWorld(t)
			sub := bus.Subscribe[PullRequestLanded](w.b, 16)
			tt.do(t, w)
			if got := fmt.Sprint(landings(sub)); got != tt.want {
				t.Errorf("announced %s, want %s", got, tt.want)
			}
			w.poll(t)
			w.poll(t)
			if got := landings(sub); got != nil {
				t.Errorf("announced again: %v", got)
			}
		})
	}
}

// A merge puts the mergeability of the open pull requests with the same base in doubt. Those
// that somebody looks at go into the fast poll until GitHub told it twice, the others do not.
func TestMergeLooksAgainAtItsNeighbours(t *testing.T) {
	ctx := context.Background()
	w := newWriteWorld(t)
	w.g.edit("PR_5", func(p *PullRequest) { p.BaseRef, p.UpdatedAt = "release", p.UpdatedAt.Add(time.Second) })
	w.poll(t)
	for _, n := range []int{2, 5} {
		if _, err := w.s.FullPullRequest(ctx, "o/r", n, false); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := w.s.PullRequestSummary(ctx, "o/r", 3); err != nil {
		t.Fatal(err)
	}
	w.clk.advance(time.Minute)
	hot := func() string { return fmt.Sprint(w.s.eligibleHotIDs(w.clk.now())) }
	if got := hot(); got != "[]" {
		t.Fatalf("polled fast before the merge: %s", got)
	}
	if _, err := w.s.MergePullRequest(ctx, "o/r", 4, MergeRequest{Method: MergeSquash}); err != nil {
		t.Fatal(err)
	}
	if got := hot(); got != "[PR_2 PR_3]" {
		t.Errorf("polled fast after it: %s, want the two on main that somebody looks at", got)
	}
	// #2 conflicts now; nothing else about it moved.
	w.g.edit("PR_2", func(p *PullRequest) { p.Mergeable, p.MergeStateStatus = MergeableConflicting, "DIRTY" })
	details := bus.Subscribe[PullRequestDetailUpdated](w.b, 16)
	for i, want := range []string{"[PR_2 PR_3]", "[]"} {
		onWorker(t, w.s, w.s.hotPoll)
		if got := hot(); got != want {
			t.Errorf("after fast poll %d: %s, want %s", i+1, got, want)
		}
	}
	if p, _ := w.s.records.get(fullKey{"o/r", 2}); p.Mergeable != MergeableConflicting || drain(details) != 1 {
		t.Errorf("#2 is %s, or its page was not told once", p.Mergeable)
	}
}
