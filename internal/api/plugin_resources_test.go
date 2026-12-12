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

func TestReadPRSource(t *testing.T) {
	store := ghtest.New(bus.New())
	h := NewGh(store)
	d := detailFixture(time.Now())
	head := strings.Repeat("b", 40)
	d.PullRequest.HeadSHA, d.PullRequest.HeadRepoSlug = head, "fork/repo"
	store.SetFullPullRequest("o/r", d)
	q := plugin.ResourceQuery{Repo: "o/r", Number: 7, Name: "pr.file", HeadSHA: head, Path: "src/file"}
	store.SetPullRequestFile("fork/repo", head, q.Path, gh.PullRequestFile{Contents: []byte("abc"), Truncated: true})
	got, err := h.ReadResource(t.Context(), q)
	if err != nil || !strings.Contains(string(got), `"contents":"YWJj"`) || !strings.Contains(string(got), `"truncated":true`) {
		t.Fatal(string(got), err)
	}
	q.HeadSHA = strings.Repeat("a", 40)
	if _, err := h.ReadResource(t.Context(), q); err == nil {
		t.Fatal("accepted a different commit")
	}
	patch := gh.PullRequestDiff{HeadSHA: head, BaseSHA: strings.Repeat("c", 40), Truncated: true,
		Diff: strings.Repeat("x", plugin.DiffPartBytes-1) + "😺" + strings.Repeat("\x00", 3*plugin.DiffPartBytes-3)}
	store.SetPullRequestDiff("o/r", 7, patch)
	q = plugin.ResourceQuery{Repo: "o/r", Number: 7, Name: "pr.diff", HeadSHA: head}
	var data strings.Builder
	for i := range 4 {
		q.Part = i
		got, err := h.ReadResource(t.Context(), q)
		if err != nil || len(got) >= 2<<20 {
			t.Fatal(i, err, len(got))
		}
		var part struct {
			Revision, HeadSHA, BaseSHA string
			More, Truncated            bool
			Contents                   []byte
		}
		if err := json.Unmarshal(got, &part); err != nil || !part.Truncated || part.More != (i < 3) || part.HeadSHA != head || part.BaseSHA != patch.BaseSHA || len(part.Revision) != 64 {
			t.Fatalf("part %d %v", i, err)
		}
		data.Write(part.Contents)
		q.Revision = part.Revision
	}
	if data.String() != patch.Diff {
		t.Fatal("patch changed while paginating")
	}
	for _, update := range []func(*gh.PullRequestDiff){
		func(p *gh.PullRequestDiff) { p.Diff = "y" + p.Diff[1:] },
		func(p *gh.PullRequestDiff) { p.BaseSHA = strings.Repeat("d", 40) },
		func(p *gh.PullRequestDiff) { p.HeadSHA = strings.Repeat("e", 40) },
		func(p *gh.PullRequestDiff) { p.Truncated = false },
	} {
		changed := patch
		update(&changed)
		store.SetPullRequestDiff("o/r", 7, changed)
		if _, err := h.ReadResource(t.Context(), q); err == nil {
			t.Fatal("accepted a different patch")
		}
	}
}
