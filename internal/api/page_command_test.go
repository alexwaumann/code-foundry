package api

import (
	"context"
	"strings"
	"sync/atomic"
	"testing"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/command"
)

// An HTML page runs a plugin's command by its name after a click, as an act: the registry checks
// its arguments and asks what it asks, and the page gets the command's JSON as it is. Without the
// click nothing runs, and an untrusted page hears that first.
func TestAPageRunsAPluginsCommand(t *testing.T) {
	e := newPageEnv(t)
	art := e.artifact(t, "board.html", "<!-- cf:artifact v1 -->board")
	var runs atomic.Int32
	run := func(_ context.Context, c command.Context, a command.Args) (command.Result, error) {
		n := runs.Add(1)
		if c.Origin != command.OriginPage || c.ActiveThreadID != "" {
			t.Errorf("runs as %+v", c)
		}
		return command.Result{Message: "hello " + a.String("to"), JSON: map[string]any{"calls": n, "dry": a.Bool("dry-run")}, ExitCode: 3}, nil
	}
	args := []command.ArgSpec{{Name: "to", Type: command.String, Required: true}, {Name: "dry-run", Type: command.Bool}}
	reg := command.NewRegistry()
	if err := reg.RegisterAll(
		command.Command{Name: "plugin.demo.hello", Title: "Hello", Category: "Demo", Args: args, Run: run},
		command.Command{Name: "plugin.demo.wipe", Title: "Wipe", Category: "Demo", Args: args, Confirm: "Wipe {to}?", Run: run},
		command.Command{Name: "plugin.demo.dump", Title: "Dump", Category: "Demo", Run: func(context.Context, command.Context, command.Args) (command.Result, error) {
			runs.Add(1)
			return command.Result{Message: "dumped", JSON: map[string]string{"all": strings.Repeat("x", 3<<20)}}, nil
		}},
		// The host's own plugin.* verbs are no plugin's commands.
		command.Command{Name: "plugin.new", Title: "New", Category: "Demo", Args: args, Run: run},
	); err != nil {
		t.Fatal(err)
	}
	p := newActingPages(t, e, reg, nil)
	ref := artifactRef(art)
	refused := func(err error, code connect.Code, failure, words string) {
		t.Helper()
		if connect.CodeOf(err) != code || failureCode(t, err) != failure || !strings.Contains(err.Error(), words) {
			t.Fatalf("got %v (%s), want %v %s (%s)", err, failureCode(t, err), code, failure, words)
		}
	}
	read := func(name string) error {
		_, err := p.client.Invoke(t.Context(), connect.NewRequest(&v1.InvokeCommandRequest{Name: name, Page: ref, ArgsJson: `{"to":"you"}`}))
		return err
	}

	// Without the click: refused, whatever the registry holds, and a name that is no command
	// says so first.
	refused(read("plugin.demo.hello"), connect.CodeFailedPrecondition, "gesture", "click or key press")
	refused(read("plugin.ghost.hello"), connect.CodeFailedPrecondition, "failed", "plugin.ghost.hello")
	e.trust(t, art.Path, false)
	refused(read("plugin.demo.hello"), connect.CodePermissionDenied, "", "")
	_, err := p.act(ref, "plugin.demo.hello", `{"to":"you"}`, "", false)
	refused(err, connect.CodePermissionDenied, "", "")
	art = e.trust(t, art.Path, true)
	ref = artifactRef(art)

	// Arguments the command does not take, a host verb and a name that is no command are refused
	// before anything is asked or run.
	_, err = p.act(ref, "plugin.demo.hello", `{"to":"you","nope":1}`, "", false)
	refused(err, connect.CodeInvalidArgument, "invalid", "nope")
	_, err = p.act(ref, "plugin.demo.hello", `["you"]`, "", false)
	refused(err, connect.CodeInvalidArgument, "invalid", "one JSON object")
	_, err = p.act(ref, "plugin.new", `{"to":"you"}`, "", false)
	refused(err, connect.CodeInvalidArgument, "invalid", "no action that a page has")
	_, err = p.act(ref, "plugin.ghost.hello", `{"to":"you"}`, "", false)
	refused(err, connect.CodeFailedPrecondition, "failed", "plugin.ghost.hello")
	if runs.Load() != 0 {
		t.Fatal("ran what was refused")
	}

	// After the click it runs at once, and the page gets the command's JSON as it is, whatever
	// its exit code. The page's names are the registry's: dryRun is dry-run.
	res, err := p.act(ref, "plugin.demo.hello", `{"to":"you","dryRun":true,"left":null}`, "", false)
	if err != nil || res.GetMessage() != "hello you" || res.GetResultJson() != `{"calls":1,"dry":true}` || res.GetExitCode() != 3 {
		t.Fatalf("hello: %v %v", res, err)
	}

	// A result over what a page gets: the page hears that the command ran, and gets none of it.
	_, err = p.act(ref, "plugin.demo.dump", "{}", "", false)
	refused(err, connect.CodeFailedPrecondition, "too-large", "plugin.demo.dump ran")
	if runs.Load() != 2 {
		t.Fatalf("dump runs %d", runs.Load()-1)
	}

	// What the command asks is the page's question, and the window's yes runs it once.
	q := p.asked(p.act(ref, "plugin.demo.wipe", `{"to":"the board"}`, "", false))
	if q.GetMessage() != "Wipe the board?" || runs.Load() != 2 {
		t.Fatalf("wipe asks %v, runs %d", q, runs.Load())
	}
	res, err = p.answer(ref, q.GetId(), true)
	if err != nil || res.GetMessage() != "hello the board" || runs.Load() != 3 {
		t.Fatalf("the yes: %v %v, runs %d", res, err, runs.Load())
	}
}
