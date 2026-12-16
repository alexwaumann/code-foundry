package pageop_test

import (
	"context"
	"fmt"
	"slices"
	"strings"
	"sync"
	"testing"
	"testing/synctest"
	"time"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1/codefoundryv1connect"
	"github.com/alexwaumann/code-foundry/internal/bus"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/db/dbtest"
	"github.com/alexwaumann/code-foundry/internal/pageop"
	"github.com/alexwaumann/code-foundry/internal/store/gh"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// manager is a plugin store whose page operations d's providers answer.
func manager(t *testing.T, d pageop.Deps, change ...func(*plugin.Options)) *plugin.Manager {
	t.Helper()
	o := plugin.Options{
		Dir: t.TempDir(), DataDir: t.TempDir(), LogDir: t.TempDir(), DB: dbtest.Open(t), Commands: command.NewRegistry(), Bus: d.Bus,
		Providers: providers(t, d),
	}
	for _, f := range change {
		f(&o)
	}
	m, err := plugin.New(o)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = m.Close() })
	return m
}

// askedGitHub keeps what it is asked, in words, and answers with nothing.
type askedGitHub struct {
	codefoundryv1connect.UnimplementedGhServiceHandler
	mu    sync.Mutex
	asked []string
}

func ask[T any](g *askedGitHub, format string, args ...any) (*connect.Response[T], error) {
	g.mu.Lock()
	defer g.mu.Unlock()
	g.asked = append(g.asked, fmt.Sprintf(format, args...))
	return connect.NewResponse(new(T)), nil
}

func (g *askedGitHub) GetViewer(context.Context, *connect.Request[v1.GetViewerRequest]) (*connect.Response[v1.GetViewerResponse], error) {
	return ask[v1.GetViewerResponse](g, "viewer")
}

func (g *askedGitHub) GetDashboard(_ context.Context, q *connect.Request[v1.GetDashboardRequest]) (*connect.Response[v1.GetDashboardResponse], error) {
	return ask[v1.GetDashboardResponse](g, "dashboard projects=%t", q.Msg.GetWatchProjects())
}

func (g *askedGitHub) GetBranchPullRequests(_ context.Context, q *connect.Request[v1.GetBranchPullRequestsRequest]) (*connect.Response[v1.GetBranchPullRequestsResponse], error) {
	return ask[v1.GetBranchPullRequestsResponse](g, "branch %s %s", q.Msg.GetRepoSlug(), q.Msg.GetHeadRef())
}

func (g *askedGitHub) GetPullRequestDetail(_ context.Context, q *connect.Request[v1.GetPullRequestDetailRequest]) (*connect.Response[v1.GetPullRequestDetailResponse], error) {
	return ask[v1.GetPullRequestDetailResponse](g, "detail %s#%d refresh=%t", q.Msg.GetRepoSlug(), q.Msg.GetNumber(), q.Msg.GetRefresh())
}

func (g *askedGitHub) ListReviewerCandidates(_ context.Context, q *connect.Request[v1.ListReviewerCandidatesRequest]) (*connect.Response[v1.ListReviewerCandidatesResponse], error) {
	return ask[v1.ListReviewerCandidatesResponse](g, "reviewers %s#%d %q", q.Msg.GetRepoSlug(), q.Msg.GetNumber(), q.Msg.GetQuery())
}

// takeAsked is what it was asked since the last time.
func (g *askedGitHub) takeAsked() []string {
	g.mu.Lock()
	defer g.mu.Unlock()
	out := g.asked
	g.asked = nil
	return out
}

