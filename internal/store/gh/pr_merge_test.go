package gh

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/alexwaumann/code-foundry/internal/bus"
	"github.com/alexwaumann/code-foundry/internal/detached"
)

// mergeWorld is the fake GitHub for merges: #1 open, #2 draft, #3 merged, #4 open from
// a fork, #5 open on a branch whose name needs escaping, #6 open from the default
// branch (main) into release, #7 open with release as head and base. All on o/r,
// whose default branch is main, and the open ones approved and clean: GitHub would merge them.
//
// The store's first poll is over, its events too. It lists what the dashboards show, and says who
// the viewer is, and with that what a cached pull request needs of them. Between two steps of a
// test it would mark a detail stale, or count as an event of the test's own action.
func mergeWorld(t *testing.T, opt ...func(*Options)) (*fakeGitHub, *fakeWriter, *Store, *testClock, *bus.Subscription[PullRequestDetailUpdated]) {
	t.Helper()
	g := newFakeGitHub()
	t0 := time.Date(2026, 10, 9, 12, 0, 0, 0, time.UTC)
	g.setRepo("o/r", &fakeRepo{branch: "main", sha: "m1"})
	ready := func(id string, number int) PullRequest {
		p := fakePR(id, "o/r", number, t0)
		p.ReviewDecision, p.MergeStateStatus = ReviewApproved, "CLEAN"
		return p
	}
	g.addPR(ready("PR_1", 1), sectionAuthored)
	draft := fakePR("PR_2", "o/r", 2, t0)
	draft.Draft = true
	g.addPR(draft)
	merged := fakePR("PR_3", "o/r", 3, t0)
	merged.State, merged.MergedAt = PullRequestMerged, t0
	g.addPR(merged)
	fork := ready("PR_4", 4)
	fork.IsCrossRepository, fork.HeadRepoSlug = true, "someone/r"
	g.addPR(fork)
	odd := ready("PR_5", 5)
	odd.HeadRef = "feat/a#b"
	g.addPR(odd)
	fromMain := ready("PR_6", 6)
	fromMain.HeadRef, fromMain.BaseRef = "main", "release"
	g.addPR(fromMain)
	same := ready("PR_7", 7)
	same.HeadRef, same.BaseRef = "release", "release"
	g.addPR(same)
	w := &fakeWriter{fakeRunner: (&fakeRunner{}).serve(g)}
	clk := &testClock{}
	b := bus.New()
	events := bus.Subscribe[PullRequestDetailUpdated](b, 64)
	opts := testOptions(openTestDB(t), w, b)
	opts.Now = clk.now
	for _, o := range opt {
		o(&opts)
	}
	s := startStore(t, opts)
	firstPollDone(t, s)
	drain(events)
	return g, w, s, clk, events
}

// unlisted turns the dashboards off, so the poll never lists #1. An action on a pull
// request the poll has listed, with no detail cached, takes its state and id from the list
// and leaves the refusals to GitHub; a test of this store's own refusals must not depend on
// whether the first poll got there before it. Nor must one that counts the events of its own
// action: the poll announces what it lists.
func unlisted(o *Options) {
	o.Config = func() Config { return Config{PollInterval: time.Hour} }
}

