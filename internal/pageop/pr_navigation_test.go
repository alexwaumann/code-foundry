package pageop_test

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"testing"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1/codefoundryv1connect"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// linkGitHub is what the host reads of GitHub to find where a navigation leads.
type linkGitHub struct {
	codefoundryv1connect.UnimplementedGhServiceHandler
	dashboard *v1.GetDashboardResponse
	detail    *v1.PullRequestDetail
	err       error
	asked     map[string]bool
}

func (g *linkGitHub) GetDashboard(_ context.Context, q *connect.Request[v1.GetDashboardRequest]) (*connect.Response[v1.GetDashboardResponse], error) {
	g.asked[fmt.Sprintf("dashboard projects=%t", q.Msg.GetWatchProjects())] = true
	return connect.NewResponse(g.dashboard), g.err
}

func (g *linkGitHub) GetPullRequestDetail(_ context.Context, q *connect.Request[v1.GetPullRequestDetailRequest]) (*connect.Response[v1.GetPullRequestDetailResponse], error) {
	g.asked[fmt.Sprintf("%s#%d refresh=%t", q.Msg.GetRepoSlug(), q.Msg.GetNumber(), q.Msg.GetRefresh())] = true
	return connect.NewResponse(&v1.GetPullRequestDetailResponse{Detail: g.detail}), g.err
}

// goes asks where a trusted file's navigation leads.
func goes(t *testing.T, m *plugin.Manager, name, args string) (plugin.ActionResult, error) {
	t.Helper()
	a, err := m.ArtifactAction(name, args, "a file", false)
	if err != nil {
		return plugin.ActionResult{}, err
	}
	return a.Run(t.Context())
}

const onPR = `{"repo":"Owner/Repo","number":7`

// leads is one navigation, and where the window goes or the reason it goes nowhere.
func leads(t *testing.T, m *plugin.Manager, name, args string, to plugin.Handover, code pageapi.ErrorCode) {
	t.Helper()
	got, err := goes(t, m, name, args)
	if plugin.ReadErrorCode(err) != code && err != nil || (err == nil) != (code == "") {
		t.Errorf("%s %s: %v, want %q", name, args, err, code)
	}
	if err == nil && (got.Handover == nil || *got.Handover != to || got.Question != nil || got.Data != nil) {
		t.Errorf("%s %s leads to %+v, want %+v", name, args, got, to)
	}
}

func TestPullRequestAddresses(t *testing.T) {
	m := manager(t, deps())
	const address = "https://github.com/owner/repo/pull/7"
	leads(t, m, "pr.github.open", onPR+"}", plugin.Handover{OpenURL: address}, "")
	leads(t, m, "pr.link.copy", onPR+"}", plugin.Handover{Copy: address}, "")
	for _, name := range []string{"pr.github.open", "pr.link.copy", "pr.show"} {
		for _, args := range []string{onPR + `,"url":"https://example.org"}`, `{"repo":"owner/repo","number":0}`, `{"repo":"owner/repo"}`, `{"repo":"a/..","number":7}`} {
			leads(t, m, name, args, plugin.Handover{}, pageapi.Invalid)
		}
	}
	for _, path := range []string{"../x", "/x", "a//b", "."} {
		leads(t, m, "pr.diff.show", fmt.Sprintf(`%s,"path":%q}`, onPR, path), plugin.Handover{}, pageapi.Invalid)
	}
}

