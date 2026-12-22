package api

import (
	"context"
	"errors"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1/codefoundryv1connect"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/db/dbtest"
	"github.com/alexwaumann/code-foundry/internal/layout"
	"github.com/alexwaumann/code-foundry/internal/pageop"
	"github.com/alexwaumann/code-foundry/internal/pageop/pageoptest"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/internal/store/plugin/plugintest"
)

// linkGitHub has a pull request with one check, until gone.
type linkGitHub struct {
	codefoundryv1connect.UnimplementedGhServiceHandler
	gone atomic.Bool
}

const checkLink = "https://example.org/check"

func (g *linkGitHub) GetPullRequestDetail(_ context.Context, q *connect.Request[v1.GetPullRequestDetailRequest]) (*connect.Response[v1.GetPullRequestDetailResponse], error) {
	d := &v1.PullRequestDetail{PullRequest: &v1.PullRequest{RepoSlug: "org/repo", Number: q.Msg.Number}}
	if !g.gone.Load() {
		d.Checks = []*v1.CheckRun{{Url: checkLink}}
	}
	return connect.NewResponse(&v1.GetPullRequestDetailResponse{Detail: d}), nil
}

// openTabs has every tab open already, in the thread private.
type openTabs struct{}

func (openTabs) OpenTab(_ context.Context, tb *layout.Tab, at plugin.Placement) (layout.Result, error) {
	if tb.Thread != "" || tb.Params["slug"] != "org/repo" || !at.Focus {
		return layout.Result{}, errors.New("wrong tab")
	}
	return layout.Result{Tab: "private", Existing: true}, nil
}

// actionsOver is the plugin store with the app's actions and navigations, over reg and github.
func actionsOver(t *testing.T, reg *command.Registry, github codefoundryv1connect.GhServiceHandler) *plugin.Manager {
	t.Helper()
	root, deps := t.TempDir(), pageoptest.Deps()
	deps.Gh = github
	providers, err := pageop.Providers(deps)
	if err != nil {
		t.Fatal(err)
	}
	m, err := plugin.New(plugin.Options{
		Dir: filepath.Join(root, "plugins"), DataDir: filepath.Join(root, "data"), LogDir: filepath.Join(root, "logs"),
		DB: dbtest.Open(t), Commands: reg, Secrets: plugintest.NewSecrets(), Bus: deps.Bus, Providers: providers, Tabs: openTabs{},
	})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = m.Close() })
	return m
}

