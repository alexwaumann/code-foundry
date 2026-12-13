package plugin_test

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/alexwaumann/code-foundry/internal/bus"
	"github.com/alexwaumann/code-foundry/internal/store/gh"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
)

type readResource func(context.Context, plugin.ResourceQuery) (json.RawMessage, error)

func (r readResource) ReadResource(ctx context.Context, q plugin.ResourceQuery) (json.RawMessage, error) {
	return r(ctx, q)
}

func resources(t *testing.T, r readResource) *env {
	t.Helper()
	return newEnv(t, func(o *plugin.Options) {
		o.Facts = &fakeFacts{threads: map[string]plugin.ThreadFacts{"s-1": {ID: "s-1"}}}
		o.Resources = r
	})
}

func TestResourceRead(t *testing.T) {
	var got plugin.ResourceQuery
	e := resources(t, func(_ context.Context, q plugin.ResourceQuery) (json.RawMessage, error) {
		got = q
		return json.RawMessage(`{"authenticated":true}`), nil
	})
	board, _, _, call := e.frontendCalls("pr.branch", "pr.dashboard", "pr.detail", "pr.reviewers", "pr.viewer")
	for _, tc := range []struct {
		name, args string
		want       plugin.ResourceQuery
	}{
		{"pr.viewer", "{}", plugin.ResourceQuery{Name: "pr.viewer"}},
		{"pr.dashboard", `{"projects":true}`, plugin.ResourceQuery{Name: "pr.dashboard", Projects: true}},
		{"pr.detail", `{"repo":"Octo/Project","number":7}`, plugin.ResourceQuery{Name: "pr.detail", Repo: "octo/project", Number: 7}},
		{"pr.branch", `{"repo":"O/R","branch":"Some/Branch"}`, plugin.ResourceQuery{Name: "pr.branch", Repo: "o/r", Branch: "Some/Branch"}},
		{"pr.reviewers", `{"repo":"o/r","number":12,"query":"Ada"}`, plugin.ResourceQuery{Name: "pr.reviewers", Repo: "o/r", Number: 12, Query: "Ada"}},
	} {
		r := call(board, true, tc.name, tc.args, nil)
		if got != tc.want || string(r.JSON) != `{"authenticated":true}` {
			t.Errorf("got %+v %s", got, r.JSON)
		}
	}
	call(board, false, "pr.viewer", "{}", plugin.ErrFailedPrecondition)
	for _, tc := range []struct{ name, args string }{
		{"pr.viewer", `{"projects":true}`}, {"pr.dashboard", `{"projects":null}`}, {"pr.dashboard", `{"projects":"false"}`},
		{"pr.detail", "null"}, {"pr.detail", "{}"}, {"pr.detail", `{"number":0,"repo":"o/r"}`}, {"pr.detail", `{"repo":"o/r","number":1.2}`},
		{"pr.detail", `{"repo":"o/r","number":1,"refresh":true}`}, {"pr.detail", `{"repo":"o/..","number":2}`},
		{"pr.branch", `{"repo":"o/r","branch":""}`}, {"pr.reviewers", `{"repo":"o/r","number":7,"query":["anything"]}`},
	} {
		call(board, true, tc.name, tc.args, plugin.ErrInvalidArgument)
	}
}

func TestPRSourceGrants(t *testing.T) {
	var got plugin.ResourceQuery
	e := resources(t, func(_ context.Context, q plugin.ResourceQuery) (json.RawMessage, error) {
		got = q
		return json.RawMessage(`{}`), nil
	})
	board, _, _, call := e.frontendCalls("pr.diff", "pr.file")
	head := strings.Repeat("a", 40)
	rev := strings.Repeat("f", 64)
	target := `{"repo":"O/R","number":7,"headSha":"` + head + `"`
	call(board, true, "pr.diff", target+`,"part":1,"revision":"`+rev+`"}`, nil)
	if got != (plugin.ResourceQuery{Name: "pr.diff", Repo: "o/r", Number: 7, HeadSHA: head, Part: 1, Revision: rev}) {
		t.Fatal(got)
	}
	call(board, true, "pr.file", target+`,"path":"a/b.ts"}`, nil)
	if got.Path != "a/b.ts" || got.HeadSHA != head {
		t.Fatal(got)
	}
	for _, bad := range []string{`,"part":-1}`, `,"part":1}`, `,"part":4,"revision":"` + rev + `"}`, `,"revision":"x"}`, `,"part":1,"revision":"x"}`, `,"path":"x"}`} {
		call(board, true, "pr.diff", target+bad, plugin.ErrInvalidArgument)
	}
	for _, path := range []string{"", "/absolute", "../escape", "a/../b", "."} {
		call(board, true, "pr.file", target+`,"path":"`+path+`"}`, plugin.ErrInvalidArgument)
	}
	call(board, true, "pr.file", `{"repo":"o/r","number":7,"path":"a","headSha":"HEAD"}`, plugin.ErrInvalidArgument)
	call(board, true, "pr.diff", `{"repo":"o/r","number":7}`, plugin.ErrInvalidArgument)
	call(board, true, "pr.detail", target+"}", plugin.ErrFailedPrecondition)
	for _, cmd := range []string{"pr.file", "pr.diff"} {
		board.Command, board.ReadOnly = cmd, true
		if _, err := e.m.WatchFrontendResource(t.Context(), board); !errors.Is(err, plugin.ErrFailedPrecondition) {
			t.Fatal(err)
		}
	}
}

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