// The window opens one of the app's two searches, and renews no lease to know them.
func TestDashboardSearch(t *testing.T) {
	list := func(url string) *v1.ProjectPullRequests { return &v1.ProjectPullRequests{SearchUrl: url} }
	github := &linkGitHub{asked: map[string]bool{}, dashboard: &v1.GetDashboardResponse{ProjectOpen: list("https://github.com/search?q=open"), ProjectMerged: list("https://github.com/search?q=merged")}}
	d := deps()
	d.Gh = github
	m := manager(t, d)
	const op = "pr.search.open"
	for _, kind := range []string{"open", "merged"} {
		leads(t, m, op, fmt.Sprintf(`{"kind":%q}`, kind), plugin.Handover{OpenURL: "https://github.com/search?q=" + kind}, "")
	}
	for _, args := range []string{`{}`, `{"kind":"other"}`, `{"kind":"open","url":"https://github.com/"}`} {
		leads(t, m, op, args, plugin.Handover{}, pageapi.Invalid)
	}
	for _, github.dashboard = range []*v1.GetDashboardResponse{
		{}, {ProjectOpen: list("https://example.org/")}, {DashboardsDisabled: true, ProjectOpen: list("https://github.com/search?q=open")},
	} {
		leads(t, m, op, `{"kind":"open"}`, plugin.Handover{}, pageapi.Unavailable)
	}
	github.err = errors.New("offline")
	leads(t, m, op, `{"kind":"open"}`, plugin.Handover{}, pageapi.Failed)
	if len(github.asked) != 1 || !github.asked["dashboard projects=false"] {
		t.Errorf("asked %v", github.asked)
	}
}

func TestPullRequestLinks(t *testing.T) {
	const base = "https://github.com/owner/repo"
	sha := strings.Repeat("a", 40)
	body := "[Guide](https://docs.example.org/guide?a=b&c=d) [PR](/owner/repo/pull/3) " +
		"![Image](https://example.org/img) `https://example.org/code`\n\n" +
		"[Reference][1]\n\n[1]: https://example.org/ref"
	comments := func(list ...*v1.PullRequestComment) []*v1.PullRequestComment { return list }
	detail := &v1.PullRequestDetail{
		PullRequest:   &v1.PullRequest{RepoSlug: "Owner/Repo", Number: 7, HeadRef: "feature/one", HeadSha: sha},
		Body:          body,
		Commits:       []*v1.PullRequestCommit{{Sha: sha}},
		Checks:        []*v1.CheckRun{{Url: "https://ci.example.org/result"}, {Url: "https://аpple.example/in"}},
		Comments:      comments(&v1.PullRequestComment{Url: base + "/pull/7#r1", Body: "See https://example.org/bare."}),
		ReviewThreads: []*v1.PullRequestReviewThread{{Comments: comments(&v1.PullRequestComment{Body: "[Comment](https://example.org/thread)"})}},
	}
	github := &linkGitHub{asked: map[string]bool{}, detail: detail}
	d := deps()
	d.Gh = github
	m := manager(t, d)

	const branch, open = "pr.branch.copy", "pr.link.open"
	copyArgs := onPR + `,"headSha":"` + sha + `"}`
	leads(t, m, branch, copyArgs, plugin.Handover{Copy: "feature/one"}, "")
	leads(t, m, branch, onPR+`,"branch":"injected"}`, plugin.Handover{}, pageapi.Invalid)
	leads(t, m, branch, onPR+`,"headSha":"no"}`, plugin.Handover{}, pageapi.Invalid)
	leads(t, m, branch, strings.Replace(copyArgs, sha, strings.Repeat("c", 40), 1), plugin.Handover{}, pageapi.Changed)

	link := func(url string) string { return fmt.Sprintf(`%s,"url":%q}`, onPR, url) }
	for _, url := range []string{base + "/pull/3", "https://github.com/Owner/Repo/commit/" + sha, base + "/pull/7#r1"} {
		leads(t, m, open, link(url), plugin.Handover{OpenURL: url}, "")
	}
	// Off GitHub the user sees where it leads first, as it will be opened.
	for url, shown := range map[string]string{
		"https://docs.example.org/guide?a=b&c=d": "", "https://example.org/ref": "", "https://example.org/thread": "",
		"https://example.org/bare": "", "https://ci.example.org/result": "", "https://аpple.example/in": "https://xn--pple-43d.example/in",
	} {
		if shown == "" {
			shown = url
		}
		res, err := goes(t, m, open, link(url))
		if err != nil || res.Handover != nil || res.Question == nil {
			t.Errorf("%s: %+v %v", url, res, err)
			continue
		}
		host, _, _ := strings.Cut(strings.TrimPrefix(shown, "https://"), "/")
		if q := res.Question; q.Title != "Open "+host+" in your browser?" || q.Message != shown || q.Label != "Open link" || q.Tone != plugin.ToneNeutral || q.Caller != "a file" {
			t.Errorf("%s asks %+v", url, q)
		}
		if res, err := res.Question.Yes.Run(t.Context()); err != nil || res.Handover == nil || res.Handover.OpenURL != shown {
			t.Errorf("%s leads to %+v %v", url, res, err)
		}
	}
	for _, url := range []string{"https://example.org/img", "https://example.org/code", base + "/pull/7#r2", "https://example.org/ref?extra", "https://ci.example.org/"} {
		leads(t, m, open, link(url), plugin.Handover{}, pageapi.NotFound)
	}
	for _, url := range []string{"", "file:///secret", "javascript:run()", "https://a@b.com/x", `https://example.org\host`} {
		leads(t, m, open, link(url), plugin.Handover{}, pageapi.Invalid)
	}

	// Gone by the time the user agrees.
	res, err := goes(t, m, open, link("https://example.org/ref"))
	if err != nil || res.Question == nil {
		t.Fatal(res, err)
	}
	detail.Body = ""
	if _, err := res.Question.Yes.Run(t.Context()); plugin.ReadErrorCode(err) != pageapi.NotFound {
		t.Errorf("a link that has gone: %v", err)
	}
	github.err = errors.New("offline")
	leads(t, m, open, link("https://example.org/thread"), plugin.Handover{}, pageapi.Failed)
	github.err, detail.PullRequest.Number = nil, 8
	leads(t, m, open, link("https://example.org/thread"), plugin.Handover{}, pageapi.Unavailable)
	if len(github.asked) != 1 || !github.asked["owner/repo#7 refresh=false"] {
		t.Errorf("asked %v", github.asked)
	}
}

