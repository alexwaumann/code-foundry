package api

import (
	"context"
	"encoding/json"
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
	"github.com/alexwaumann/code-foundry/internal/pageop"
	"github.com/alexwaumann/code-foundry/internal/pageop/pageoptest"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/internal/store/plugin/plugintest"
)

type testNavigation struct{ links atomic.Int32 }

func (n *testNavigation) NavigateArtifact(_ context.Context, caller, name, args string) (json.RawMessage, error) {
	if caller != `HTML artifact "activity.html"` || !strings.Contains(args, `"number":7`) {
		return nil, errors.New("private")
	}
	switch name {
	case "pr.show":
		return json.RawMessage(`{"existing":true,"focused":true,"thread":"private"}`), nil
	case "pr.thread.ask":
		return json.RawMessage(`{"repo":"org/repo","number":7,"caller":"host"}`), nil
	case "pr.link.open":
		if n.links.Add(1) == 1 {
			return json.RawMessage(`{"url":"https://example.org/check","caller":"host"}`), nil
		}
		return nil, errors.New("private")
	}
	return nil, errors.New("unexpected command")
}

// actionsOver is the plugin store with the app's actions, each a command of reg.
func actionsOver(t *testing.T, reg *command.Registry) *plugin.Manager {
	t.Helper()
	root, deps := t.TempDir(), pageoptest.Deps()
	providers, err := pageop.Providers(deps)
	if err != nil {
		t.Fatal(err)
	}
	m, err := plugin.New(plugin.Options{
		Dir: filepath.Join(root, "plugins"), DataDir: filepath.Join(root, "data"), LogDir: filepath.Join(root, "logs"),
		DB: dbtest.Open(t), Commands: reg, Secrets: plugintest.NewSecrets(), Bus: deps.Bus, Providers: providers,
	})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = m.Close() })
	return m
}

func TestArtifactActions(t *testing.T) {
	e := newPageEnv(t)
	ctx, cancel := context.WithTimeout(t.Context(), 15*time.Second)
	defer cancel()
	const html = "<!-- cf:artifact -->activity"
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
		Args: []command.ArgSpec{{Name: "repo-slug", Type: command.String}, {Name: "number", Type: command.Int}, {Name: "digest", Type: command.String}},
		Run: func(_ context.Context, c command.Context, a command.Args) (command.Result, error) {
			runs.Add(1)
			if c.Origin != command.OriginPage || a.String("repo-slug") != "org/repo" || a.Int("number") != 7 || a.String("digest") != command.ConfirmDigest("Revert #7?") {
				t.Errorf("wrong confirmed call %+v %+v", c, a)
			}
			return command.Result{Message: "private", JSON: map[string]any{"number": 8, "private": "private"}}, nil
		},
	}, command.Command{
		Name: "pr.comment", Title: "Comment", Category: "Test",
		Args: []command.ArgSpec{{Name: "repo-slug", Type: command.String}, {Name: "number", Type: command.Int}, {Name: "body", Type: command.String}},
		Run: func(ctx context.Context, _ command.Context, a command.Args) (command.Result, error) {
			runs.Add(1)
			if a.String("body") == "wait" {
				running <- struct{}{}
				<-ctx.Done()
				return command.Result{}, ctx.Err()
			}
			return command.Result{}, errors.New("private")
		},
	}); err != nil {
		t.Fatal(err)
	}
	h := NewPage(e.store, e.root, nil).WithArtifactActions(actionsOver(t, reg)).WithArtifactNavigation(&testNavigation{})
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
		if !s.Receive() || s.Msg().GetDataJson() != want || s.Receive() || s.Err() != nil {
			t.Fatalf("wanted %q got %v %v", want, s.Msg(), s.Err())
		}
	}
	question := func(s *stream) string {
		t.Helper()
		if !s.Receive() {
			t.Fatalf("missing confirmation: %v", s.Err())
		}
		q := s.Msg().GetQuestion()
		if q.GetId() == "" || !strings.Contains(q.Caller, "activity.html") || q.Message != "Revert #7?" {
			t.Fatalf("wrong question %v", q)
		}
		return q.Id
	}
	const rename = `{"id":"s-1","name":"Example"}`
	const target = `{"repo":"Org/Repo","number":7}`
	fail(invoke(ctx, "plugin.enable", "{}"), connect.CodeInvalidArgument)
	fail(invoke(ctx, "surface.open", `{"surface":"main"}`), connect.CodeInvalidArgument)
	e.trust(t, path, false)
	fail(invoke(ctx, "thread.rename", rename), connect.CodePermissionDenied)
	p = e.trust(t, path, true)
	fail(invoke(ctx, "thread.rename", `{"name":"Example"}`), connect.CodeInvalidArgument)
	result(invoke(ctx, "thread.rename", rename), "null")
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
	fail(invoke(ctx, "pr.comment", `{"repo":"org/repo","number":7,"body":"`+strings.Repeat("x", 801)+`"}`), connect.CodeFailedPrecondition)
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
	select {
	case <-running:
	case <-ctx.Done():
		t.Fatal("the command did not start")
	}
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
		if ctx.Err() != nil {
			t.Fatal("slot left after close")
		}
		time.Sleep(time.Millisecond)
	}
	approve(p.DocumentID, id, connect.CodeFailedPrecondition)
	// Navigation shares the same document and single-use question lifetime,
	// but never runs through the command registry.
	navigation := func(s *stream) string {
		t.Helper()
		if !s.Receive() || s.Msg().GetNavigation().GetId() == "" || !strings.Contains(s.Msg().GetNavigation().DataJson, "host") {
			t.Fatalf("expected host navigation, got %v %v", s.Msg(), s.Err())
		}
		return s.Msg().GetNavigation().Id
	}
	task := invoke(ctx, "pr.thread.ask", target)
	id = navigation(task)
	approve("other", id, connect.CodeFailedPrecondition)
	approve(p.DocumentID, id, 0)
	result(task, "null")
	approve(p.DocumentID, id, connect.CodeFailedPrecondition)
	task = invoke(ctx, "pr.thread.ask", target)
	id = navigation(task)
	old = p.DocumentID
	retrust()
	fail(task, connect.CodePermissionDenied)
	approve(old, id, connect.CodeFailedPrecondition)

	result(invoke(ctx, "pr.show", target), `{"existing":true,"focused":true}`)
	link := invoke(ctx, "pr.link.open", `{"repo":"org/repo","number":7,"url":"https://example.org/check"}`)
	approve(p.DocumentID, navigation(link), 0)
	// A refresh removed the link before the user accepted the prompt.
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