func TestMergePullRequest(t *testing.T) {
	ctx := context.Background()
	tests := []struct {
		name   string
		number int
		req    MergeRequest
		setup  func(g *fakeGitHub, w *fakeWriter, s *Store)
		// want: the result, or err (with errHas in its message).
		want   MergeResult
		err    error
		errHas string
		// mutations: MergePullRequest calls sent; writes: REST writes ("METHOD path").
		mutations int
		writes    []string
	}{
		{name: "squash, branch kept", number: 1, req: MergeRequest{Method: MergeSquash},
			want:      MergeResult{Merged: true, SHA: "5e1f" + strings.Repeat("0", 36), Message: "Merged #1 (5e1f000)"},
			mutations: 1},
		{name: "merge commit, branch deleted", number: 1, req: MergeRequest{Method: MergeCommit, DeleteBranch: true},
			want: MergeResult{Merged: true, SHA: "5e1f" + strings.Repeat("0", 36), BranchDeleted: true,
				Message: "Merged #1 (5e1f000); deleted origin/branch-1"},
			mutations: 1, writes: []string{"DELETE repos/o/r/git/refs/heads/branch-1"}},
		{name: "branch name escaped per segment", number: 5, req: MergeRequest{Method: MergeRebase, DeleteBranch: true},
			want: MergeResult{Merged: true, SHA: "5e1f" + strings.Repeat("0", 36), BranchDeleted: true,
				Message: "Merged #5 (5e1f000); deleted origin/feat/a#b"},
			mutations: 1, writes: []string{"DELETE repos/o/r/git/refs/heads/feat/a%23b"}},
		{name: "a fork's branch is never deleted", number: 4, req: MergeRequest{Method: MergeSquash, DeleteBranch: true},
			want: MergeResult{Merged: true, SHA: "5e1f" + strings.Repeat("0", 36),
				Message: "Merged #4 (5e1f000); kept branch-4: it is in a fork"},
			mutations: 1},
		{name: "branch GitHub already deleted counts as deleted", number: 1, req: MergeRequest{Method: MergeSquash, DeleteBranch: true},
			setup: func(_ *fakeGitHub, w *fakeWriter, _ *Store) {
				w.setAnswer(func(string, string) error {
					return fmt.Errorf("%w: Reference does not exist (HTTP 422)", ErrFailedPrecondition)
				})
			},
			want: MergeResult{Merged: true, SHA: "5e1f" + strings.Repeat("0", 36), BranchDeleted: true,
				Message: "Merged #1 (5e1f000); deleted origin/branch-1"},
			mutations: 1, writes: []string{"DELETE repos/o/r/git/refs/heads/branch-1"}},
		{name: "a failed delete keeps the merge", number: 1, req: MergeRequest{Method: MergeSquash, DeleteBranch: true},
			setup: func(_ *fakeGitHub, w *fakeWriter, _ *Store) {
				w.setAnswer(func(string, string) error { return fmt.Errorf("%w: Must have admin rights", ErrPermissionDenied) })
			},
			want: MergeResult{Merged: true, SHA: "5e1f" + strings.Repeat("0", 36),
				Message: "Merged #1 (5e1f000); kept origin/branch-1: permission denied on github: Must have admin rights"},
			mutations: 1, writes: []string{"DELETE repos/o/r/git/refs/heads/branch-1"}},
		{name: "head moved since the detail was fetched", number: 1, req: MergeRequest{Method: MergeSquash, DeleteBranch: true},
			setup: func(g *fakeGitHub, _ *fakeWriter, s *Store) {
				if _, err := s.FullPullRequest(ctx, "o/r", 1, false); err != nil {
					t.Fatal(err)
				}
				g.edit("PR_1", func(p *PullRequest) { p.HeadSHA = "pushed-since" })
			},
			err: ErrFailedPrecondition, errHas: "pull request #1 has new commits on branch-1 since it was shown, so nothing was merged; look at them before you merge it",
			mutations: 1},
		{name: "merged: refused after a fresh look, no mutation", number: 3, req: MergeRequest{Method: MergeSquash},
			err: ErrFailedPrecondition, errHas: "pull request #3: It is merged already"},
		{name: "draft: refused, no mutation", number: 2, req: MergeRequest{Method: MergeSquash},
			err: ErrFailedPrecondition, errHas: "pull request #2: Draft pull requests cannot be merged"},
		// The rule of pr_mergeability.go, which a fresh look holds to.
		{name: "conflicts: refused after a fresh look, no mutation", number: 1, req: MergeRequest{Method: MergeSquash},
			setup: func(g *fakeGitHub, _ *fakeWriter, _ *Store) {
				g.edit("PR_1", func(p *PullRequest) { p.Mergeable = MergeableConflicting })
			},
			err: ErrFailedPrecondition, errHas: "pull request #1: Resolve conflicts first"},
		{name: "blocked: refused, no mutation", number: 1, req: MergeRequest{Method: MergeSquash},
			setup: func(g *fakeGitHub, _ *fakeWriter, _ *Store) {
				g.edit("PR_1", func(p *PullRequest) { p.MergeStateStatus = "BLOCKED" })
			},
			err: ErrFailedPrecondition, errHas: "pull request #1: Blocked: required checks or reviews are missing; an admin can still merge it on GitHub"},
		{name: "read access: refused, no mutation", number: 1, req: MergeRequest{Method: MergeSquash},
			setup: func(g *fakeGitHub, _ *fakeWriter, _ *Store) {
				g.mu.Lock()
				defer g.mu.Unlock()
				g.detail.permission = "READ"
			},
			err: ErrFailedPrecondition, errHas: "pull request #1: Merging needs write access"},
		{name: "a merge state GitHub is still computing: tried, GitHub decides", number: 1, req: MergeRequest{Method: MergeSquash},
			setup: func(g *fakeGitHub, _ *fakeWriter, _ *Store) {
				g.edit("PR_1", func(p *PullRequest) { p.Mergeable, p.MergeStateStatus = MergeableUnknown, "UNKNOWN" })
			},
			want:      MergeResult{Merged: true, SHA: "5e1f" + strings.Repeat("0", 36), Message: "Merged #1 (5e1f000)"},
			mutations: 1},
		{name: "method the repository disallows: refused, no mutation", number: 1, req: MergeRequest{Method: MergeRebase},
			setup: func(g *fakeGitHub, _ *fakeWriter, _ *Store) { g.disallowMerge(MergeRebase) },
			err:   ErrFailedPrecondition, errHas: "does not allow merging with rebase"},
		{name: "FORBIDDEN is permission denied", number: 1, req: MergeRequest{Method: MergeSquash, DeleteBranch: true},
			setup: func(g *fakeGitHub, _ *fakeWriter, _ *Store) {
				g.refuseMerges("FORBIDDEN", "Resource not accessible by integration")
			},
			err: ErrPermissionDenied, errHas: "Resource not accessible", mutations: 1},
		{name: "UNPROCESSABLE (protection) is a failed precondition", number: 1, req: MergeRequest{Method: MergeSquash},
			setup: func(g *fakeGitHub, _ *fakeWriter, _ *Store) {
				g.refuseMerges("UNPROCESSABLE", "At least 1 approving review is required by reviewers with write access.")
			},
			err: ErrFailedPrecondition, errHas: "approving review is required", mutations: 1},
		{name: "GraphQL refusal without a type is a failed precondition", number: 1, req: MergeRequest{Method: MergeSquash},
			setup: func(g *fakeGitHub, _ *fakeWriter, _ *Store) { g.refuseMerges("", "Merging is blocked") },
			err:   ErrFailedPrecondition, errHas: "failed precondition: Merging is blocked", mutations: 1},
		{name: "GraphQL refusal of an unknown type is a failed precondition", number: 1, req: MergeRequest{Method: MergeSquash},
			setup: func(g *fakeGitHub, _ *fakeWriter, _ *Store) { g.refuseMerges("SOMETHING_NEW", "Merge queue required") },
			err:   ErrFailedPrecondition, errHas: "Merge queue required", mutations: 1},
		{name: "untyped head moved", number: 1, req: MergeRequest{Method: MergeSquash},
			setup: func(g *fakeGitHub, _ *fakeWriter, _ *Store) {
				g.refuseMerges("", "Head branch was modified. Review and try the merge again.")
			},
			err: ErrFailedPrecondition, errHas: "has new commits on branch-1 since it was shown", mutations: 1},
		{name: "base moved", number: 1, req: MergeRequest{Method: MergeSquash},
			setup: func(g *fakeGitHub, _ *fakeWriter, _ *Store) {
				g.refuseMerges("UNPROCESSABLE", "Base branch was modified. Review and try the merge again.")
			},
			err: ErrFailedPrecondition, errHas: "its base branch main changed on GitHub just then, so nothing was merged; look at it again before you merge it", mutations: 1},
		{name: "NOT_FOUND keeps its kind", number: 1, req: MergeRequest{Method: MergeSquash},
			setup: func(g *fakeGitHub, _ *fakeWriter, _ *Store) {
				g.refuseMerges("NOT_FOUND", "Could not resolve to a node")
			},
			err: ErrNotFound, errHas: "Could not resolve", mutations: 1},
		{name: "the default branch is never deleted", number: 6, req: MergeRequest{Method: MergeSquash, DeleteBranch: true},
			want: MergeResult{Merged: true, SHA: "5e1f" + strings.Repeat("0", 36),
				Message: "Merged #6 (5e1f000); kept origin/main: it is the repository's default branch"},
			mutations: 1},
		{name: "the base branch is never deleted", number: 7, req: MergeRequest{Method: MergeSquash, DeleteBranch: true},
			want: MergeResult{Merged: true, SHA: "5e1f" + strings.Repeat("0", 36),
				Message: "Merged #7 (5e1f000); kept origin/release: it is the base branch"},
			mutations: 1},
		{name: "expected head not a full SHA", number: 1, req: MergeRequest{Method: MergeSquash, ExpectedHeadSHA: "abc1234"},
			err: ErrInvalidArgument, errHas: "not a full commit SHA"},
		{name: "no method", number: 1, req: MergeRequest{}, err: ErrInvalidArgument},
		{name: "bad number", number: 0, req: MergeRequest{Method: MergeSquash}, err: ErrInvalidArgument},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			g, w, s, _, events := mergeWorld(t, unlisted)
			if tt.setup != nil {
				tt.setup(g, w, s)
			}
			drain(events)
			got, err := s.MergePullRequest(ctx, "o/r", tt.number, tt.req)
			if tt.err != nil {
				if !errors.Is(err, tt.err) || !strings.Contains(err.Error(), tt.errHas) {
					t.Errorf("err = %v, want %v containing %q", err, tt.err, tt.errHas)
				}
			} else if err != nil || got != tt.want {
				t.Errorf("got %+v, %v; want %+v", got, err, tt.want)
			}
			if n := len(g.merges()); n != tt.mutations {
				t.Errorf("mutations = %d, want %d", n, tt.mutations)
			}
			var writes []string
			for _, c := range w.calls() {
				if c.body != nil {
					t.Errorf("%s %s sent a body: %v", c.method, c.path, c.body)
				}
				writes = append(writes, c.method+" "+c.path)
			}
			if !slices.Equal(writes, tt.writes) {
				t.Errorf("REST writes = %q, want %q", writes, tt.writes)
			}
			// A merge, and GitHub refusing it in the pull request's state (head moved,
			// protection), tell clients to re-read.
			if want := tt.err == nil || (tt.mutations > 0 && errors.Is(tt.err, ErrFailedPrecondition)); want != (drain(events) > 0) {
				t.Errorf("detail event sent = %t, want %t", !want, want)
			}
		})
	}
}

