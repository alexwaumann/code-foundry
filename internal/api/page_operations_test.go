package api

import (
	"context"
	"encoding/json"
	"fmt"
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
	"github.com/alexwaumann/code-foundry/internal/capability"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/db/dbtest"
	"github.com/alexwaumann/code-foundry/internal/pageop"
	"github.com/alexwaumann/code-foundry/internal/pageop/pageoptest"
	"github.com/alexwaumann/code-foundry/internal/paths"
	"github.com/alexwaumann/code-foundry/internal/preview"
	"github.com/alexwaumann/code-foundry/internal/store/action/actiontest"
	"github.com/alexwaumann/code-foundry/internal/store/clone/clonetest"
	"github.com/alexwaumann/code-foundry/internal/store/desktop/desktoptest"
	"github.com/alexwaumann/code-foundry/internal/store/gh"
	"github.com/alexwaumann/code-foundry/internal/store/gh/ghtest"
	"github.com/alexwaumann/code-foundry/internal/store/operation/operationtest"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/internal/store/plugin/plugintest"
	"github.com/alexwaumann/code-foundry/internal/store/project/projecttest"
	"github.com/alexwaumann/code-foundry/internal/store/terminal/terminaltest"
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
	git        *projecttest.GitStatuses
	workspaces *workspacetest.Fake
	requests   userRequests
	pages      pageEnv
	manager    *plugin.Manager
	root       string // the home folder the file operations have
	links      *preview.PageLinks
	// closeTab ends the plugin's page that is mounted first.
	closeTab func()
	client   struct {
		plugin codefoundryv1connect.PluginServiceClient
		page   codefoundryv1connect.PageServiceClient
		// data and command are the window's: a page's reads and watches are heard from it alone.
		data    codefoundryv1connect.DataServiceClient
		command codefoundryv1connect.CommandServiceClient
	}
	mounted *mountedRead
	file    *fileRead
	// session counts the pages that follow something.
	session int
}

// mountedRead is a read of the plugin's page that is mounted first, as the window sends it.
type mountedRead struct {
	Instance, Binding, Command, ArgsJson string
	Version                              uint64
	Select                               []string
}

// fileRead is a read of a trusted HTML file, as the window sends it.
type fileRead struct {
	Path, ArtifactId, DocumentId, Resource, ArgsJson, ViewId string
	Select                                                   []string
}

// tabThread is the thread of the demo plugin's thread tab, and o/r#7 its pull request.
const tabThread = "s-00000000a001"

// tabFacts knows tabThread and nothing else.
type tabFacts struct{}

func (tabFacts) Thread(id string) (plugin.ThreadFacts, bool) {
	return plugin.ThreadFacts{ID: id}, id == tabThread
}
func (tabFacts) Project(string) (plugin.ProjectFacts, bool) { return plugin.ProjectFacts{}, false }
func (tabFacts) Workspace(string) (plugin.WorkspaceFacts, bool) {
	return plugin.WorkspaceFacts{}, false
}
func (tabFacts) Checkout(string) (string, string, string) { return "", "", "" }
func (tabFacts) PullRequestChecks(context.Context, string, int) (plugin.CheckList, error) {
	return plugin.CheckList{}, nil
}

func newOperationPages(t *testing.T) *operationPages {
	t.Helper()
	return operationPagesOf(t, func(h *Gh) pageop.GitHub { return h })
}

