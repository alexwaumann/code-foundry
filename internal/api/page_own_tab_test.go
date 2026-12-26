package api

import (
	"context"
	"fmt"
	"strings"
	"sync"
	"testing"

	"connectrpc.com/connect"

	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// A page opens a thread's or a terminal's own tab with the app's command of the same name: the
// window's click takes the user there, the tab that was open says so, and what is not there
// fails with the command's words.
func TestPageOpensThreadsAndTerminals(t *testing.T) {
	e := newPageEnv(t)
	p := e.artifact(t, "open.html", "<!-- cf:artifact -->open")
	var (
		mu    sync.Mutex
		calls []string
	)
	// arg is the name the command gives what it opens: thread for thread.open, terminal for terminal.open.
	opener := func(name, arg string, there map[string]bool) command.Command {
		return command.Command{
			Name: name, Title: "Open", Category: "Test",
			Args: []command.ArgSpec{{Name: arg, Type: command.String, Required: true}, {Name: "focus", Type: command.Bool}},
			Run: func(_ context.Context, c command.Context, a command.Args) (command.Result, error) {
				mu.Lock()
				calls = append(calls, fmt.Sprintf("%s %s focus=%t from=%v", name, a.String(arg), a.Bool("focus"), c.Origin))
				mu.Unlock()
				open, ok := there[a.String(arg)]
				if !ok {
					return command.Result{}, connect.NewError(connect.CodeNotFound, fmt.Errorf("no %s", a.String(arg)))
				}
				return command.Result{Message: "private", JSON: pageapi.NavigationResult{Existing: open, Focused: a.Bool("focus")}}, nil
			},
		}
	}
	reg := command.NewRegistry()
	if err := reg.RegisterAll(opener("thread.open", "thread", map[string]bool{"s-1": true}), opener("terminal.open", "terminal", map[string]bool{"t-1": false})); err != nil {
		t.Fatal(err)
	}
	pages := newActingPages(t, e, reg, nil)
	invoke := func(name, args string) (string, error) {
		t.Helper()
		res, err := pages.act(artifactRef(p), name, args, "", false)
		return res.GetResultJson(), err
	}

	e.trust(t, p.Path, false)
	if _, err := invoke("thread.open", `{"thread":"s-1"}`); connect.CodeOf(err) != connect.CodePermissionDenied {
		t.Fatalf("an untrusted page opened a thread: %v", err)
	}
	p = e.trust(t, p.Path, true)
	for _, tt := range []struct {
		op, args, want string
		code           connect.Code
	}{
		{op: "thread.open", args: `{"thread":"s-1"}`, want: `{"existing":true,"focused":true}`},
		{op: "terminal.open", args: `{"terminal":"t-1"}`, want: `{"existing":false,"focused":true}`},
		{op: "terminal.open", args: `{"terminal":"t-2"}`, code: connect.CodeFailedPrecondition},
		{op: "terminal.open", args: `{}`, code: connect.CodeInvalidArgument},
		// The command's layout arguments are the command line's.
		{op: "thread.open", args: `{"thread":"s-1","pane":"p-1"}`, code: connect.CodeInvalidArgument},
		// The user stays where they are when the page says so.
		{op: "terminal.open", args: `{"terminal":"t-1","focus":false}`, want: `{"existing":false,"focused":false}`},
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
		"terminal.open t-1 focus=false from=CALL_ORIGIN_PAGE",
	}
	if strings.Join(calls, "\n") != strings.Join(want, "\n") {
		t.Errorf("the commands ran as\n%s\nwant\n%s", strings.Join(calls, "\n"), strings.Join(want, "\n"))
	}
}