func TestMergePullRequestDedupe(t *testing.T) {
	g, w, s, clk, _ := mergeWorld(t)
	ctx := context.Background()
	mutations := func() int { return len(g.merges()) }

	t.Run("no answer: outcome unknown for the window, then a retry sends it", func(t *testing.T) {
		g.failNext("MergePullRequest", fmt.Errorf("%w: Bad Gateway (HTTP 502)", ErrServerTimeout))
		_, err := s.MergePullRequest(ctx, "o/r", 1, MergeRequest{Method: MergeSquash, DeleteBranch: true})
		if !errors.Is(err, ErrServerTimeout) || !strings.Contains(err.Error(), "it may have merged; check GitHub before trying again") {
			t.Fatalf("err = %v", err)
		}
		if len(w.calls()) != 0 {
			t.Error("branch deleted after an unconfirmed merge")
		}
		clk.advance(writeMemoTTL - time.Second)
		_, again := s.MergePullRequest(ctx, "o/r", 1, MergeRequest{Method: MergeSquash})
		// failNext answers before the fake records a call: nothing has been sent yet.
		if again == nil || again.Error() != err.Error() || mutations() != 0 {
			t.Errorf("retry inside the window: %v, mutations %d; want the same error, nothing sent", again, mutations())
		}
		clk.advance(2 * time.Second)
		res, err := s.MergePullRequest(ctx, "o/r", 1, MergeRequest{Method: MergeSquash, DeleteBranch: true})
		if err != nil || !res.Merged || !res.BranchDeleted || mutations() != 1 {
			t.Errorf("after the window: %+v, %v, mutations %d", res, err, mutations())
		}
	})

	t.Run("a success answers repeats for the window", func(t *testing.T) {
		first, _ := s.MergePullRequest(ctx, "o/r", 1, MergeRequest{Method: MergeSquash})
		again, err := s.MergePullRequest(ctx, "o/r", 1, MergeRequest{Method: MergeRebase, DeleteBranch: true})
		if err != nil || again != first || mutations() != 1 || len(w.calls()) != 1 {
			t.Errorf("repeat: %+v, %v; mutations %d, writes %d", again, err, mutations(), len(w.calls()))
		}
		clk.advance(writeMemoTTL + time.Second)
		// Merged by now: the store refuses without asking GitHub.
		_, err = s.MergePullRequest(ctx, "o/r", 1, MergeRequest{Method: MergeSquash})
		if !errors.Is(err, ErrFailedPrecondition) || mutations() != 1 {
			t.Errorf("after the window: %v, mutations %d", err, mutations())
		}
	})

	t.Run("a refusal is not remembered", func(t *testing.T) {
		g.refuseMerges("FORBIDDEN", "Resource not accessible by integration")
		for range 2 {
			if _, err := s.MergePullRequest(ctx, "o/r", 5, MergeRequest{Method: MergeSquash}); !errors.Is(err, ErrPermissionDenied) {
				t.Errorf("err = %v", err)
			}
		}
		if mutations() != 3 {
			t.Errorf("mutations = %d, want 3 (each refusal sent)", mutations())
		}
		g.refuseMerges("", "")
	})
}

