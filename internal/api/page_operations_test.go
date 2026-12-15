package api

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
	"time"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1/codefoundryv1connect"
	"github.com/alexwaumann/code-foundry/internal/bus"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/db/dbtest"
	"github.com/alexwaumann/code-foundry/internal/pageop"
	"github.com/alexwaumann/code-foundry/internal/store/gh"
	"github.com/alexwaumann/code-foundry/internal/store/gh/ghtest"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/internal/store/plugin/plugintest"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// operationPages is the two kinds of page over the real plugin store and providers: the
// mounted page of a plugin, and an HTML file the user trusts.
type operationPages struct {
	t      *testing.T
	gh     *ghtest.Store
	pages  pageEnv
	client struct {
		plugin codefoundryv1connect.PluginServiceClient
		page   codefoundryv1connect.PageServiceClient
	}
	mounted *v1.CallFrontendRequest
	file    *v1.ArtifactResourceQuery
}

func newOperationPages(t *testing.T) *operationPages {
	t.Helper()
	events, root := bus.New(), t.TempDir()
	p := &operationPages{t: t, gh: ghtest.New(events), pages: newPageEnv(t)}
	dir := filepath.Join(root, "plugins", "demo", "ui")
	if err := os.MkdirAll(dir, 0o700); err != nil {
		t.Fatal(err)
	}
	for name, text := range map[string]string{
		"ui/index.html": "<p>demo</p>",
		"plugin.json":   `{"name":"demo","protocol":1,"version":"1.0.0","surfaces":[{"id":"main","title":"Demo","scope":"global","entry":"ui/index.html"}]}`,
	} {
		if err := os.WriteFile(filepath.Join(root, "plugins", "demo", name), []byte(text), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	m, err := plugin.New(plugin.Options{
		Dir: filepath.Join(root, "plugins"), DataDir: filepath.Join(root, "data"), LogDir: filepath.Join(root, "logs"),
		DB: dbtest.Open(t), Commands: command.NewRegistry(), Secrets: plugintest.NewSecrets(), Bus: events,
		Providers: pageop.Providers(pageop.Deps{Bus: events, Gh: NewGh(p.gh)}),
	})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = m.Close() })
	if err := m.Start(t.Context()); err != nil {
		t.Fatal(err)
	}
	if _, err := m.Enable(t.Context(), "demo", true); err != nil {
		t.Fatal(err)
	}
	mux := http.NewServeMux()
	for _, r := range []Route{NewPlugin(m).WithSurfaces(m).Route(), NewPage(p.pages.store, p.pages.root, nil).WithResources(m).Route()} {
		mux.Handle(r.Path, r.Handler)
	}
	srv := httptest.NewUnstartedServer(mux)
	srv.EnableHTTP2 = true
	srv.StartTLS()
	t.Cleanup(srv.Close)
	p.client.plugin = codefoundryv1connect.NewPluginServiceClient(srv.Client(), srv.URL)
	p.client.page = codefoundryv1connect.NewPageServiceClient(srv.Client(), srv.URL)

	key, views, err := m.WatchSurface(t.Context(), plugin.SurfaceRef{Plugin: "demo", Surface: "main"})
	if err != nil {
		t.Fatal(err)
	}
	for p.mounted == nil {
		select {
		case ev := <-views:
			if v := ev.View; v != nil && v.Frontend != nil {
				p.mounted = &v1.CallFrontendRequest{Instance: key, Version: v.Version, Binding: v.PreferencesID, Command: "pr.branch", ReadOnly: true}
			}
		case <-time.After(5 * time.Second):
			t.Fatal("the plugin's page did not open")
		}
	}
	doc := p.pages.artifact(t, "branch.html", "<!-- cf:artifact -->branch")
	p.file = &v1.ArtifactResourceQuery{Path: doc.Path, ArtifactId: doc.ArtifactID, DocumentId: doc.DocumentID, Resource: "pr.branch"}
	return p
}

// read is one read by each kind of page, plugin first.
func (p *operationPages) read(args string) (data [2]string, errs [2]error) {
	p.mounted.ArgsJson, p.file.ArgsJson = args, args
	if res, err := p.client.plugin.CallFrontend(p.t.Context(), connect.NewRequest(p.mounted)); err != nil {
		errs[0] = err
	} else {
		data[0] = res.Msg.DataJson
	}
	if res, err := p.client.page.ReadArtifactResource(p.t.Context(), connect.NewRequest(&v1.ReadArtifactResourceRequest{Query: p.file})); err != nil {
		errs[1] = err
	} else {
		data[1] = res.Msg.DataJson
	}
	return data, errs
}

