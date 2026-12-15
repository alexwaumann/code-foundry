package plugin_test

import (
	"context"
	"errors"
	"fmt"
	"sync/atomic"
	"testing"
	"time"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

func snapshot(t *testing.T, ch <-chan plugin.ResourceSnapshot) plugin.ResourceSnapshot {
	t.Helper()
	select {
	case v, ok := <-ch:
		if !ok {
			t.Fatal("unexpected end of subscription")
		}
		return v
	case <-time.After(3 * time.Second):
		t.Fatal("no resource update")
		return plugin.ResourceSnapshot{}
	}
}
func waitClosed(t *testing.T, ch <-chan plugin.ResourceSnapshot) {
	t.Helper()
	select {
	case _, ok := <-ch:
		if ok {
			t.Fatal("unexpected late snapshot")
		}
	case <-time.After(3 * time.Second):
		t.Fatal("subscription was retained")
	}
}

// What a mounted page may follow, and how its watch ends: with its tab, or with the plugin.
func TestResourceWatch(t *testing.T) {
	var calls atomic.Int32
	e := withBranches(t, func(context.Context, pageapi.PRBranchArgs) (value, error) {
		n := calls.Add(1)
		if n == 2 {
			return value{}, errors.New("temporary outage")
		}
		return value{N: n}, nil
	})
	board, detail, w, _ := e.frontendCalls()
	board, detail = following(board, "test.branch", branchArgs), following(detail, "test.branch", branchArgs)
	for _, edit := range []func(*plugin.FrontendCall){
		func(q *plugin.FrontendCall) { q.Command = "test.other" },
		func(q *plugin.FrontendCall) { q.ReadOnly = false },
	} {
		req := board
		edit(&req)
		if _, err := e.m.WatchFrontendResource(t.Context(), req); !errors.Is(err, plugin.ErrFailedPrecondition) {
			t.Fatalf("accepted %+v: %v", req, err)
		}
	}
	if calls.Load() != 0 {
		t.Fatal("a refused read reached the host")
	}
	first, err := e.m.WatchFrontendResource(t.Context(), board)
	if err != nil {
		t.Fatal(err)
	}
	wantValue(t, "the first page", first, 1)
	second, err := e.m.WatchFrontendResource(t.Context(), detail)
	if err != nil {
		t.Fatal(err)
	}
	wantValue(t, "the second page", second, 1)
	e.touch("topic")
	for _, ch := range []<-chan plugin.ResourceSnapshot{first, second} {
		wantFailure(t, snapshot(t, ch), pageapi.Failed, "temporary outage")
	}
	w.cancel()
	waitClosed(t, second)
	e.touch("topic")
	wantValue(t, "the page that stayed", first, 3)
	if _, err := e.m.Disable(t.Context(), "demo"); err != nil {
		t.Fatal(err)
	}
	waitClosed(t, first)
}

func TestResourceLimits(t *testing.T) {
	var calls atomic.Int32
	e := withBranches(t, numbered(&calls))
	board, _, _, _ := e.frontendCalls()
	board = following(board, "test.branch", branchArgs)
	for range 16 {
		if _, err := e.m.WatchFrontendResource(t.Context(), board); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := e.m.WatchFrontendResource(t.Context(), board); !errors.Is(err, plugin.ErrFailedPrecondition) {
		t.Fatalf("limit ignored: %v", err)
	}
}

// fakeGitHub is what the host reads of GitHub to check where a page goes.
type fakeGitHub struct {
	dashboard *v1.GetDashboardResponse
	detail    *v1.PullRequestDetail
	err       error
	asked     []string
}

func (g *fakeGitHub) GetDashboard(_ context.Context, q *connect.Request[v1.GetDashboardRequest]) (*connect.Response[v1.GetDashboardResponse], error) {
	g.asked = append(g.asked, fmt.Sprintf("dashboard projects=%t", q.Msg.GetWatchProjects()))
	return connect.NewResponse(g.dashboard), g.err
}

func (g *fakeGitHub) GetPullRequestDetail(_ context.Context, q *connect.Request[v1.GetPullRequestDetailRequest]) (*connect.Response[v1.GetPullRequestDetailResponse], error) {
	g.asked = append(g.asked, fmt.Sprintf("%s#%d refresh=%t", q.Msg.GetRepoSlug(), q.Msg.GetNumber(), q.Msg.GetRefresh()))
	return connect.NewResponse(&v1.GetPullRequestDetailResponse{Detail: g.detail}), g.err
}

// The window opens one of the app's two searches, and renews no lease to know them.
func TestDashboardSearch(t *testing.T) {
	list := func(url string) *v1.ProjectPullRequests { return &v1.ProjectPullRequests{SearchUrl: url} }
	github := &fakeGitHub{dashboard: &v1.GetDashboardResponse{ProjectOpen: list("https://github.com/search?q=open"), ProjectMerged: list("https://github.com/search?q=merged")}}
	e := newEnv(t, func(o *plugin.Options) { o.GitHub = github })
	const op = "pr.search.open"
	req, _, _, call := e.frontendCalls()
	call(req, false, op, `{"kind":"open"}`, plugin.ErrInvalidArgument)
	req.Interactive = true
	for _, kind := range []string{"open", "merged"} {
		got := call(req, false, op, fmt.Sprintf(`{"kind":%q}`, kind), nil)
		if string(got.JSON) != fmt.Sprintf(`"https://github.com/search?q=%s"`, kind) {
			t.Fatalf("%s: %s", kind, got.JSON)
		}
	}
	for _, args := range []string{`{}`, `{"kind":"other"}`, `{"kind":"open","url":"https://github.com/"}`} {
		call(req, false, op, args, plugin.ErrInvalidArgument)
	}
	for _, github.dashboard = range []*v1.GetDashboardResponse{
		{}, {ProjectOpen: list("https://example.org/")}, {DashboardsDisabled: true, ProjectOpen: list("https://github.com/search?q=open")},
	} {
		call(req, false, op, `{"kind":"open"}`, plugin.ErrFailedPrecondition)
	}
	github.err = errors.New("offline")
	call(req, false, op, `{"kind":"open"}`, plugin.ErrFailedPrecondition)
	for _, q := range github.asked {
		if q != "dashboard projects=false" {
			t.Errorf("asked for the %s", q)
		}
	}
}
