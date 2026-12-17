package api

import (
	"context"
	"fmt"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1/codefoundryv1connect"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// A page opens a thread's or a terminal's own tab with the app's command of the same name: the
// window's click takes the user there, the tab that was open says so, and what is not there
// fails with the command's words.
func TestPageOpensThreadsAndTerminals(t *testing.T) {
	e := newPageEnv(t)
	ctx, cancel := context.WithTimeout(t.Context(), 15*time.Second)
	defer cancel()
	p := e.artifact(t, "open.html", "<!-- cf:artifact -->open")
	var (
		mu    sync.Mutex
		calls []string
	)
	opener := func(name string, there map[string]bool) command.Command {
		return command.Command{
			Name: name, Title: "Open", Category: "Test",
			Args: []command.ArgSpec{{Name: "id", Type: command.String, Required: true}, {Name: "focus", Type: command.Bool}},
			Run: func(_ context.Context, c command.Context, a command.Args) (command.Result, error) {
				mu.Lock()
				calls = append(calls, fmt.Sprintf("%s %s focus=%t from=%v", name, a.String("id"), a.Bool("focus"), c.Origin))
				mu.Unlock()
				open, ok := there[a.String("id")]
				if !ok {
					return command.Result{}, connect.NewError(connect.CodeNotFound, fmt.Errorf("no %s", a.String("id")))
				}
				if name == "thread.open" {
					return command.Result{Message: "private", JSON: pageapi.ThreadOpenResult{
						Existing: open, Focused: a.Bool("focus"), Revision: 3, SpaceID: "sp-1", PaneID: "p-1", TabID: "t-9",
					}}, nil
				}
				return command.Result{Message: "private", JSON: pageapi.NavigationResult{Existing: open, Focused: a.Bool("focus")}}, nil
			},
		}
	}
	reg := command.NewRegistry()
	if err := reg.RegisterAll(opener("thread.open", map[string]bool{"s-1": true}), opener("terminal.open", map[string]bool{"t-1": false})); err != nil {
		t.Fatal(err)
	}
	h := NewPage(e.store, e.root, nil).WithArtifactActions(actionsOver(t, reg, &linkGitHub{}))
	srv := httptest.NewServer(h.Route().Handler)
	t.Cleanup(srv.Close)
	client := codefoundryv1connect.NewPageServiceClient(srv.Client(), srv.URL)
	invoke := func(name, args string) (string, error) {
		t.Helper()
		req := &v1.InvokeArtifactActionRequest{Path: p.Path, ArtifactId: p.ArtifactID, DocumentId: p.DocumentID, Command: name, ArgsJson: args}
		s, err := client.InvokeArtifactAction(ctx, connect.NewRequest(req))
		if err != nil {
			t.Fatal(err)
		}
		defer func() { _ = s.Close() }()
		if !s.Receive() {
			return "", s.Err()
		}
		return s.Msg().GetResult().GetDataJson(), nil
	}

	e.trust(t, p.Path, false)
	if _, err := invoke("thread.open", `{"id":"s-1"}`); connect.CodeOf(err) != connect.CodePermissionDenied {
		t.Fatalf("an untrusted page opened a thread: %v", err)
	}
	p = e.trust(t, p.Path, true)
	for _, tt := range []struct {
		op, args, want string
		code           connect.Code
	}{
		// What the command prints: the tab, and the layout's revision with it.
		{op: "thread.open", args: `{"id":"s-1"}`, want: `{"existing":true,"focused":true,"revision":3,"changed":false,"spaceId":"sp-1","paneId":"p-1","tabId":"t-9"}`},
		{op: "terminal.open", args: `{"id":"t-1"}`, want: `{"existing":false,"focused":true}`},
		{op: "terminal.open", args: `{"id":"t-2"}`, code: connect.CodeFailedPrecondition},
		{op: "terminal.open", args: `{}`, code: connect.CodeInvalidArgument},
		// The command's layout arguments are the command line's.
		{op: "thread.open", args: `{"id":"s-1","pane":"p-1"}`, code: connect.CodeInvalidArgument},
		{op: "terminal.open", args: `{"id":"t-1","focus":false}`, code: connect.CodeInvalidArgument},
	} {
		got, err := invoke(tt.op, tt.args)
		if (err == nil) != (tt.code == 0) || err != nil && (connect.CodeOf(err) != tt.code || strings.Contains(err.Error(), "private")) || got != tt.want {
			t.Errorf("%s %s = %q, %v; want %q, %v", tt.op, tt.args, got, err, tt.want, tt.code)
		}
	}
	mu.Lock()
	defer mu.Unlock()
	want := []string{
		"thread.open s-1 focus=true from=CALL_ORIGIN_PAGE",
		"terminal.open t-1 focus=true from=CALL_ORIGIN_PAGE",
		"terminal.open t-2 focus=true from=CALL_ORIGIN_PAGE",
	}
	if strings.Join(calls, "\n") != strings.Join(want, "\n") {
		t.Errorf("the commands ran as\n%s\nwant\n%s", strings.Join(calls, "\n"), strings.Join(want, "\n"))
	}
}