// watch follows the operation as each kind of page. next returns what the next message of
// each has.
func (p *operationPages) watch(ctx context.Context, args string) (next func() [2]string) {
	p.t.Helper()
	p.file.ArgsJson = args
	mounted, err := p.client.plugin.WatchFrontendResource(ctx, connect.NewRequest(&v1.WatchFrontendResourceRequest{
		Instance: p.mounted.Instance, Version: p.mounted.Version, Binding: p.mounted.Binding, Resource: p.mounted.Command, ArgsJson: args}))
	if err != nil {
		p.t.Fatal(err)
	}
	file, err := p.client.page.WatchArtifactResource(ctx, connect.NewRequest(&v1.WatchArtifactResourceRequest{Query: p.file}))
	if err != nil {
		p.t.Fatal(err)
	}
	return func() (out [2]string) {
		p.t.Helper()
		for out[0] == "" {
			if !mounted.Receive() {
				p.t.Fatalf("plugin page: %v", mounted.Err())
			}
			out[0] = mounted.Msg().DataJson + mounted.Msg().Error
		}
		for out[1] == "" {
			if !file.Receive() {
				p.t.Fatalf("trusted file: %v", file.Err())
			}
			out[1] = file.Msg().DataJson + file.Msg().Error
		}
		return out
	}
}

const featureOne = `{"repo":"o/r","branch":"Feature/One"}`

// branchStates are what the GitHub store can hold for a branch. The JSON of each, in
// internal/pageop/testdata, was written by the daemon as it was before pr.branch had a
// provider.
func branchStates() map[string]*gh.BranchPullRequests {
	at := time.Date(2026, 12, 14, 9, 30, 15, 120_000_000, time.UTC)
	full := gh.PullRequest{
		ID: "PR_7", Number: 7, Title: "Fix \"quotes\" & <tags>   \t\\ \U0001F63A é", Author: "octocat",
		HeadRef: "Feature/One", HeadSHA: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", BaseRef: "main", BaseSHA: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
		Draft: true, ReviewDecision: "CHANGES_REQUESTED", Mergeable: "CONFLICTING", MergeStateStatus: "DIRTY",
		IsCrossRepository: true, HeadRepoSlug: "fork/repo", URL: "https://github.com/o/r/pull/7?a=1&b=2", UpdatedAt: at,
		Checks: gh.CheckRollup{State: gh.RollupFailure, Total: 9, Passed: 4, Failed: 3, Pending: 1, Skipped: 1},
		Repo:   "o/r", State: gh.PullRequestMerged, CreatedAt: at.Add(-time.Hour), MergedAt: at.Add(time.Minute),
		Additions: 120, Deletions: 30, ChangedFiles: 5, Comments: 2, Reviews: 3,
		LatestReviews:  []gh.Review{{Author: "kim", State: "APPROVED", SubmittedAt: at, CommitSHA: "cccccccccccccccccccccccccccccccccccccccc"}, {Author: "sam", State: "DISMISSED"}},
		ReviewRequests: []string{"ada", "acme/core"},
	}
	return map[string]*gh.BranchPullRequests{
		"unpolled": nil,
		"none":     {Slug: "o/r", HeadRef: "Feature/One", FetchedAt: at},
		"offline":  {Slug: "o/r", HeadRef: "Feature/One", FetchedAt: at, LastError: "cannot reach github: dial tcp: lookup api.github.com", PullRequests: []gh.PullRequest{{Number: 8, Repo: "o/r", State: gh.PullRequestOpen, Partial: true}}},
		"full":     {Slug: "o/r", HeadRef: "Feature/One", FetchedAt: at, PullRequests: []gh.PullRequest{full, {Number: 8, Title: "Plain", Repo: "o/r", State: gh.PullRequestOpen}}},
	}
}

func branchFixture(t *testing.T, name string) string {
	t.Helper()
	raw, err := os.ReadFile(filepath.Join("..", "pageop", "testdata", "pr.branch", name+".json"))
	if err != nil {
		t.Fatal(err)
	}
	return string(raw)
}

// pr.branch gives both kinds of page the bytes it gave them before it had a provider.
func TestBranchOperationPayloads(t *testing.T) {
	for name, state := range branchStates() {
		t.Run(name, func(t *testing.T) {
			p := newOperationPages(t)
			want := branchFixture(t, name)
			if state != nil {
				p.gh.SetBranchPullRequests(*state)
			}
			data, errs := p.read(featureOne)
			if data != [2]string{want, want} {
				t.Errorf("read %q %v, want %s", data, errs, want)
			}
			if got := p.watch(t.Context(), featureOne)(); got != [2]string{want, want} {
				t.Errorf("watch %q, want %s", got, want)
			}
			if err := plugintest.CheckResult(pageapi.PRBranch.Operation, []byte(want), false); err != nil {
				t.Error(err)
			}
		})
	}
}

