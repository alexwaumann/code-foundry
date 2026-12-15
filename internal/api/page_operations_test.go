package api

import (
	"context"
	"encoding/json"
	"log/slog"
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
	"github.com/alexwaumann/code-foundry/internal/paths"
	"github.com/alexwaumann/code-foundry/internal/preview"
	"github.com/alexwaumann/code-foundry/internal/store/desktop/desktoptest"
	"github.com/alexwaumann/code-foundry/internal/store/gh"
	"github.com/alexwaumann/code-foundry/internal/store/gh/ghtest"
	"github.com/alexwaumann/code-foundry/internal/store/operation/operationtest"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/internal/store/plugin/plugintest"
	"github.com/alexwaumann/code-foundry/internal/store/project/projecttest"
	"github.com/alexwaumann/code-foundry/internal/store/thread/threadtest"
	"github.com/alexwaumann/code-foundry/internal/store/workspace/workspacetest"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// operationPages is the two kinds of page over the real plugin store and providers: the
// mounted page of a plugin, and an HTML file the user trusts.
type operationPages struct {
	t          *testing.T
	gh         *ghtest.Store
	threads    *threadtest.Fake
	projects   *projecttest.Fake
	workspaces *workspacetest.Fake
	pages      pageEnv
	manager    *plugin.Manager
	root       string // the home folder the file operations have
	links      *preview.PageLinks
	// closeTab ends the plugin's page that is mounted first.
	closeTab func()
	client   struct {
		plugin codefoundryv1connect.PluginServiceClient
		page   codefoundryv1connect.PageServiceClient
	}
	mounted *v1.CallFrontendRequest
	file    *v1.ArtifactResourceQuery
}

// tabThread is the thread of the demo plugin's thread tab, and o/r#7 its pull request.
const tabThread = "s-00000000a001"

// tabFacts knows tabThread and nothing else.
type tabFacts struct{}

func (tabFacts) Thread(id string) (plugin.ThreadFacts, bool) {
	return plugin.ThreadFacts{ID: id}, id == tabThread
}
func (tabFacts) Project(string) (plugin.ProjectFacts, bool) { return plugin.ProjectFacts{}, false }
func (tabFacts) Checkout(string) (string, string, string)   { return "", "", "" }
func (tabFacts) PullRequestChecks(context.Context, string, int) ([]plugin.CheckRun, error) {
	return nil, nil
}

func newOperationPages(t *testing.T) *operationPages {
	t.Helper()
	return operationPagesOf(t, func(h *Gh) codefoundryv1connect.GhServiceHandler { return h })
}

// operationPagesOf is newOperationPages with another GitHub service in front of the app's.
func operationPagesOf(t *testing.T, service func(*Gh) codefoundryv1connect.GhServiceHandler) *operationPages {
	t.Helper()
	events := bus.New()
	root, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	p := &operationPages{t: t, gh: ghtest.New(events), pages: newPageEnv(t), root: root,
		threads: threadtest.New(events), projects: projecttest.New(events), workspaces: workspacetest.New(events)}
	files := preview.PageFiles(root, paths.New(filepath.Join(root, ".code-foundry")), nil)
	p.links = preview.NewPageLinks(files, "", slog.Default())
	providers, err := pageop.Providers(pageop.Deps{
		Bus: events, Gh: service(NewGh(p.gh)), Git: projecttest.NewGitStatuses(events), Thread: NewThread(p.threads, events),
		Project: NewProject(p.projects, events), Workspace: NewWorkspace(p.workspaces), ThreadPullRequest: threadPullRequest,
		Files: files, Links: p.links,
		Checkout: tabFacts{}.Checkout, Desktop: desktoptest.New(operationtest.NewJournal(events)),
	})
	if err != nil {
		t.Fatal(err)
	}
	dir := filepath.Join(root, "plugins", "demo", "ui")
	if err := os.MkdirAll(dir, 0o700); err != nil {
		t.Fatal(err)
	}
	for name, text := range map[string]string{
		"ui/index.html": "<p>demo</p>",
		"plugin.json": `{"name":"demo","protocol":1,"version":"1.0.0","surfaces":[
			{"id":"main","title":"Demo","scope":"global","entry":"ui/index.html"},
			{"id":"thread","title":"Demo thread","scope":"thread","entry":"ui/index.html"}]}`,
	} {
		if err := os.WriteFile(filepath.Join(root, "plugins", "demo", name), []byte(text), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	m, err := plugin.New(plugin.Options{
		Dir: filepath.Join(root, "plugins"), DataDir: filepath.Join(root, "data"), LogDir: filepath.Join(root, "logs"),
		DB: dbtest.Open(t), Commands: command.NewRegistry(), Secrets: plugintest.NewSecrets(), Bus: events,
		Providers: providers, Facts: tabFacts{},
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

	p.manager = m
	tab, closeTab := context.WithCancel(t.Context())
	p.closeTab = closeTab
	p.mounted = p.mountSettled(tab)
	doc := p.pages.artifact(t, "branch.html", "<!-- cf:artifact -->branch")
	p.file = &v1.ArtifactResourceQuery{Path: doc.Path, ArtifactId: doc.ArtifactID, DocumentId: doc.DocumentID, Resource: "pr.branch"}
	return p
}

// mountSettled opens the demo plugin's main tab at the version it keeps. The plugin store
// follows the plugin's starts in a loop of its own, and Enable and mount do not wait for it:
// a loop that read "not running" just before the plugin ran closes the page mounted since,
// and then opens it again at the next version, which refuses every call to the first. A tab
// that is open across a start is opened by that loop, once it has seen the plugin run, so
// nothing it still has to do closes that page, or one mounted after it.
func (p *operationPages) mountSettled(ctx context.Context) *v1.CallFrontendRequest {
	p.t.Helper()
	key, views := p.watchTab(ctx, "main", command.Context{})
	before := p.shown(views, "")
	if _, err := p.manager.Restart(ctx, "demo"); err != nil {
		p.t.Fatal(err)
	}
	return mountedCall(key, p.shown(views, before.Frontend.PackageSession))
}

// mount opens a tab of the demo plugin until ctx ends.
func (p *operationPages) mount(ctx context.Context, surface string, in command.Context) *v1.CallFrontendRequest {
	p.t.Helper()
	key, views := p.watchTab(ctx, surface, in)
	return mountedCall(key, p.shown(views, ""))
}

func (p *operationPages) watchTab(ctx context.Context, surface string, in command.Context) (string, <-chan plugin.SurfaceUpdate) {
	p.t.Helper()
	key, views, err := p.manager.WatchSurface(ctx, plugin.SurfaceRef{Plugin: "demo", Surface: surface, Context: in})
	if err != nil {
		p.t.Fatal(err)
	}
	return key, views
}

// shown is the next page a tab shows that is not of the plugin's run before.
func (p *operationPages) shown(views <-chan plugin.SurfaceUpdate, before string) *plugin.SurfaceView {
	p.t.Helper()
	for {
		select {
		case ev := <-views:
			if v := ev.View; v != nil && v.Frontend != nil && v.Frontend.PackageSession != before {
				return v
			}
		case <-time.After(5 * time.Second):
			p.t.Fatal("the plugin's page did not open")
		}
	}
}

func mountedCall(key string, v *plugin.SurfaceView) *v1.CallFrontendRequest {
	return &v1.CallFrontendRequest{Instance: key, Version: v.Version, Binding: v.PreferencesID, Command: "pr.branch", ReadOnly: true}
}

func threadPullRequest(_ context.Context, id string) (string, int, bool) {
	return "o/r", 7, id == tabThread
}

// read is one read by each kind of page, plugin first.
func (p *operationPages) read(args string) (data [2]string, errs [2]error) {
	return p.readEach([2]string{args, args})
}

func (p *operationPages) readEach(args [2]string) (data [2]string, errs [2]error) {
	p.mounted.ArgsJson, p.file.ArgsJson = args[0], args[1]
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

// told is what a watch's message tells the page: the value, or a failure as code: text.
// A heartbeat tells it nothing.
func told(m interface {
	GetDataJson() string
	GetError() string
	GetCode() string
}) string {
	if m.GetError() != "" || m.GetCode() != "" {
		return m.GetCode() + ": " + m.GetError()
	}
	return m.GetDataJson()
}

// watch follows the operation as each kind of page. next returns the next update of each.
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
			out[0] = told(mounted.Msg())
		}
		for out[1] == "" {
			if !file.Receive() {
				p.t.Fatalf("trusted file: %v", file.Err())
			}
			out[1] = told(file.Msg())
		}
		return out
	}
}

// refusedWatch is how the watch of each kind of page ends when it does not start.
func (p *operationPages) refusedWatch(args string) (errs [2]error) {
	p.t.Helper()
	p.file.ArgsJson = args
	mounted, err := p.client.plugin.WatchFrontendResource(p.t.Context(), connect.NewRequest(&v1.WatchFrontendResourceRequest{
		Instance: p.mounted.Instance, Version: p.mounted.Version, Binding: p.mounted.Binding, Resource: p.mounted.Command, ArgsJson: args}))
	if err != nil {
		p.t.Fatal(err)
	}
	file, err := p.client.page.WatchArtifactResource(p.t.Context(), connect.NewRequest(&v1.WatchArtifactResourceRequest{Query: p.file}))
	if err != nil {
		p.t.Fatal(err)
	}
	for mounted.Receive() {
		if got := told(mounted.Msg()); got != "" {
			p.t.Errorf("a refused plugin page got %q", got)
		}
	}
	for file.Receive() {
		if got := told(file.Msg()); got != "" {
			p.t.Errorf("a refused file got %q", got)
		}
	}
	return [2]error{mounted.Err(), file.Err()}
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
			if connect.CodeOf(err) != connect.CodeInvalidArgument || err.Error() != "invalid_argument: "+text || failureCode(t, err) != "invalid" {
				t.Errorf("%s: %v (%q)", args, err, failureCode(t, err))
			}
		}
		// A watch that is refused says as much as a read.
		for i, err := range p.refusedWatch(args) {
			if err == nil || err.Error() != errs[i].Error() || failureCode(t, err) != "invalid" {
				t.Errorf("watch %s: %v (%q), want %v", args, err, failureCode(t, err), errs[i])
			}
		}
	}
	for err, code := range map[error]string{
		gh.ErrNotFound: "not-found", gh.ErrPermissionDenied: "not-found", gh.ErrNetwork: "unavailable",
		gh.ErrNotAuthenticated: "unavailable", gh.ErrRateLimited: "unavailable", gh.ErrServerTimeout: "unavailable",
		gh.ErrFailedPrecondition: "failed",
	} {
		p := operationPagesOf(t, func(h *Gh) codefoundryv1connect.GhServiceHandler { return readFailing{h, err} })
		_, errs := p.read(featureOne)
		want := err.Error() // without the kinds of error that wrap it
		for _, got := range errs {
			if got == nil || connect.CodeOf(got) != connect.CodeFailedPrecondition || got.Error() != "failed_precondition: "+want || failureCode(t, got) != code {
				t.Errorf("read: %v (%q), want %s (%s)", got, failureCode(t, got), want, code)
			}
		}
		// A watch goes on, and each message about a failure has both.
		if got := p.watch(t.Context(), featureOne)(); got != [2]string{code + ": " + want, code + ": " + want} {
			t.Errorf("watch: %q, want %s (%s)", got, want, code)
		}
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