// The branch delete through the real HTTP runner: DELETE on the escaped ref path, no
// body; GitHub's 422 for a branch it already deleted counts as deleted.
func TestMergeDeletesBranchREST(t *testing.T) {
	var gone bool
	srv := newAPIServer(t, "tok", func(w http.ResponseWriter, r *http.Request) {
		switch {
		case r.URL.Path == "/graphql":
			_, _ = w.Write([]byte(`{"data":{"viewer":{"id":"U1","login":"octocat"}}}`))
		case gone:
			w.WriteHeader(http.StatusUnprocessableEntity)
			_, _ = w.Write([]byte(`{"message":"Reference does not exist","status":"422"}`))
		default:
			w.WriteHeader(http.StatusNoContent)
		}
	})
	runner := NewHTTPRunner(HTTPOptions{BaseURL: srv.URL, Tokens: &fakeTokens{tokens: []string{"tok"}}})
	s := startStore(t, testOptions(openTestDB(t), runner, nil))
	ctx := context.Background()
	deleteBranch := func() error {
		_, err := submitFunc(ctx, s, "delete-branch", func(ctx context.Context) (struct{}, error) {
			return struct{}{}, s.deleteBranch(ctx, fullKey{"o/r", 1}, "feat/a#b")
		})
		return err
	}
	if err := deleteBranch(); err != nil {
		t.Fatal(err)
	}
	var del []recorded
	for _, r := range srv.requests() {
		if r.path != "/graphql" {
			del = append(del, r)
		}
	}
	if len(del) != 1 || del[0].method != http.MethodDelete || del[0].path != "/repos/o/r/git/refs/heads/feat/a#b" || len(del[0].body) != 0 {
		t.Fatalf("requests = %+v", del)
	}
	gone = true
	if err := deleteBranch(); err != nil {
		t.Errorf("already deleted: %v", err)
	}
}