func TestArtifactActions(t *testing.T) {
	e := newPageEnv(t)
	// No limit of its own: how long some forty calls take says how busy the machine is.
	ctx := t.Context()
	const html = "<!-- cf:artifact v1 -->activity"
	p := e.artifact(t, "activity.html", html)
	path := p.Path
	retrust := func() {
		t.Helper()
		e.trust(t, path, false)
		p = e.trust(t, path, true)
	}
	reg := command.NewRegistry()
	var runs atomic.Int32
	running := make(chan struct{}, 1)
	if err := reg.RegisterAll(command.Command{
		Name: "thread.rename", Title: "Rename", Category: "Test",
		Args: []command.ArgSpec{{Name: "id", Type: command.String, Context: command.ContextThread}, {Name: "name", Type: command.String, Required: true}},
		Run: func(_ context.Context, c command.Context, a command.Args) (command.Result, error) {
			runs.Add(1)
			if c.Origin != command.OriginPage || c.CallerThreadID != "" || c.ActiveThreadID != "s-1" || a.String("name") != "Example" {
				t.Errorf("wrong target %+v", c)
			}
			return command.Result{Message: "private", JSON: &v1.Thread{Id: "s-1", Name: "private"}}, nil
		},
	}, command.Command{
		Name: "pr.revert", Title: "Revert", Category: "Test", Confirm: "Revert #{number}?", BindConfirm: "digest",
		Args: []command.ArgSpec{{Name: "repo", Type: command.String}, {Name: "number", Type: command.Int}, {Name: "digest", Type: command.String, Internal: command.ForQuestion}},
		Run: func(_ context.Context, c command.Context, a command.Args) (command.Result, error) {
			runs.Add(1)
			if c.Origin != command.OriginPage || a.String("repo") != "org/repo" || a.Int("number") != 7 || a.String("digest") != command.ConfirmDigest("Revert #7?") {
				t.Errorf("wrong confirmed call %+v %+v", c, a)
			}
			return command.Result{Message: "private", JSON: map[string]any{"number": 8, "private": "private"}}, nil
		},
	}, command.Command{
		Name: "pr.comment", Title: "Comment", Category: "Test",
		Args: []command.ArgSpec{{Name: "repo", Type: command.String}, {Name: "number", Type: command.Int}, {Name: "body", Type: command.String}},
		Run: func(ctx context.Context, _ command.Context, a command.Args) (command.Result, error) {
			runs.Add(1)
			if a.String("body") == "wait" {
				running <- struct{}{}
				<-ctx.Done()
				return command.Result{}, ctx.Err()
			}
			return command.Result{}, errors.New("the comment is locked")
		},
	}); err != nil {
		t.Fatal(err)
	}
	github := &linkGitHub{}
	h := NewPage(e.store, e.root, nil).WithArtifactActions(actionsOver(t, reg, github))
	srv := httptest.NewServer(h.Route().Handler)
	t.Cleanup(srv.Close)
	client := codefoundryv1connect.NewPageServiceClient(srv.Client(), srv.URL)
	type stream = connect.ServerStreamForClient[v1.ArtifactActionResponse]
	invoke := func(ctx context.Context, name, raw string) *stream {
		t.Helper()
		req := &v1.InvokeArtifactActionRequest{Path: p.Path, ArtifactId: p.ArtifactID, DocumentId: p.DocumentID, Command: name, ArgsJson: raw}
		s, err := client.InvokeArtifactAction(ctx, connect.NewRequest(req))
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { _ = s.Close() })
		return s
	}
	approve := func(doc, id string, want connect.Code) {
		t.Helper()
		_, err := client.ApproveArtifactAction(ctx, connect.NewRequest(&v1.ApproveArtifactActionRequest{DocumentId: doc, ConfirmationId: id}))
		if (want == 0 && err != nil) || (want != 0 && connect.CodeOf(err) != want) {
			t.Fatalf("approval %v want %v", err, want)
		}
	}
	fail := func(s *stream, want connect.Code) {
		t.Helper()
		if s.Receive() || connect.CodeOf(s.Err()) != want || strings.Contains(s.Err().Error(), "private") {
			t.Fatalf("got %v %v want %v", s.Msg(), s.Err(), want)
		}
	}
	result := func(s *stream, want string) {
		t.Helper()
		if !s.Receive() || s.Msg().GetResult().GetDataJson() != want || s.Receive() || s.Err() != nil {
			t.Fatalf("wanted %q got %v %v", want, s.Msg(), s.Err())
		}
	}
	asks := func(s *stream, message string) *v1.FrontendConfirmation {
		t.Helper()
		if !s.Receive() {
			t.Fatalf("missing confirmation: %v", s.Err())
		}
		r := s.Msg().GetResult()
		q := r.GetConfirmation()
		if !r.GetAsked() || q.GetId() == "" || q.Caller != `Page "activity.html"` || q.Message != message {
			t.Fatalf("wrong question %v", r)
		}
		return q
	}
	question := func(s *stream) string { t.Helper(); return asks(s, "Revert #7?").Id }
	const rename = `{"id":"s-1","name":"Example"}`
	const target = `{"repo":"Org/Repo","number":7}`
	fail(invoke(ctx, "plugin.enable", "{}"), connect.CodeInvalidArgument)
	fail(invoke(ctx, "surface.open", `{"surface":"main"}`), connect.CodeInvalidArgument)
	e.trust(t, path, false)
	fail(invoke(ctx, "thread.rename", rename), connect.CodePermissionDenied)
	p = e.trust(t, path, true)
	fail(invoke(ctx, "thread.rename", `{"name":"Example"}`), connect.CodeInvalidArgument)
	result(invoke(ctx, "thread.rename", rename), "")
	fail(invoke(ctx, "pr.revert", `{"repo":"org/repo","number":7,"digest":"forged"}`), connect.CodeInvalidArgument)
	s := invoke(ctx, "pr.revert", target)
	id := question(s)
	fail(invoke(ctx, "pr.revert", `{"number":7,"repo":"org/repo"}`), connect.CodeFailedPrecondition)
	approve("other", id, connect.CodeFailedPrecondition)
	approve(p.DocumentID, "bad", connect.CodeFailedPrecondition)
	if runs.Load() != 1 {
		t.Fatal("ran before confirmation")
	}
	approve(p.DocumentID, id, 0)
	result(s, `{"number":8}`)
	approve(p.DocumentID, id, connect.CodeFailedPrecondition)

	pending := invoke(ctx, "pr.revert", target)
	id = question(pending)
	old := p.DocumentID
	retrust()
	fail(pending, connect.CodePermissionDenied)
	approve(old, id, connect.CodeFailedPrecondition)

	// A command with no confirmation of its own runs without a question, whatever its length.
	// The page hears why it failed, in the words a plugin's page gets.
	comment := func(body string) *stream {
		return invoke(ctx, "pr.comment", `{"repo":"org/repo","number":7,"body":"`+body+`"}`)
	}
	for body, want := range map[string]string{
		strings.Repeat("x", 801): "failed_precondition: the comment is locked",
		" ":                      "invalid_argument: a body is required",
	} {
		if s := comment(body); s.Receive() || s.Err() == nil || s.Err().Error() != want {
			t.Fatalf("got %v %v, want %s", s.Msg(), s.Err(), want)
		}
	}
	if runs.Load() != 3 {
		t.Fatal("unexpected invocation count")
	}

	// Revoked while it runs, the command stops. The client returns only with the first
	// message, so the call has a goroutine of its own.
	stopped := make(chan error, 1)
	waiting := &v1.InvokeArtifactActionRequest{Path: p.Path, ArtifactId: p.ArtifactID, DocumentId: p.DocumentID,
		Command: "pr.comment", ArgsJson: `{"repo":"org/repo","number":7,"body":"wait"}`}
	go func() {
		s, err := client.InvokeArtifactAction(ctx, connect.NewRequest(waiting))
		if err == nil {
			s.Receive()
			err = s.Err()
			_ = s.Close()
		}
		stopped <- err
	}()
	<-running
	retrust()
	if err := <-stopped; connect.CodeOf(err) != connect.CodePermissionDenied {
		t.Fatalf("got %v, want the revoked page refused", err)
	}
	runs.Store(3)

	lost, stop := context.WithCancel(ctx)
	abandoned := invoke(lost, "pr.revert", target)
	id = question(abandoned)
	stop()
	_ = abandoned.Close()
	for {
		h.actions.mu.Lock()
		idle := len(h.actions.active) == 0
		h.actions.mu.Unlock()
		if idle {
			break
		}
		time.Sleep(time.Millisecond) // a slot left after the close keeps the test here
	}
	approve(p.DocumentID, id, connect.CodeFailedPrecondition)

	// A navigation is asked and answered in the same way, and says where it leads to the
	// window alone.
	task := invoke(ctx, "pr.thread.ask", target)
	q := asks(task, "")
	if w := q.Thread; w.GetRepo() != "org/repo" || w.GetNumber() != 7 || w.GetOperation() != "ask" {
		t.Fatalf("wrong work %v", q)
	}
	approve("other", q.Id, connect.CodeFailedPrecondition)
	approve(p.DocumentID, q.Id, 0)
	result(task, "")
	approve(p.DocumentID, q.Id, connect.CodeFailedPrecondition)
	task = invoke(ctx, "pr.thread.ask", target)
	q = asks(task, "")
	old = p.DocumentID
	retrust()
	fail(task, connect.CodePermissionDenied)
	approve(old, q.Id, connect.CodeFailedPrecondition)

	result(invoke(ctx, "pr.show", target), `{"existing":true,"focused":true}`)
	copied := invoke(ctx, "pr.link.copy", target)
	if !copied.Receive() || copied.Msg().GetResult().GetHandover().GetCopy() != "https://github.com/org/repo/pull/7" || copied.Msg().GetResult().GetDataJson() != "" {
		t.Fatalf("got %v %v", copied.Msg(), copied.Err())
	}
	const open = `{"repo":"org/repo","number":7,"url":"` + checkLink + `"}`
	link := invoke(ctx, "pr.link.open", open)
	approve(p.DocumentID, asks(link, checkLink).Id, 0)
	if !link.Receive() || link.Msg().GetResult().GetHandover().GetOpenUrl() != checkLink {
		t.Fatalf("got %v %v", link.Msg(), link.Err())
	}
	link = invoke(ctx, "pr.link.open", open)
	q = asks(link, checkLink)
	github.gone.Store(true)
	approve(p.DocumentID, q.Id, 0)
	fail(link, connect.CodeFailedPrecondition)

	changed := invoke(ctx, "pr.revert", target)
	id = question(changed)
	if err := os.WriteFile(path, []byte(html+"!"), 0600); err != nil {
		t.Fatal(err)
	}
	approve(p.DocumentID, id, 0)
	fail(changed, connect.CodePermissionDenied)
	if runs.Load() != 3 {
		t.Fatal("ran stale action")
	}
}