// Each watch reads again at what may change its value and at nothing else. One of something
// that the GitHub store polls only while somebody reads it reads it twice in the time after
// which the store would stop, or it would go stale on the page.
func TestWatches(t *testing.T) {
	detail := func(slug string, number int, unchanged bool) gh.PullRequestDetailUpdated {
		return gh.PullRequestDetailUpdated{Slug: slug, Number: number, Unchanged: unchanged}
	}
	// All that the GitHub store publishes about what a page can watch.
	events := map[string]func(*bus.Bus) int{
		"another viewer":             publish(gh.ViewerUpdated{}),
		"the dashboard":              publish(gh.DashboardUpdated{}),
		"a poll":                     publish(gh.Polled{}),
		"the branch":                 publish(gh.BranchPullRequestsUpdated{Slug: "o/r", HeadRef: "topic"}),
		"another branch":             publish(gh.BranchPullRequestsUpdated{Slug: "o/r", HeadRef: "other"}),
		"another repo's branch":      publish(gh.BranchPullRequestsUpdated{Slug: "o/other", HeadRef: "topic"}),
		"the pull request":           publish(detail("o/r", 7, false)),
		"the pull request unchanged": publish(detail("o/r", 7, true)),
		"another pull request":       publish(detail("o/r", 8, false)),
		"another repo's":             publish(detail("o/other", 7, false)),
	}
	tested := map[string]bool{ // in their own files
		"git.worktrees": true, "git.worktree": true, "git.changes": true, "git.refs": true, "file.stat": true,
		"project.list": true, "project.get": true, "workspace.list": true, "workspace.get": true,
		"ember.status": true, "ember.board": true, "ember.task": true, "ember.request.list": true, "ember.request.messages": true, "ember.followup.list": true,
		"ember.memory.list": true, "ember.task.versions": true, "ember.archive.list": true, "memory.get": true, "search.get": true, "search.recent": true, "search.activity": true,
		"dictation.status": true, "dictation.session": true,
		"action.list": true, "action.get": true, "action.last": true, "action.runs": true, "action.run.get": true, "action.run.output": true,
		"terminal.list": true, "terminal.get": true, "terminal.text": true,
		"git.operations": true, "git.operation.get": true, "git.operation.output": true,
	}
	for _, tc := range threadWatches {
		tested[tc.op] = true
	}
	for _, tc := range []struct {
		op, args string
		asks     string
		at       []string
		leased   bool
	}{
		{"pr.viewer", `{}`, "viewer", []string{"another viewer"}, false},
		{"pr.dashboard", `{}`, "dashboard projects=false", []string{"a poll", "another viewer", "the dashboard"}, false},
		{"pr.dashboard", `{"projects":true}`, "dashboard projects=true", []string{"a poll", "another viewer", "the dashboard"}, true},
		{"pr.branch", `{"repo":"O/R","branch":" topic "}`, "branch o/r topic", []string{"another viewer", "the branch"}, true},
		{"pr.detail", `{"repo":"O/R","number":7}`, "detail o/r#7 refresh=false", []string{"another viewer", "the pull request", "the pull request unchanged"}, true},
		{"pr.reviewers", `{"repo":"O/R","number":7,"query":" a b"}`, `reviewers o/r#7 " a b"`, []string{"another viewer", "the pull request"}, false},
	} {
		tested[tc.op] = true
		t.Run(tc.op+" "+tc.args, func(t *testing.T) {
			synctest.Test(t, func(t *testing.T) {
				d, github := deps(), &askedGitHub{}
				d.Gh = github
				m := manager(t, d)
				ctx, cancel := context.WithCancel(t.Context())
				defer cancel()
				if _, err := m.WatchArtifactResource(ctx, "doc", tc.op, tc.args); err != nil {
					t.Fatal(err)
				}
				want := func(when string, reads int) {
					t.Helper()
					synctest.Wait()
					if got := github.takeAsked(); !slices.Equal(got, slices.Repeat([]string{tc.asks}, reads)) {
						t.Errorf("%s: asked %q, want %d times %q", when, got, reads, tc.asks)
					}
				}
				want("at first", 1)
				for name, event := range events {
					event(d.Bus)
					want("after "+name, map[bool]int{true: 1}[slices.Contains(tc.at, name)])
				}
				leases := 0
				if tc.leased {
					leases = 1
				}
				time.Sleep(gh.DefaultHotLease - time.Second)
				want("before the store's lease ends", leases)
				time.Sleep(10 * gh.DefaultHotLease)
				want("ten leases later", 20*leases)

				cancel()
				synctest.Wait()
				for name, event := range events {
					if n := event(d.Bus); n != 0 {
						t.Errorf("%d still listen for %s after the page left", n, name)
					}
				}
				time.Sleep(10 * gh.DefaultHotLease)
				want("after the page left", 0)
			})
		})
	}
	for _, op := range pageapi.Operations() {
		if op.Watch && !tested[op.Name] && !strings.HasPrefix(op.Name, "companion.") {
			t.Errorf("%s can be watched and has no case", op.Name)
		}
	}
}

func publish[T any](event T) func(*bus.Bus) int {
	return func(b *bus.Bus) int { return bus.Publish(b, event) }
}