// The client's head guard: the merge goes through only with the head the client
// showed, even when the store refetched the detail in between.
func TestMergePullRequestExpectedHead(t *testing.T) {
	ctx := context.Background()
	shown := fmt.Sprintf("%040d", 1)
	pushed := strings.Repeat("b", 40)
	tests := []struct {
		name string
		// before runs after the client read the detail (head shown) and before the merge.
		before    func(g *fakeGitHub, s *Store, clk *testClock)
		expected  string
		err       string // empty: merged
		wantHead  string // the expectedHeadOid sent, when merged
		mutations int
	}{
		{name: "aged cache refetched with new commits: refused",
			before: func(g *fakeGitHub, s *Store, clk *testClock) {
				g.edit("PR_1", func(p *PullRequest) { p.HeadSHA = pushed })
				clk.advance(s.config().PollInterval)
			},
			expected: shown, err: "pull request #1 has new commits since it was shown (head bbbbbbb, shown 0000000), so nothing was merged; look at them before you merge it"},
		{name: "stale cache refetched with new commits: refused",
			before: func(g *fakeGitHub, s *Store, _ *testClock) {
				g.edit("PR_1", func(p *PullRequest) { p.HeadSHA = pushed })
				s.full.markStale(fullKey{"o/r", 1})
			},
			expected: shown, err: "has new commits since it was shown (head bbbbbbb, shown 0000000), so nothing was merged"},
		{name: "cache behind the client: a fresh look agrees, merged",
			before: func(g *fakeGitHub, _ *Store, _ *testClock) {
				g.edit("PR_1", func(p *PullRequest) { p.HeadSHA = pushed })
			},
			expected: pushed, wantHead: pushed, mutations: 1},
		{name: "matching head: merged with it",
			expected: shown, wantHead: shown, mutations: 1},
		{name: "no expected head (CLI): the store's head",
			wantHead: shown, mutations: 1},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			g, _, s, clk, events := mergeWorld(t)
			if _, err := s.FullPullRequest(ctx, "o/r", 1, false); err != nil {
				t.Fatal(err)
			}
			if tt.before != nil {
				tt.before(g, s, clk)
			}
			drain(events)
			res, err := s.MergePullRequest(ctx, "o/r", 1, MergeRequest{Method: MergeSquash, ExpectedHeadSHA: tt.expected})
			calls := g.merges()
			if tt.err != "" {
				if !errors.Is(err, ErrFailedPrecondition) || !strings.Contains(err.Error(), tt.err) {
					t.Errorf("err = %v, want failed precondition containing %q", err, tt.err)
				}
				if len(calls) != 0 {
					t.Errorf("mutations = %+v, want none", calls)
				}
				if drain(events) == 0 {
					t.Error("no detail event: the client keeps showing the old head")
				}
				return
			}
			if err != nil || !res.Merged {
				t.Fatalf("got %+v, %v", res, err)
			}
			if len(calls) != tt.mutations || calls[0].head != tt.wantHead {
				t.Errorf("mutations = %+v, want one with head %s", calls, tt.wantHead)
			}
		})
	}
}