// Both pages follow the branch, however they spell it, and only that branch.
func TestBranchOperationFollowsTheBranch(t *testing.T) {
	p := newOperationPages(t)
	states := branchStates()
	next := p.watch(t.Context(), `{"repo":"O/R","branch":" Feature/One "}`)
	if got, want := next(), branchFixture(t, "unpolled"); got != [2]string{want, want} {
		t.Fatalf("first %q", got)
	}
	p.gh.SetBranchPullRequests(gh.BranchPullRequests{Slug: "o/r", HeadRef: "feature/one", LastError: "another branch"})
	for _, name := range []string{"full", "offline", "none"} {
		p.gh.SetBranchPullRequests(*states[name])
		if got, want := next(), branchFixture(t, name); got != [2]string{want, want} {
			t.Fatalf("%s: %q", name, got)
		}
	}
}

// failureCode is the code in the detail of a refused or failed read.
func failureCode(t *testing.T, err error) string {
	t.Helper()
	var ce *connect.Error
	if !asConnect(err, &ce) {
		t.Fatalf("not a connect error: %v", err)
	}
	for _, d := range ce.Details() {
		if v, err := d.Value(); err == nil {
			if f, ok := v.(*v1.PageReadFailure); ok {
				return f.Code
			}
		}
	}
	return ""
}

func TestBranchOperationErrors(t *testing.T) {
	p := newOperationPages(t)
	for args, text := range map[string]string{
		`{"repo":"nowhere","branch":"b"}`:         "repo must be owner/name",
		`{"repo":"o/r","branch":" "}`:             "expected a branch name",
		`{"repo":"o/r","branch":"a\nb"}`:          "expected a branch name",
		`{"repo":"o/r"}`:                          `pr.branch needs "branch"`,
		`{"repo":"o/r","branch":"b","number":12}`: `pr.branch does not accept "number"`,
	} {
		_, errs := p.read(args)
		for _, err := range errs {
			if connect.CodeOf(err) != connect.CodeInvalidArgument || err.Error() != "invalid_argument: invalid argument: "+text || failureCode(t, err) != "invalid" {
				t.Errorf("%s: %v (%q)", args, err, failureCode(t, err))
			}
		}
	}
	for err, code := range map[error]string{
		gh.ErrNotFound: "not-found", gh.ErrPermissionDenied: "not-found", gh.ErrNetwork: "unavailable",
		gh.ErrNotAuthenticated: "unavailable", gh.ErrRateLimited: "unavailable", gh.ErrServerTimeout: "unavailable",
		gh.ErrFailedPrecondition: "failed",
	} {
		read := readFailing{NewGh(p.gh), err}
		provider := pageop.Providers(pageop.Deps{Bus: bus.New(), Gh: read})
		m, merr := plugin.New(plugin.Options{Dir: t.TempDir(), DataDir: t.TempDir(), LogDir: t.TempDir(), DB: dbtest.Open(t), Commands: command.NewRegistry(), Providers: provider})
		if merr != nil {
			t.Fatal(merr)
		}
		got := m.ReadArtifactResource(t.Context(), "pr.branch", featureOne)
		if string(plugin.ReadErrorCode(got.Err)) != code {
			t.Errorf("%v: code %q, want %s", got.Err, plugin.ReadErrorCode(got.Err), code)
		}
		_ = m.Close()
	}
}

// readFailing is the GitHub service when a read of a branch fails.
type readFailing struct {
	*Gh
	err error
}

func (r readFailing) GetBranchPullRequests(context.Context, *connect.Request[v1.GetBranchPullRequestsRequest]) (*connect.Response[v1.GetBranchPullRequestsResponse], error) {
	return nil, ghError(r.err)
}

// A file the user does not trust, or no longer, never sees the value a plugin's page has
// on its screen.
func TestBranchOperationNeedsTrust(t *testing.T) {
	p := newOperationPages(t)
	p.gh.SetBranchPullRequests(*branchStates()["full"])
	p.watch(t.Context(), featureOne)()
	refused := func(when string) {
		t.Helper()
		stream, err := p.client.page.WatchArtifactResource(t.Context(), connect.NewRequest(&v1.WatchArtifactResourceRequest{Query: p.file}))
		if err != nil {
			t.Fatal(err)
		}
		defer stream.Close()
		for stream.Receive() {
			if m := stream.Msg(); m.DataJson != "" || m.Error != "" {
				t.Errorf("%s: got %q %q", when, m.DataJson, m.Error)
			}
		}
		if connect.CodeOf(stream.Err()) != connect.CodePermissionDenied {
			t.Errorf("%s: %v", when, stream.Err())
		}
	}
	stale := p.file.DocumentId
	p.pages.trust(t, p.file.Path, false)
	refused("not trusted")
	doc := p.pages.trust(t, p.file.Path, true)
	if doc.DocumentID == stale {
		t.Fatal("trusted again as the same document")
	}
	refused("the document from before")
	p.file.DocumentId = doc.DocumentID
	if data, errs := p.read(featureOne); data[1] != branchFixture(t, "full") || !json.Valid([]byte(data[1])) {
		t.Errorf("trusted again: %q %v", data[1], errs[1])
	}
}