// Whatever is said to a thread, and which one, is between the user and the app.
func TestPullRequestToAThread(t *testing.T) {
	m := manager(t, deps())
	work := func(name, args string) plugin.ThreadWork {
		t.Helper()
		res, err := goes(t, m, name, args)
		if err != nil || res.Question == nil || res.Question.Thread == nil || res.Handover != nil {
			t.Fatalf("%s %s: %+v %v", name, args, res, err)
		}
		if done, err := res.Question.Yes.Run(t.Context()); err != nil || done.Data != nil || done.Question != nil || done.Handover != nil {
			t.Fatalf("%s %s then: %+v %v", name, args, done, err)
		}
		return *res.Question.Thread
	}
	for _, op := range []string{"link", "ask", "explain", "fix"} {
		if got := work("pr.thread."+op, onPR+"}"); got != (plugin.ThreadWork{Repo: "owner/repo", Number: 7, Operation: op}) {
			t.Errorf("%s: %+v", op, got)
		}
	}
	for _, kind := range []string{"checks", "review", "conversations", "conflicts", "behind", "review-request"} {
		if got := work("pr.thread.task", onPR+`,"kind":"`+kind+`"}`); got != (plugin.ThreadWork{Repo: "owner/repo", Number: 7, Operation: "task", Task: kind}) {
			t.Errorf("%s: %+v", kind, got)
		}
	}
	for _, field := range []string{"thread", "id", "question", "kind", "caller"} {
		leads(t, m, "pr.thread.ask", onPR+`,"`+field+`":"other"}`, plugin.Handover{}, pageapi.Invalid)
	}
	for _, args := range []string{"{}", onPR + "}", onPR + `,"kind":"send"}`, onPR + `,"kind":"checks","thread":"s-1"}`} {
		leads(t, m, "pr.thread.task", args, plugin.Handover{}, pageapi.Invalid)
	}
}
