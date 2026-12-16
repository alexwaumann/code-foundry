package daemon

import (
	"context"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"maps"
	"slices"
	"sync/atomic"
	"testing"
	"time"

	"github.com/alexwaumann/code-foundry/internal/bus"
	"github.com/alexwaumann/code-foundry/internal/store/gh"
	"github.com/alexwaumann/code-foundry/internal/store/project"
	"github.com/alexwaumann/code-foundry/internal/store/thread"
)

func quietLog() *slog.Logger { return slog.New(slog.NewTextHandler(io.Discard, nil)) }

// Which projects a merge has fetched, and how soon.
func TestFetchesAfter(t *testing.T) {
	onBranch := func(branch, upstream string) []project.Worktree {
		return []project.Worktree{{Branch: branch, Status: project.Status{Upstream: upstream}}}
	}
	projects := &project.Snapshot{Projects: []project.Project{
		{ID: "main", GitHubSlug: "O/R", DefaultBranch: "main"},
		{ID: "release", GitHubSlug: "o/r", DefaultBranch: "dev", Worktrees: onBranch("release", "")},
		{ID: "feat", GitHubSlug: "o/r", DefaultBranch: "dev", Worktrees: onBranch("mine", "origin/feat")},
		{ID: "other", GitHubSlug: "o/other", DefaultBranch: "main"},
		{ID: "local", DefaultBranch: "main"},
	}}
	const gap = mergedFetchGap
	for _, tt := range []struct {
		name string
		e    gh.PullRequestLanded
		want map[string]time.Duration
	}{
		{"made here", gh.PullRequestLanded{Slug: "o/r", BaseRef: "x", HeadRef: "y", Here: true}, map[string]time.Duration{"main": 0, "release": 0, "feat": 0}},
		{"seen, into the default branch", gh.PullRequestLanded{Slug: "o/r", BaseRef: "main", HeadRef: "y"}, map[string]time.Duration{"main": gap}},
		{"seen, a checkout has the base", gh.PullRequestLanded{Slug: "o/r", BaseRef: "release", HeadRef: "y"}, map[string]time.Duration{"release": gap}},
		{"seen, a checkout has the branch", gh.PullRequestLanded{Slug: "o/r", BaseRef: "x", HeadRef: "feat"}, map[string]time.Duration{"feat": gap}},
		{"seen, nobody has either", gh.PullRequestLanded{Slug: "o/r", BaseRef: "x", HeadRef: "y"}, map[string]time.Duration{}},
		{"of no project here", gh.PullRequestLanded{Slug: "o/else", BaseRef: "main", Here: true}, map[string]time.Duration{}},
	} {
		if got := fetchesAfter(tt.e, projects); !maps.Equal(got, tt.want) {
			t.Errorf("%s: %v, want %v", tt.name, got, tt.want)
		}
	}
}

type fetchedSoon chan string

func (f fetchedSoon) FetchSoon(id string, gap time.Duration) { f <- fmt.Sprintf("%s %v", id, gap) }

func TestStartMergedFetches(t *testing.T) {
	b, fetched := bus.New(), make(fetchedSoon, 8)
	projects := &project.Snapshot{Projects: []project.Project{{ID: "p", GitHubSlug: "o/r", DefaultBranch: "main"}}}
	stop := startMergedFetches(t.Context(), quietLog(), func() *project.Snapshot { return projects }, fetched, b)
	bus.Publish(b, gh.PullRequestLanded{Slug: "o/r", Number: 1, BaseRef: "main", Here: true})
	if got := <-fetched; got != "p 0s" {
		t.Errorf("fetched %q", got)
	}
	stop()
	if len(fetched) != 0 {
		t.Error("fetched twice")
	}
}

