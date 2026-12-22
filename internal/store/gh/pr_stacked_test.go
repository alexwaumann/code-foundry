package gh

import (
	"context"
	"errors"
	"fmt"
	"slices"
	"strings"
	"testing"
	"time"
)

// stack adds open pull requests to mergeWorld that are based on #1's branch.
func stack(g *fakeGitHub, numbers ...int) {
	for _, n := range numbers {
		p := fakePR(fmt.Sprintf("PR_%d", n), "o/r", n, time.Date(2026, 10, 9, 12, 0, 0, 0, time.UTC))
		p.BaseRef, p.BaseSHA = "branch-1", "tip-of-branch-1"
		g.addPR(p, sectionAuthored)
	}
}

// Merging a pull request and deleting its branch leaves those stacked on it open, on the base
// it was merged into. When that cannot be, the branch stays.
func TestMergeKeepsStackedPullRequestsOpen(t *testing.T) {
	const merged = "Merged #1 (5e1f000)"
	many := make([]int, 101)
	for i := range many {
		many[i] = 100 + i
	}
	tests := []struct {
		name     string
		stacked  []int
		setup    func(g *fakeGitHub, w *fakeWriter)
		keep     bool // the branch, as nobody asked to delete it
		message  string
		deleted  bool
		onMain   []int // the stacked ones that have main as their base then
		contains bool  // message is only a part
	}{
		{name: "one", stacked: []int{21}, message: merged + "; moved #21 to main; deleted origin/branch-1", deleted: true, onMain: []int{21}},
		{name: "several", stacked: []int{22, 21}, message: merged + "; moved #21, #22 to main; deleted origin/branch-1", deleted: true, onMain: []int{21, 22}},
		{name: "the branch is kept anyway", stacked: []int{21}, keep: true, message: merged},
		{name: "a closed one is left alone", stacked: []int{21}, message: merged + "; deleted origin/branch-1", deleted: true,
			setup: func(g *fakeGitHub, _ *fakeWriter) {
				g.edit("PR_21", func(p *PullRequest) { p.State = PullRequestClosed })
			}},
		{name: "a fork's as well", stacked: []int{21}, message: merged + "; moved #21 to main; deleted origin/branch-1", deleted: true, onMain: []int{21},
			setup: func(g *fakeGitHub, _ *fakeWriter) {
				g.edit("PR_21", func(p *PullRequest) { p.IsCrossRepository = true })
			}},
		{name: "GitHub refuses to move the second", stacked: []int{21, 22}, onMain: []int{21},
			setup: func(g *fakeGitHub, _ *fakeWriter) { g.refuseBaseChange("PR_22", "A pull request already exists") },
			message: merged + "; moved #21 to main; kept origin/branch-1: #22 is based on it and could not be moved to main: " +
				"failed precondition: A pull request already exists"},
		{name: "no answer to the move", stacked: []int{21}, contains: true, message: merged + "; kept origin/branch-1: #21 is based on it and could not be moved to main: ",
			setup: func(g *fakeGitHub, _ *fakeWriter) {
				g.failNext("ChangePullRequestBase", fmt.Errorf("%w: Bad Gateway (HTTP 502)", ErrServerTimeout))
			}},
		{name: "nobody knows which there are", stacked: []int{21}, contains: true, message: merged + "; kept origin/branch-1: cannot tell which open pull requests are based on it: ",
			setup: func(g *fakeGitHub, _ *fakeWriter) {
				g.failNext("StackedPullRequests", fmt.Errorf("%w: Bad Gateway (HTTP 502)", ErrServerTimeout))
			}},
		{name: "more than one request tells", stacked: many, message: merged + "; kept origin/branch-1: 101 open pull requests are based on it, too many to move"},
		{name: "the delete fails after the move", stacked: []int{21}, onMain: []int{21},
			setup: func(_ *fakeGitHub, w *fakeWriter) {
				w.setAnswer(func(string, string) error { return fmt.Errorf("%w: Must have admin rights", ErrPermissionDenied) })
			},
			message: merged + "; moved #21 to main; kept origin/branch-1: permission denied on github: Must have admin rights"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			ctx := context.Background()
			g, w, s, _, _ := mergeWorld(t, unlisted)
			w.deletesBranches(g)
			stack(g, tt.stacked...)
			if tt.setup != nil {
				tt.setup(g, w)
			}
			res, err := s.MergePullRequest(ctx, "o/r", 1, MergeRequest{Method: MergeSquash, DeleteBranch: !tt.keep})
			if err != nil || !res.Merged || res.BranchDeleted != tt.deleted || res.Message != tt.message && (!tt.contains || !strings.HasPrefix(res.Message, tt.message)) {
				t.Errorf("got %+v, %v\nwant %q, deleted %t", res, err, tt.message, tt.deleted)
			}
			var onMain []int
			for _, n := range tt.stacked {
				g.edit(fmt.Sprintf("PR_%d", n), func(p *PullRequest) {
					if p.State != PullRequestOpen && tt.name != "a closed one is left alone" {
						t.Errorf("#%d is %s", n, p.State)
					}
					if p.BaseRef == "main" {
						onMain = append(onMain, n)
					}
				})
			}
			slices.Sort(onMain)
			if !slices.Equal(onMain, tt.onMain) {
				t.Errorf("on main: %v, want %v", onMain, tt.onMain)
			}
			if n := len(w.calls()); !tt.deleted && tt.name != "the delete fails after the move" && n != 0 {
				t.Errorf("%d branch deletes, want none", n)
			}
		})
	}
}