// The file of a page can change while its action runs, by the action itself or an agent. What
// was done is told all the same, without what only the page that asked may have.
func TestArtifactActionOutlivesAnEdit(t *testing.T) {
	for name, fail := range map[string]error{"done": nil, "failed": errors.New("the branch is protected")} {
		t.Run(name, func(t *testing.T) {
			e := newPageEnv(t)
			const html = "<!-- cf:artifact v1 -->activity"
			p := e.artifact(t, "activity.html", html)
			reg := command.NewRegistry()
			running, release := make(chan struct{}), make(chan struct{})
			if err := reg.Register(command.Command{
				Name: "pr.revert", Title: "Revert", Category: "Test",
				Args: []command.ArgSpec{{Name: "repo", Type: command.String}, {Name: "number", Type: command.Int}},
				Run: func(ctx context.Context, _ command.Context, _ command.Args) (command.Result, error) {
					close(running)
					<-release
					return command.Result{Message: "Reverted", JSON: map[string]any{"number": 8}}, errors.Join(ctx.Err(), fail)
				},
			}); err != nil {
				t.Fatal(err)
			}
			srv := httptest.NewServer(NewPage(e.store, e.root, nil).WithArtifactActions(actionsOver(t, reg, &linkGitHub{})).Route().Handler)
			defer srv.Close()
			go func() {
				<-running
				if err := os.WriteFile(p.Path, []byte(html+"!"), 0600); err != nil {
					t.Error(err)
				}
				close(release)
			}()
			s, err := codefoundryv1connect.NewPageServiceClient(srv.Client(), srv.URL).InvokeArtifactAction(t.Context(), connect.NewRequest(&v1.InvokeArtifactActionRequest{
				Path: p.Path, ArtifactId: p.ArtifactID, DocumentId: p.DocumentID, Command: "pr.revert", ArgsJson: `{"repo":"org/repo","number":7}`}))
			if err != nil {
				t.Fatal(err)
			}
			defer func() { _ = s.Close() }()
			got := s.Receive()
			if fail != nil {
				if got || connect.CodeOf(s.Err()) != connect.CodeFailedPrecondition || !strings.Contains(s.Err().Error(), fail.Error()) {
					t.Fatalf("got %v %v, want why it failed", s.Msg(), s.Err())
				}
				return
			}
			if r := s.Msg().GetResult(); !got || r.GetMessage() != "Reverted" || r.GetDataJson() != "" {
				t.Fatalf("got %v %v, want the message alone", r, s.Err())
			}
		})
	}
}
