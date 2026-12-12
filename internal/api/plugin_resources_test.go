package api

import (
	"context"
	"encoding/json"
	"strings"
	"testing"
	"time"

	"connectrpc.com/connect"
	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/bus"
	"github.com/alexwaumann/code-foundry/internal/store/gh"
	"github.com/alexwaumann/code-foundry/internal/store/gh/ghtest"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
)

func TestGitHubResources(t *testing.T) {
	store := ghtest.New(bus.New())
	h := NewGh(store)
	d := detailFixture(time.Now())
	d.Refreshing = true
	store.SetViewer(gh.ViewerState{Authenticated: true, Viewer: &gh.Viewer{ID: "node", Login: "Ada"}})
	store.SetFullPullRequest("o/r", d)
	store.SetDashboard(gh.Dashboard{ReviewRequested: []gh.PullRequest{d.PullRequest}, LastError: "partial"})
	store.SetBranchPullRequests(gh.BranchPullRequests{Slug: "o/r", HeadRef: "feature", PullRequests: []gh.PullRequest{d.PullRequest}})
	store.SetReviewerCandidates("o/r", 7, gh.ReviewerCandidates{Candidates: []gh.ReviewerCandidate{{Login: "Tess"}}})
	for _, tc := range []struct {
		q    plugin.ResourceQuery
		want []string
	}{
		{plugin.ResourceQuery{Name: "pr.viewer"}, []string{`"login":"Ada"`, `"authenticated":true`}},
		{plugin.ResourceQuery{Name: "pr.dashboard", Projects: true}, []string{`"authored":[]`, `"reviewRequested":[{`, `"lastError":"partial"`}},
		{plugin.ResourceQuery{Name: "pr.detail", Repo: "o/r", Number: 7}, []string{`"headSha":"abc"`, `"refreshing":true`, `"number":7`}},
		{plugin.ResourceQuery{Name: "pr.branch", Repo: "o/r", Branch: "feature"}, []string{`"pullRequests":[{`}},
		{plugin.ResourceQuery{Name: "pr.reviewers", Repo: "o/r", Number: 7, Query: "Tes"}, []string{`"login":"Tess"`}},
	} {
		raw, err := h.ReadResource(t.Context(), tc.q)
		if err != nil || !json.Valid(raw) {
			t.Fatalf("%s: %v", tc.q.Name, err)
		}
		for _, want := range tc.want {
			if !strings.Contains(string(raw), want) {
				t.Errorf("%s missing %s in %.450s", tc.q.Name, want, raw)
			}
		}
	}
}

func TestWatchFrontendResource(t *testing.T) {
	_, surfaces, c := newSurfaceServer(t)
	surfaces.Resource = func(ctx context.Context, r plugin.FrontendCall) (<-chan plugin.ResourceSnapshot, error) {
		if r.Instance != "demo/global" || r.Binding != "binding" || r.Version != 4 || r.Command != "pr.viewer" || r.ArgsJSON != "{}" || !r.ReadOnly {
			return nil, plugin.ErrFailedPrecondition
		}
		ch := make(chan plugin.ResourceSnapshot, 2)
		ch <- plugin.ResourceSnapshot{Err: plugin.ErrFailedPrecondition}
		ch <- plugin.ResourceSnapshot{Data: json.RawMessage(`{"authenticated":false}`)}
		close(ch)
		return ch, nil
	}
	req := &v1.WatchFrontendResourceRequest{Instance: "demo/global", Binding: "binding", Version: 4, Resource: "pr.viewer", ArgsJson: "{}"}
	s, err := c.WatchFrontendResource(t.Context(), connect.NewRequest(req))
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	if !s.Receive() || s.Msg().Error == "" || !s.Receive() || s.Msg().DataJson != `{"authenticated":false}` || s.Receive() || s.Err() != nil {
		t.Fatalf("bad resource stream %v", s.Err())
	}
}
