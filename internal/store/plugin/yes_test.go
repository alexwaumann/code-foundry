package plugin_test

import (
	"context"
	"fmt"
	"strings"
	"testing"

	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/pluginsdk"
)

// A page's yes is to the question of the command it runs, from a plugin's page in the window,
// from the CLI and from a trusted file. The host's own question about an action is asked still.
func TestAPagesYes(t *testing.T) {
	var ran []stampArgs
	e, emit := stampEnv(t, &ran, func(stampArgs) (*stamped, error) { return &stamped{Times: 3, How: "loud"}, nil })
	page, _, _, call := e.frontendCalls()
	const desk, done = `{"place":"desk"}`, `{"times":3,"how":"loud"}`
	page.Yes = true
	click := page
	click.Interactive = true

	for name, req := range map[string]plugin.FrontendCall{"in the window": click, "without one": page} {
		ran = nil
		if r := call(req, false, byCommand.Name, desk, nil); r.Asked || r.Confirmation != nil || string(r.JSON) != done || len(ran) != 1 || ran[0] != (stampArgs{Place: "desk"}) {
			t.Errorf("%s: %+v ran %+v", name, r, ran)
		}
	}
	if in := emit.Intents(); len(in) != 0 {
		t.Errorf("the app was asked: %v", in)
	}

	ran = nil
	if r := call(click, false, byActor.Name, desk, nil); !r.Asked || r.Confirmation == nil || r.Confirmation.Message != "Stamp the desk?" || len(ran) != 0 {
		t.Errorf("the host's own question: %+v ran %+v", r, ran)
	}
	call(page, false, byActor.Name, desk, plugin.ErrFailedPrecondition)

	for name, asks := range map[string]bool{byCommand.Name: false, byActor.Name: true} {
		ran = nil
		a, err := e.m.PageAct(name, desk, "a file", "", plugin.Upfront{Yes: true})
		if err != nil {
			t.Fatal(err)
		}
		res, err := a.Run(t.Context())
		if err != nil || (res.Question != nil) != asks || (len(ran) == 1) == asks {
			t.Errorf("a trusted file's %s: %+v %v ran %+v", name, res, err, ran)
		}
	}
}

// Which thread a page's work goes to, and the question on the way somewhere, are the user's.
func TestAPagesYesLeavesNavigationAsked(t *testing.T) {
	var found int
	e, _ := wayEnv(t, &found)
	page, _, _, call := e.frontendCalls()
	click := page
	click.Interactive, click.Yes = true, true
	if r := call(click, false, toTab.Name, `{"to":"far"}`, nil); !r.Asked || r.Confirmation == nil || r.Confirmation.Message != "Go far?" {
		t.Errorf("on the way out: %+v", r)
	}
	if r := call(click, false, toThread.Name, `{"to":"near"}`, nil); !r.Asked || r.Confirmation == nil || r.Confirmation.Thread == nil {
		t.Errorf("which thread: %+v", r)
	}
}

// host/invoke with confirm "yes" runs a command that asks. What yes does not answer fails, with
// the arguments that would, and the verbs a plugin may not run stay refused.
func TestHostInvokeWithYes(t *testing.T) {
	e := newEnv(t, nil)
	e.install(e.opts.Dir, "hello", "ok", testManifest("hello"))
	m := e.start()
	if _, err := m.Enable(t.Context(), "hello", true); err != nil {
		t.Fatal(err)
	}
	e.waitState("hello", plugin.StateRunning)
	if err := e.reg.Register(command.Command{Name: "thread.drop", Title: "Drop", Category: "Thread", Confirm: "Drop it?",
		Args: []command.ArgSpec{{Name: "force", Type: command.Bool}},
		Run: func(_ context.Context, _ command.Context, a command.Args) (command.Result, error) {
			if !a.Bool("force") {
				return command.Result{}, &command.ConfirmError{Command: "thread.drop", Message: "It has uncommitted work.", Args: map[string]string{"force": "true"}}
			}
			return command.Result{Message: "dropped"}, nil
		}}); err != nil {
		t.Fatal(err)
	}
	for _, tt := range []struct{ command, force, want string }{
		{"thread.archive", "", "archived"},
		{"thread.drop", "", fmt.Sprintf("code %d: thread.drop asks the user first: It has uncommitted work. (yes does not answer this; the arguments force=true do)", pluginsdk.CodeConfirmationRequired)},
		{"thread.drop", "true", "dropped"},
		{"plugin.enable", "", fmt.Sprintf("code %d: permission denied: plugins cannot run plugin.enable", pluginsdk.CodePermissionDenied)},
	} {
		args := map[string]string{"command": tt.command}
		if tt.force != "" {
			args["force"] = tt.force
		}
		if r, err := e.invoke("plugin.hello.yes", args, command.Context{}); err != nil || r.Message != tt.want {
			t.Errorf("%s force=%q = %q, %v; want %q", tt.command, tt.force, r.Message, err, tt.want)
		}
	}
	if log := e.logText("hello"); !strings.Contains(log, "host/invoke thread.archive, with yes to its question") {
		t.Errorf("log lacks the yes:\n%s", log)
	}
}