func TestResourceWatch(t *testing.T) {
	var calls atomic.Int32
	e := resources(t, func(_ context.Context, q plugin.ResourceQuery) (json.RawMessage, error) {
		n := calls.Add(1)
		if n == 2 {
			return nil, errors.New("temporary outage")
		}
		return json.RawMessage(fmt.Sprint(n)), nil
	})
	board, detail, w, _ := e.frontendCalls("pr.detail", "thread.list")
	request := func(req plugin.FrontendCall, repo string) plugin.FrontendCall {
		req.ReadOnly, req.Command, req.ArgsJSON = true, "pr.detail", fmt.Sprintf(`{"number":7,"repo":%q}`, repo)
		return req
	}
	board, detail = request(board, "O/R"), request(detail, "o/r")
	for _, edit := range []func(*plugin.FrontendCall){
		func(q *plugin.FrontendCall) { q.Binding = detail.Binding },
		func(q *plugin.FrontendCall) { q.Version++ },
		func(q *plugin.FrontendCall) { q.Command = "thread.list" },
		func(q *plugin.FrontendCall) { q.Command = "pr.dashboard" },
		func(q *plugin.FrontendCall) { q.ReadOnly = false },
	} {
		req := board
		edit(&req)
		if _, err := e.m.WatchFrontendResource(t.Context(), req); !errors.Is(err, plugin.ErrFailedPrecondition) {
			t.Fatalf("accepted %+v: %v", req, err)
		}
	}
	if calls.Load() != 0 {
		t.Fatal("ungranted read reached host")
	}
	first, err := e.m.WatchFrontendResource(t.Context(), board)
	if err != nil {
		t.Fatal(err)
	}
	if got := snapshot(t, first); string(got.Data) != "1" {
		t.Fatalf("first: %s %v", got.Data, got.Err)
	}
	second, err := e.m.WatchFrontendResource(t.Context(), detail)
	if err != nil {
		t.Fatal(err)
	}
	if got := snapshot(t, second); string(got.Data) != "1" || calls.Load() != 1 {
		t.Fatal("late subscriber did not share the snapshot")
	}
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	artifact, err := e.m.WatchArtifactResource(ctx, "artifact", "pr.detail", board.ArgsJSON)
	if err != nil || string(snapshot(t, artifact).Data) != "1" || calls.Load() != 1 {
		t.Fatalf("artifact did not share plugin snapshot: %v", err)
	}
	cancel()
	waitClosed(t, artifact)
	invalidate := func(number int) { bus.Publish(e.m.Bus(), gh.PullRequestDetailUpdated{Slug: "o/r", Number: number}) }
	invalidate(8)
	invalidate(7)
	for _, ch := range []<-chan plugin.ResourceSnapshot{first, second} {
		if got := snapshot(t, ch); got.Err == nil || got.Data != nil {
			t.Fatalf("error: %+v", got)
		}
	}
	w.cancel()
	waitClosed(t, second)
	invalidate(7)
	if got := snapshot(t, first); string(got.Data) != "3" {
		t.Fatalf("recovery: %s %v", got.Data, got.Err)
	}
	if _, err := e.m.Disable(t.Context(), "demo"); err != nil {
		t.Fatal(err)
	}
	waitClosed(t, first)
}