func TestMergePullRequestRepeatAsksForTheBranch(t *testing.T) {
	g, w, s, _, _ := mergeWorld(t)
	ctx := context.Background()
	first, err := s.MergePullRequest(ctx, "o/r", 1, MergeRequest{Method: MergeSquash})
	if err != nil {
		t.Fatal(err)
	}
	again, err := s.MergePullRequest(ctx, "o/r", 1, MergeRequest{Method: MergeSquash, DeleteBranch: true})
	want := first
	want.Message = "Merged #1 (5e1f000); branch not deleted: the first merge did not ask"
	if err != nil || again != want || len(g.merges()) != 1 || len(w.calls()) != 0 {
		t.Errorf("repeat: %+v, %v; mutations %d, writes %d; want %+v", again, err, len(g.merges()), len(w.calls()), want)
	}
	// A repeat that does not ask gets the first's message unchanged.
	if same, _ := s.MergePullRequest(ctx, "o/r", 1, MergeRequest{Method: MergeSquash}); same != first {
		t.Errorf("plain repeat: %+v, want %+v", same, first)
	}
}

func TestMergePullRequestUnknownOutcomeInvalidates(t *testing.T) {
	g, _, s, _, events := mergeWorld(t)
	ctx := context.Background()
	if _, err := s.FullPullRequest(ctx, "o/r", 1, false); err != nil {
		t.Fatal(err)
	}
	drain(events)
	g.failNext("MergePullRequest", fmt.Errorf("%w: Gateway Timeout (HTTP 504)", ErrServerTimeout))
	if _, err := s.MergePullRequest(ctx, "o/r", 1, MergeRequest{Method: MergeSquash}); !errors.Is(err, ErrServerTimeout) {
		t.Fatalf("err = %v", err)
	}
	if _, stale, ok := s.full.get(fullKey{"o/r", 1}); !ok || !stale {
		t.Errorf("cached detail stale = %t (cached %t), want stale", stale, ok)
	}
	if drain(events) == 0 {
		t.Error("no detail event after an unconfirmed merge")
	}
}