// operationPagesOf is newOperationPages with another GitHub service in front of the app's.
func operationPagesOf(t *testing.T, service func(*Gh) pageop.GitHub) *operationPages {
	t.Helper()
	events := bus.New()
	root, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	journal := operationtest.NewJournal(events)
	p := &operationPages{t: t, gh: ghtest.New(events), pages: newPageEnv(t), root: root,
		threads: threadtest.New(events), projects: projecttest.New(events), git: projecttest.NewGitStatuses(events), workspaces: workspacetest.New(events)}
	files := preview.PageFiles(root, paths.New(filepath.Join(root, ".code-foundry")), nil)
	p.links = preview.NewPageLinks(files, "", slog.Default())
	app := NewFilesystem(root, p.projects, testGrants(root))
	d := pageoptest.Deps()
	github := NewGh(p.gh)
	d.Bus, d.Gh, d.PullRequests, d.Git, d.Thread = events, service(github), github, p.git, NewThread(p.threads, events)
	d.Threads = pageop.NewThreads(p.threads, ThreadMessages())
	d.Project, d.Workspace, d.ThreadPullRequest = NewProject(p.projects, events).WithGitHub(p.gh, clonetest.New("/projects")), NewWorkspace(p.workspaces), threadPullRequest
	d.Files, d.Links, d.CheckEdit = files, p.links, app.CheckEdit
	d.Checkout, d.Desktop = tabFacts{}.Checkout, desktoptest.New(journal)
	d.Finder, d.ReadWorkspaceFolders = app, p.workspaces.EnsureDirs
	d.Actions, d.Terminals, d.Operations, d.Requests = actiontest.New(events), terminaltest.New(events), journal, &p.requests
	providers, err := pageop.Providers(d)
	if err != nil {
		t.Fatal(err)
	}
	dir := filepath.Join(root, "plugins", "demo", "ui")
	if err := os.MkdirAll(dir, 0o700); err != nil {
		t.Fatal(err)
	}
	for name, text := range map[string]string{
		"ui/index.html": "<p>demo</p>",
		"plugin.json": `{"name":"demo","protocol":2,"version":"1.0.0","surfaces":[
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
	plugins := NewPlugin(m).WithSurfaces(m)
	pages := NewPage(p.pages.store, p.pages.root, nil).WithResources(m).WithPlugins(plugins)
	r := plugins.Route()
	mux.Handle(r.Path, r.Handler)
	for _, r := range []Route{pages.Route(), NewPageData(pages, plugins).Route(), NewCommand(command.NewRegistry()).WithPageReads(pages).Route()} {
		mux.Handle(r.Path, asWindow(r.Handler))
	}
	srv := httptest.NewUnstartedServer(mux)
	srv.EnableHTTP2 = true
	srv.StartTLS()
	t.Cleanup(srv.Close)
	p.client.plugin = codefoundryv1connect.NewPluginServiceClient(srv.Client(), srv.URL)
	p.client.page = codefoundryv1connect.NewPageServiceClient(srv.Client(), srv.URL)
	p.client.data = codefoundryv1connect.NewDataServiceClient(srv.Client(), srv.URL)
	p.client.command = codefoundryv1connect.NewCommandServiceClient(srv.Client(), srv.URL)

	p.manager = m
	tab, closeTab := context.WithCancel(t.Context())
	p.closeTab = closeTab
	p.mounted = p.mount(tab, "main", command.Context{})
	doc := p.pages.artifact(t, "branch.html", "<!-- cf:artifact v1 -->branch")
	p.file = &fileRead{Path: doc.Path, ArtifactId: doc.ArtifactID, DocumentId: doc.DocumentID, Resource: "pr.list"}
	return p
}

// mount opens a tab of the demo plugin until ctx ends.
func (p *operationPages) mount(ctx context.Context, surface string, in command.Context) *mountedRead {
	p.t.Helper()
	key, views, err := p.manager.WatchSurface(ctx, plugin.SurfaceRef{Plugin: "demo", Surface: surface, Context: in})
	if err != nil {
		p.t.Fatal(err)
	}
	for {
		select {
		case ev := <-views:
			if v := ev.View; v != nil && v.Frontend != nil {
				return &mountedRead{Instance: key, Version: v.Version, Binding: v.PreferencesID, Command: "pr.list"}
			}
		case <-time.After(5 * time.Second):
			p.t.Fatal("the plugin's page did not open")
		}
	}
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
	for i, q := range []*v1.InvokeCommandRequest{
		{Name: p.mounted.Command, Page: p.mountedRef(), ArgsJson: p.mounted.ArgsJson, Select: p.mounted.Select},
		{Name: p.file.Resource, Page: p.fileRef(), ArgsJson: p.file.ArgsJson, Select: p.file.Select},
	} {
		if res, err := p.client.command.Invoke(p.t.Context(), connect.NewRequest(q)); err != nil {
			errs[i] = err
		} else {
			data[i] = res.Msg.ResultJson
		}
	}
	return data, errs
}

// told is what a watch's message tells the page: the value, or a failure as code: text.
// A heartbeat tells it nothing.
func told(m interface {
	GetDataJson() string
	GetError() string
	GetCode() string
	GetCleared() bool
}) string {
	if m.GetError() != "" || m.GetCode() != "" {
		out := m.GetCode() + ": " + m.GetError()
		if m.GetDataJson() != "" {
			out += " " + m.GetDataJson()
		}
		if m.GetCleared() {
			out += " cleared"
		}
		return out
	}
	return m.GetDataJson()
}

// watch follows the operation as each kind of page. next returns the next update of each.
func (p *operationPages) watch(ctx context.Context, args string) (next func() [2]string) {
	p.t.Helper()
	return p.watchSelecting(ctx, args)
}

// watchSelecting is watch of the fields.
func (p *operationPages) watchSelecting(ctx context.Context, args string, fields ...string) (next func() [2]string) {
	p.t.Helper()
	mounted, file := p.followMounted(ctx, p.mounted.Command, args, fields...), p.followFile(ctx, p.file.Resource, args, fields...)
	return func() [2]string { p.t.Helper(); return [2]string{mounted(), file()} }
}

// followMounted is the updates of a watch of the plugin's page, each as told says it, and with
// "refused " before the reason why one did not start.
func (p *operationPages) followMounted(ctx context.Context, op, args string, fields ...string) (next func() string) {
	p.t.Helper()
	p.session++
	session := fmt.Sprint("mounted ", p.session)
	stream, err := p.client.data.Watch(ctx, connect.NewRequest(&v1.WatchDataRequest{Session: session, Page: p.mountedRef()}))
	if err != nil {
		p.t.Fatal(err)
	}
	return p.follow(ctx, session, &v1.PageWatch{Id: 1, Resource: op, ArgsJson: args, Select: fields}, func() ([]*v1.PageWatchValue, error) {
		if !stream.Receive() {
			return nil, fmt.Errorf("the plugin page's stream ended: %w", stream.Err())
		}
		return stream.Msg().Values, nil
	})
}

// followFile is followMounted for the trusted file.
func (p *operationPages) followFile(ctx context.Context, op, args string, fields ...string) (next func() string) {
	p.t.Helper()
	p.session++
	session := fmt.Sprint("file ", p.session)
	stream, err := p.client.data.Watch(ctx, connect.NewRequest(&v1.WatchDataRequest{Session: session, Page: p.fileRef()}))
	if err != nil {
		p.t.Fatal(err)
	}
	return p.follow(ctx, session, &v1.PageWatch{Id: 1, Resource: op, ArgsJson: args, Select: fields}, func() ([]*v1.PageWatchValue, error) {
		if !stream.Receive() {
			return nil, fmt.Errorf("the file's stream ended: %w", stream.Err())
		}
		return stream.Msg().Values, nil
	})
}

func (p *operationPages) follow(ctx context.Context, session string, w *v1.PageWatch, receive func() ([]*v1.PageWatchValue, error)) (next func() string) {
	p.t.Helper()
	// The first message says that the session is there.
	if _, err := receive(); err != nil {
		p.t.Fatal(err)
	}
	if _, err := p.client.data.Change(ctx, connect.NewRequest(&v1.ChangeDataRequest{Session: session, Start: []*v1.PageWatch{w}})); err != nil {
		p.t.Fatal(err)
	}
	return func() string {
		p.t.Helper()
		for {
			values, err := receive()
			if err != nil {
				p.t.Fatal(err)
			}
			for _, v := range values {
				if v.Refused {
					return "refused " + told(v)
				}
				return told(v)
			}
		}
	}
}

const featureOne = `{"repo":"o/r","branch":"Feature/One"}`

// branchStates are what the GitHub store can hold for a branch. What pr.list gives of each is
// in internal/pageop/testdata/pr.list, as branch-<state>.json (TestPageReads).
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
		ReviewRequests: []string{"ada", "acme/core"}, LatestReviewsTotal: new(2), ReviewRequestsTotal: new(12),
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
	raw, err := os.ReadFile(filepath.Join("..", "pageop", "testdata", "pr.list", "branch-"+name+".json"))
	if err != nil {
		t.Fatal(err)
	}
	return string(raw)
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
			if f, ok := v.(*v1.PageCallFailure); ok {
				return f.Code
			}
		}
	}
	return ""
}

func TestBranchOperationErrors(t *testing.T) {
	p := newOperationPages(t)
	for args, text := range map[string]string{
		`{"repo":"nowhere","branch":"b"}`:                   "repo must be owner/name",
		`{"repo":"o/r","branch":"a\nb"}`:                    "expected a branch name",
		`{"branch":"b"}`:                                    "a branch is one of a repo: give repo too",
		`{"repo":"o/r","branch":"b","relation":"authored"}`: "a branch's pull requests are of any relation: give no relation with branch",
		`{"repo":"o/r","branch":"b","number":12}`:           `pr.list does not accept "number"`,
	} {
		_, errs := p.read(args)
		for _, err := range errs {
			if connect.CodeOf(err) != connect.CodeInvalidArgument || err.Error() != "invalid_argument: "+text || failureCode(t, err) != "invalid" {
				t.Errorf("%s: %v (%q)", args, err, failureCode(t, err))
			}
		}
		// A watch that is refused says as much as a read.
		if got, want := p.watch(t.Context(), args)(), "refused invalid: "+text; got != [2]string{want, want} {
			t.Errorf("watch %s: %q, want %s", args, got, want)
		}
	}
	for err, code := range map[error]string{
		gh.ErrNotFound: "not-found", gh.ErrPermissionDenied: "not-found", gh.ErrNetwork: "unavailable",
		gh.ErrNotAuthenticated: "unavailable", gh.ErrRateLimited: "unavailable", gh.ErrServerTimeout: "unavailable",
		gh.ErrFailedPrecondition: "not-applicable",
	} {
		p := operationPagesOf(t, func(h *Gh) pageop.GitHub { return readFailing{h, err} })
		_, errs := p.read(featureOne)
		want := err.Error() // without the kinds of error that wrap it
		for _, got := range errs {
			if got == nil || connect.CodeOf(got) != connect.CodeFailedPrecondition || got.Error() != "failed_precondition: "+want || failureCode(t, got) != code {
				t.Errorf("read: %v (%q), want %s (%s)", got, failureCode(t, got), want, code)
			}
		}
		// A watch goes on, and each message about a failure has both. Only the ones that there is
		// nothing there, or nothing for this call, clear what a page still has.
		told := code + ": " + want
		if code == "not-found" || code == "not-applicable" {
			told += " cleared"
		}
		if got := p.watch(t.Context(), featureOne)(); got != [2]string{told, told} {
			t.Errorf("watch: %q, want %s", got, told)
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
		stream, err := p.client.data.Watch(t.Context(), connect.NewRequest(&v1.WatchDataRequest{Session: when, Page: p.fileRef()}))
		if err != nil {
			t.Fatal(err)
		}
		defer stream.Close()
		if stream.Receive() {
			t.Errorf("%s: opened", when)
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

// A poll that finds nothing new still moves the list's fetchedAt. A page that follows
// all of it hears that, as it always did, and one that selected only its rows' fields does
// not: the next it hears of is a row that changed.
func TestListSelection(t *testing.T) {
	p := newOperationPages(t)
	at := time.Date(2026, 12, 14, 9, 30, 0, 0, time.UTC)
	poll := func(minute int, title string) {
		p.gh.SetDashboard(gh.Dashboard{
			FetchedAt: at.Add(time.Duration(minute) * time.Minute),
			Authored:  []gh.PullRequest{{Repo: "o/r", Number: 7, Title: title, State: gh.PullRequestOpen, Checks: gh.CheckRollup{State: gh.RollupSuccess, Total: 2, Passed: 2}}},
		})
	}
	rows := func(title string) string {
		return `{"items":[{"number":7,"title":"` + title + `","checks":{"state":"success"}}]}`
	}
	fields := []string{"items.title", "items.number", "items.checks.state"}
	const authored = `{"relation":"authored"}`
	poll(0, "First")
	ctx := t.Context()
	all := []func() string{p.followMounted(ctx, "pr.list", authored), p.followFile(ctx, "pr.list", authored)}
	some := []func() string{p.followMounted(ctx, "pr.list", authored, fields...), p.followFile(ctx, "pr.list", authored, fields...)}
	// Without a selection each poll is heard, its fetchedAt with it.
	wantAll := func(minute int) {
		t.Helper()
		for _, next := range all {
			var got pageapi.PullRequestList
			if err := json.Unmarshal([]byte(next()), &got); err != nil {
				t.Fatal(err)
			}
			if want := at.Add(time.Duration(minute) * time.Minute); !got.FetchedAt.Equal(want) || len(got.Items) != 1 {
				t.Fatalf("without a selection: %+v, want the poll of %v", got, want)
			}
		}
	}
	wantSome := func(title string) {
		t.Helper()
		for _, next := range some {
			if got := next(); got != rows(title) {
				t.Fatalf("with one: %s\nwant %s", got, rows(title))
			}
		}
	}
	wantAll(0)
	wantSome("First")
	for minute := range 3 {
		poll(minute+1, "First")
		wantAll(minute + 1)
	}
	poll(4, "Second")
	wantAll(4)
	wantSome("Second")

	p.mounted.Command, p.mounted.Select = "pr.list", fields
	p.file.Resource, p.file.Select = "pr.list", fields
	if data, errs := p.read(authored); data != [2]string{rows("Second"), rows("Second")} {
		t.Errorf("read %q %v", data, errs)
	}
	p.mounted.Select, p.file.Select = []string{"items.nmber"}, []string{"items.nmber"}
	_, errs := p.read(authored)
	for _, err := range errs {
		if err == nil || err.Error() != `invalid_argument: pr.list has no field "items.nmber" to select` || failureCode(t, err) != "invalid" {
			t.Errorf("a path that is not declared: %v", err)
		}
	}
}

// asWindow serves next as the app's window does with its token.
func asWindow(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		next.ServeHTTP(w, r.WithContext(capability.WithCaller(r.Context(), capability.Caller{Window: true})))
	})
}

// htmlRef names an HTML page as the window does.
func htmlRef(path, artifact, document string) *v1.PageRef {
	return &v1.PageRef{Page: &v1.PageRef_Html{Html: &v1.HtmlPageRef{Path: path, ArtifactId: artifact, DocumentId: document}}}
}

// fileRef is the trusted file's page, in the view that reads.
func (p *operationPages) fileRef() *v1.PageRef {
	ref := htmlRef(p.file.Path, p.file.ArtifactId, p.file.DocumentId)
	ref.GetHtml().ViewId = p.file.ViewId
	return ref
}

// mountedRef is the plugin's page that is mounted first.
func (p *operationPages) mountedRef() *v1.PageRef {
	return &v1.PageRef{Page: &v1.PageRef_Plugin{Plugin: &v1.PluginPageRef{Instance: p.mounted.Instance, Binding: p.mounted.Binding, Version: p.mounted.Version}}}
}