func TestResourceLastConsumerCancelsRead(t *testing.T) {
	started, stopped := make(chan struct{}), make(chan struct{})
	e := resources(t, func(ctx context.Context, _ plugin.ResourceQuery) (json.RawMessage, error) {
		close(started)
		<-ctx.Done()
		close(stopped)
		return nil, ctx.Err()
	})
	req, _, _, _ := e.frontendCalls("pr.dashboard")
	req.Command, req.ReadOnly, req.ArgsJSON = "pr.dashboard", true, "{}"
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	ch, err := e.m.WatchFrontendResource(ctx, req)
	if err != nil {
		t.Fatal(err)
	}
	select {
	case <-started:
	case <-time.After(3 * time.Second):
		t.Fatal("no read")
	}
	cancel()
	waitClosed(t, ch)
	select {
	case <-stopped:
	case <-time.After(3 * time.Second):
		t.Fatal("read outlived its last consumer")
	}
}

func TestResourceLimits(t *testing.T) {
	e := resources(t, func(ctx context.Context, q plugin.ResourceQuery) (json.RawMessage, error) {
		if q.Projects {
			return make(json.RawMessage, (2<<20)+1), nil
		}
		return json.RawMessage("true"), nil
	})
	req, _, _, call := e.frontendCalls("pr.dashboard")
	call(req, true, "pr.dashboard", `{"projects":true}`, plugin.ErrFailedPrecondition)
	req.Command, req.ReadOnly, req.ArgsJSON = "pr.dashboard", true, "{}"
	for i := 0; i < 16; i++ {
		if _, err := e.m.WatchFrontendResource(t.Context(), req); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := e.m.WatchFrontendResource(t.Context(), req); !errors.Is(err, plugin.ErrFailedPrecondition) {
		t.Fatalf("limit ignored: %v", err)
	}
}

func TestResourceInitialReadRace(t *testing.T) {
	started := make(chan struct{})
	release := make(chan struct{})
	var calls atomic.Int32
	e := resources(t, func(ctx context.Context, q plugin.ResourceQuery) (json.RawMessage, error) {
		if calls.Add(1) == 1 {
			close(started)
			select {
			case <-ctx.Done():
				return nil, ctx.Err()
			case <-release:
			}
			return json.RawMessage("1"), nil
		}
		return json.RawMessage("2"), nil
	})
	req, _, _, _ := e.frontendCalls("pr.dashboard")
	req.Command, req.ReadOnly, req.ArgsJSON = "pr.dashboard", true, "{}"
	ch, err := e.m.WatchFrontendResource(t.Context(), req)
	if err != nil {
		t.Fatal(err)
	}
	select {
	case <-started:
	case <-time.After(3 * time.Second):
		t.Fatal("initial read did not start")
	}
	bus.Publish(e.m.Bus(), gh.DashboardUpdated{})
	close(release)
	got := snapshot(t, ch)
	if string(got.Data) == "1" {
		got = snapshot(t, ch)
	}
	if string(got.Data) != "2" {
		t.Errorf("in-flight invalidation lost: %+v", got)
	}
}

func TestDashboardUnchangedPoll(t *testing.T) {
	var calls atomic.Int32
	e := resources(t, func(context.Context, plugin.ResourceQuery) (json.RawMessage, error) {
		return json.RawMessage(fmt.Sprintf(`{"fetchedAt":%d}`, calls.Add(1))), nil
	})
	req, _, _, _ := e.frontendCalls("pr.dashboard")
	req.Command, req.ReadOnly, req.ArgsJSON = "pr.dashboard", true, "{}"
	ch, err := e.m.WatchFrontendResource(t.Context(), req)
	if err != nil {
		t.Fatal(err)
	}
	if got := snapshot(t, ch); string(got.Data) != `{"fetchedAt":1}` {
		t.Fatal(got)
	}
	bus.Publish(e.m.Bus(), gh.Polled{})
	if got := snapshot(t, ch); string(got.Data) != `{"fetchedAt":2}` {
		t.Fatal(got)
	}
}

func TestDashboardSearch(t *testing.T) {
	data := `{"projectOpen":{"searchUrl":"https://github.com/search?q=open"},"projectMerged":{"searchUrl":"https://github.com/search?q=merged"}}`
	e := resources(t, func(_ context.Context, q plugin.ResourceQuery) (json.RawMessage, error) {
		if q != (plugin.ResourceQuery{Name: "pr.dashboard"}) {
			t.Errorf("unexpected read %+v", q)
		}
		return json.RawMessage(data), nil
	})
	const op = "pr.search.open"
	req, _, _, call := e.frontendCalls(op)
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
	for _, data = range []string{`{}`, `{"projectOpen":{"searchUrl":"https://example.org/"}}`, `{"dashboardsDisabled":true,"projectOpen":{"searchUrl":"https://github.com/search?q=open"}}`} {
		call(req, false, op, `{"kind":"open"}`, plugin.ErrFailedPrecondition)
	}
}