// A caller that stops waiting while the merge mutation is in flight: the merge still
// deletes the branch, tells clients to re-read, and answers a retry from its memo.
func TestMergePullRequestCallerLeaves(t *testing.T) {
	g, w, s, _, events := mergeWorld(t)
	if _, err := s.FullPullRequest(context.Background(), "o/r", 1, false); err != nil {
		t.Fatal(err)
	}
	started, release := make(chan struct{}), make(chan struct{})
	var once sync.Once
	w.setDoc(func(op, doc string, vars map[string]any) (json.RawMessage, error) {
		if op == "MergePullRequest" {
			once.Do(func() { close(started) })
			<-release
		}
		return g.respond(op, doc, vars)
	})
	drain(events)
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan error, 1)
	go func() {
		_, err := s.MergePullRequest(ctx, "o/r", 1, MergeRequest{Method: MergeSquash, DeleteBranch: true})
		done <- err
	}()
	<-started
	cancel()
	// The merge keeps its place, and the caller is told that it goes on.
	if err, left := <-done, (*detached.Error)(nil); !errors.Is(err, context.Canceled) || !errors.As(err, &left) || left.Follow != "pr.get or pr.list" {
		t.Fatalf("err = %v, want the caller's cancellation, and that the merge goes on", err)
	}
	close(release)
	// The worker runs one job at a time: this one ends after the merge's.
	if _, err := submitFunc(context.Background(), s, "after-merge", func(context.Context) (struct{}, error) { return struct{}{}, nil }); err != nil {
		t.Fatal(err)
	}
	if drain(events) == 0 {
		t.Error("no detail event after the merge")
	}
	if d, stale, ok := s.full.get(fullKey{"o/r", 1}); !ok || stale || d.PullRequest.State != PullRequestMerged {
		t.Errorf("cached detail state = %s stale = %t (cached %t), want patched MERGED fresh", d.PullRequest.State, stale, ok)
	}
	res, err := s.MergePullRequest(context.Background(), "o/r", 1, MergeRequest{Method: MergeSquash, DeleteBranch: true})
	if err != nil || !res.Merged || !res.BranchDeleted || len(g.merges()) != 1 || len(w.calls()) != 1 {
		t.Errorf("retry: %+v, %v; mutations %d, branch deletes %d; want the first merge's result, nothing sent",
			res, err, len(g.merges()), len(w.calls()))
	}
}