// What checkouts say about pushes, one look after another.
func TestSyncedHeads(t *testing.T) {
	at := func(head, upstream string, ahead, behind int) project.Worktree {
		return project.Worktree{Branch: "b", Head: head, Status: project.Status{Upstream: upstream, Ahead: ahead, Behind: behind, RefreshedAt: time.Unix(1, 0)}}
	}
	for _, tt := range []struct {
		name  string
		looks [][]project.Worktree
		want  []string // what each look finds pushed
	}{
		{"commit, then push", [][]project.Worktree{{at("a", "origin/x", 0, 0)}, {at("b", "origin/x", 1, 0)}, {at("b", "origin/x", 0, 0)}, {at("b", "origin/x", 0, 0)}},
			[]string{"", "", "x b", ""}},
		{"a commit that was there at first", [][]project.Worktree{{at("b", "origin/x", 1, 0)}, {at("b", "origin/x", 0, 0)}}, []string{"", "x b"}},
		{"a fetch of somebody else's push", [][]project.Worktree{{at("a", "origin/x", 0, 0)}, {at("a", "origin/x", 0, 2)}}, []string{"", ""}},
		{"and a pull of it", [][]project.Worktree{{at("a", "origin/x", 0, 2)}, {at("c", "origin/x", 0, 0)}}, []string{"", "x c"}},
		{"a stack rebased and pushed", [][]project.Worktree{{at("a", "origin/x", 0, 0), at("b", "origin/y", 0, 0)}, {at("c", "origin/x", 1, 1), at("d", "origin/y", 2, 1)},
			{at("c", "origin/x", 0, 0), at("d", "origin/y", 0, 0)}}, []string{"", "", "x c y d"}},
		{"two checkouts of one branch", [][]project.Worktree{{at("a", "origin/x", 0, 0), at("a", "origin/x", 0, 0)}, {at("b", "origin/x", 0, 0), at("a", "origin/x", 0, 1)},
			{at("b", "origin/x", 0, 0), at("a", "origin/x", 0, 1)}}, []string{"", "x b", ""}},
		{"a new checkout", [][]project.Worktree{nil, {at("a", "origin/x", 0, 0)}}, []string{"", ""}},
		{"the default branch", [][]project.Worktree{{at("a", "origin/main", 0, 0)}, {at("b", "origin/main", 0, 0)}}, []string{"", ""}},
		{"another remote", [][]project.Worktree{{at("a", "fork/x", 0, 0)}, {at("b", "fork/x", 0, 0)}}, []string{"", ""}},
		{"a status that failed", [][]project.Worktree{{at("a", "origin/x", 0, 0)},
			{{Head: "b", Status: project.Status{Upstream: "origin/x", Error: "no", RefreshedAt: time.Unix(1, 0)}}}}, []string{"", ""}},
	} {
		t.Run(tt.name, func(t *testing.T) {
			heads := syncedHeads{}
			for i, wts := range tt.looks {
				var pushed map[headKey]string
				pushed, heads = heads.next(&project.Snapshot{Projects: []project.Project{{GitHubSlug: "O/r", DefaultBranch: "main", Worktrees: wts}}})
				got := ""
				for _, k := range slices.SortedFunc(maps.Keys(pushed), func(a, b headKey) int { return int(a.head[0]) - int(b.head[0]) }) {
					got += fmt.Sprintf(" %s %s", k.head, pushed[k])
				}
				if want := tt.want[i]; got != want && got != " "+want {
					t.Errorf("look %d found %q, want %q", i+1, got, want)
				}
			}
		})
	}
}

type toldPushed chan string

func (p toldPushed) HeadPushed(_ context.Context, slug, head, sha string) bool {
	p <- slug + " " + head + " " + sha
	return true
}

// A push is told once the checkouts say so, whatever project it is in.
func TestStartPushedHeads(t *testing.T) {
	var now atomic.Pointer[project.Snapshot]
	look := func(head string, ahead int) {
		now.Store(&project.Snapshot{Projects: []project.Project{{ID: "p", GitHubSlug: "o/r", DefaultBranch: "main", Worktrees: []project.Worktree{
			{Branch: "x", Head: head, Status: project.Status{Upstream: "origin/x", Ahead: ahead, RefreshedAt: time.Unix(1, 0)}}}}}})
	}
	look("a", 0)
	b, told := bus.New(), make(toldPushed, 8)
	stop := startPushedHeads(t.Context(), quietLog(), now.Load, told, b, 0)
	defer stop()
	look("b", 0)
	bus.Publish[project.Event](b, project.WorktreeUpdated{})
	if got := <-told; got != "o/r x b" {
		t.Errorf("told %q", got)
	}
}

// Each pull request that a transcript links is told once, and only while the link is new.
func TestOpenedLinks(t *testing.T) {
	now := time.Unix(1e9, 0)
	link := func(number int, age time.Duration, source thread.LinkSource) thread.LinkedPullRequest {
		return thread.LinkedPullRequest{Slug: "O/r", Number: number, LinkedAt: now.Add(-age), Source: source}
	}
	told := openedLinks{}
	th := thread.Thread{LinkedPullRequests: []thread.LinkedPullRequest{
		link(1, time.Second, thread.LinkClaude), link(2, openedWithin, thread.LinkClaude), link(3, time.Second, thread.LinkBranch), link(4, time.Second, thread.LinkChild),
	}}
	if got := fmt.Sprint(told.next(th, now)); got != "[o/r#1]" {
		t.Errorf("told %s", got)
	}
	if got := told.next(th, now); got != nil {
		t.Errorf("told again: %v", got)
	}
	if got := told.next(th, now.Add(openedWithin)); got != nil || len(told) != 0 {
		t.Errorf("later: %v, and it keeps %v", got, told)
	}
}

type toldOpened chan string

func (o toldOpened) PullRequestOpened(_ context.Context, slug string, number int) error {
	o <- fmt.Sprintf("%s#%d", slug, number)
	return errors.New("offline")
}

func TestStartOpenedPullRequests(t *testing.T) {
	b, told := bus.New(), make(toldOpened, 8)
	stop := startOpenedPullRequests(t.Context(), quietLog(), told, b)
	th := thread.Thread{LinkedPullRequests: []thread.LinkedPullRequest{{Slug: "o/r", Number: 7, LinkedAt: time.Now(), Source: thread.LinkClaude}}}
	for range 2 {
		bus.Publish[thread.Event](b, thread.Updated{Thread: th})
	}
	if got := <-told; got != "o/r#7" {
		t.Errorf("told %s", got)
	}
	stop()
	if len(told) != 0 {
		t.Error("told twice")
	}
}