// A branch deleted without a merge: the pull requests based on it move, or it is known which
// ones did not, so that the branch can stay.
func TestMoveStackedPullRequests(t *testing.T) {
	tests := []struct {
		name        string
		setup       func(g *fakeGitHub)
		moved, left []int
		err         string // part of it
	}{
		{name: "all", moved: []int{21, 22, 23}},
		{name: "GitHub refuses the second", moved: []int{21}, left: []int{22, 23}, err: "#22 is based on it and could not be moved to main: failed precondition: A pull request already exists",
			setup: func(g *fakeGitHub) { g.refuseBaseChange("PR_22", "A pull request already exists") }},
		{name: "nobody knows which there are", err: "cannot tell which open pull requests are based on it: ",
			setup: func(g *fakeGitHub) {
				g.failNext("StackedPullRequests", fmt.Errorf("%w: Bad Gateway (HTTP 502)", ErrServerTimeout))
			}},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			ctx := context.Background()
			g, _, s, _, _ := mergeWorld(t, unlisted)
			stack(g, 23, 21, 22)
			if got, err := s.StackedPullRequests(ctx, "O/R", "branch-1"); err != nil || !slices.Equal(got, []int{21, 22, 23}) {
				t.Fatalf("stacked %v, %v", got, err)
			}
			if tt.setup != nil {
				tt.setup(g)
			}
			moved, left, err := s.MoveStackedPullRequests(ctx, "O/R", "branch-1", "main")
			if !slices.Equal(moved, tt.moved) || !slices.Equal(left, tt.left) || (err == nil) != (tt.err == "") || err != nil && !strings.Contains(err.Error(), tt.err) {
				t.Errorf("moved %v, left %v, %v\nwant %v, %v, %q", moved, left, err, tt.moved, tt.left, tt.err)
			}
			if err != nil {
				return
			}
			if got, err := s.StackedPullRequests(ctx, "o/r", "branch-1"); err != nil || len(got) != 0 {
				t.Errorf("still based on it: %v, %v", got, err)
			}
		})
	}
}

// Whoever shows a stacked pull request sees its new base before the merge resolves.
func TestMergeShowsTheNewBase(t *testing.T) {
	ctx := context.Background()
	g, w, s, _, events := mergeWorld(t)
	w.deletesBranches(g)
	stack(g, 21)
	if d, err := s.FullPullRequest(ctx, "o/r", 21, false); err != nil || d.PullRequest.BaseRef != "branch-1" {
		t.Fatalf("base = %s, %v", d.PullRequest.BaseRef, err)
	}
	drain(events)
	if _, err := s.MergePullRequest(ctx, "o/r", 1, MergeRequest{Method: MergeSquash, DeleteBranch: true}); err != nil {
		t.Fatal(err)
	}
	told := false
	for len(events.C()) > 0 {
		ev := <-events.C()
		told = told || ev.Number == 21
	}
	if e, ok := s.full.entry(fullKey{"o/r", 21}); !told || !ok || e.d.PullRequest.BaseRef != "main" || e.d.PullRequest.BaseSHA != "tip-of-main" {
		t.Errorf("told %t; base = %s at %s, want main", told, e.d.PullRequest.BaseRef, e.d.PullRequest.BaseSHA)
	}
}

// GitHub denies everybody to reopen a pull request whose branch is gone. The error says which.
func TestReopenWithoutItsBranches(t *testing.T) {
	tests := []struct {
		name   string
		gone   []string
		denied bool
		err    error
		want   string
	}{
		{"the base", []string{"main"}, false, ErrFailedPrecondition, "pull request #1 cannot be reopened: its base branch main was deleted on GitHub; restore that branch first"},
		{"its own", []string{"branch-1"}, false, ErrFailedPrecondition, "pull request #1 cannot be reopened: its branch branch-1 was deleted on GitHub; restore that branch first"},
		{"both", []string{"main", "branch-1"}, false, ErrFailedPrecondition, "pull request #1 cannot be reopened: its base branch main and its own branch branch-1 were deleted on GitHub; restore both first"},
		{"neither, and no permission", nil, true, ErrPermissionDenied, "GitHub does not let you reopen pull request #1 in o/r (it takes the author, or triage access or more)"},
	}
	for _, tt := range tests {
		for _, listed := range []bool{false, true} { // listed: known as closed, so it is asked at once
			t.Run(fmt.Sprintf("%s, listed %t", tt.name, listed), func(t *testing.T) {
				ctx := context.Background()
				g, _, s, _, _ := mergeWorld(t, unlisted)
				g.edit("PR_1", func(p *PullRequest) { p.State = PullRequestClosed })
				for _, b := range tt.gone {
					g.deleteBranch("o/r", b)
				}
				g.denyClose(tt.denied)
				want := tt.err
				if listed {
					g.edit("PR_1", func(p *PullRequest) {
						s.records.observe(fullKey{"o/r", 1}, readAnswer(*p, s.nextReqSeq(), s.opts.Now()))
					})
				}
				_, err := s.SetPullRequestClosed(ctx, "o/r", 1, false)
				if listed && tt.denied {
					if !errors.Is(err, want) {
						t.Errorf("err = %v", err)
					}
					return
				}
				if !errors.Is(err, want) || !strings.HasSuffix(err.Error(), tt.want) {
					t.Errorf("err = %v\nwant %q", err, tt.want)
				}
			})
		}
	}
}