func TestMergePullRequestConcurrent(t *testing.T) {
	g, w, s, _, _ := mergeWorld(t)
	ctx := context.Background()
	var wg sync.WaitGroup
	results := make([]MergeResult, 4)
	for i := range results {
		wg.Go(func() {
			r, err := s.MergePullRequest(ctx, "o/r", 1, MergeRequest{Method: MergeSquash, DeleteBranch: true})
			if err != nil {
				t.Error(err)
			}
			results[i] = r
		})
	}
	wg.Wait()
	if len(g.merges()) != 1 || len(w.calls()) != 1 {
		t.Errorf("mutations %d, branch deletes %d; want 1 each", len(g.merges()), len(w.calls()))
	}
	for _, r := range results[1:] {
		if r != results[0] {
			t.Errorf("results differ: %+v vs %+v", r, results[0])
		}
	}
}

// Merges that arrive while one of the same pull request is in flight (its caller left)
// share its outcome: one mutation, one branch delete.
func TestMergePullRequestWhileInFlight(t *testing.T) {
	unknown := fmt.Errorf("%w: Bad Gateway (HTTP 502)", ErrServerTimeout)
	cases := []struct {
		name    string
		fail    error // the in-flight mutation's error, if any
		deletes int
	}{
		{name: "merged", deletes: 1},
		{name: "outcome unknown", fail: unknown},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			g, w, s, _, _ := mergeWorld(t)
			if _, err := s.FullPullRequest(context.Background(), "o/r", 1, false); err != nil {
				t.Fatal(err)
			}
			started, release := make(chan struct{}), make(chan struct{})
			var mu sync.Mutex
			sent := 0
			w.setDoc(func(op, doc string, vars map[string]any) (json.RawMessage, error) {
				if op == "MergePullRequest" {
					mu.Lock()
					sent++
					first := sent == 1
					mu.Unlock()
					if first {
						close(started)
						<-release
						if tc.fail != nil {
							return nil, tc.fail
						}
					}
				}
				return g.respond(op, doc, vars)
			})
			req := MergeRequest{Method: MergeSquash, DeleteBranch: true}
			ctx, cancel := context.WithCancel(context.Background())
			left := make(chan error, 1)
			go func() {
				_, err := s.MergePullRequest(ctx, "o/r", 1, req)
				left <- err
			}()
			<-started
			cancel()
			if err := <-left; !errors.Is(err, context.Canceled) {
				t.Fatalf("first caller: %v, want context.Canceled", err)
			}
			type outcome struct {
				res MergeResult
				err error
			}
			out := make(chan outcome, 2)
			merge := func() {
				res, err := s.MergePullRequest(context.Background(), "o/r", 1, req)
				out <- outcome{res, err}
			}
			go merge()
			waitFor(t, "the retry's merge in the queue", func() bool {
				s.mu.Lock()
				defer s.mu.Unlock()
				return slices.ContainsFunc(s.queue, func(j *job) bool { return strings.HasPrefix(j.id, "merge|") })
			})
			go merge()
			close(release)
			a, b := <-out, <-out
			if tc.fail != nil {
				for _, o := range []outcome{a, b} {
					if !errors.Is(o.err, ErrServerTimeout) || !strings.Contains(o.err.Error(), "it may have merged") {
						t.Errorf("retry: %+v, %v; want the first merge's unknown outcome", o.res, o.err)
					}
				}
			} else if a.err != nil || b.err != nil || !a.res.Merged || !a.res.BranchDeleted || a.res != b.res {
				t.Errorf("retries: %+v, %v and %+v, %v; want the first merge's result", a.res, a.err, b.res, b.err)
			}
			mu.Lock()
			defer mu.Unlock()
			if sent != 1 || len(w.calls()) != tc.deletes {
				t.Errorf("mutations %d, branch deletes %d; want 1, %d", sent, len(w.calls()), tc.deletes)
			}
		})
	}
}
