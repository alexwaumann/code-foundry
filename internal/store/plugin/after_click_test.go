package plugin_test

import (
	"context"
	"strconv"
	"testing"

	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
)

// Only the act that a page's click started may open the app's dialogs (command.Context.AfterClick;
// TestArtifactActions has the page's own act). A plugin's command that the page runs is the
// plugin's process, and what that process asks of the app has no click behind it.
func TestAPluginsProcessHasNoClick(t *testing.T) {
	e := newEnv(t, nil)
	e.install(e.opts.Dir, "hello", "ok", testManifest("hello"))
	m := e.start()
	if _, err := m.Enable(t.Context(), "hello", true); err != nil {
		t.Fatal(err)
	}
	e.waitState("hello", plugin.StateRunning)
	if err := e.reg.Register(command.Command{Name: "thread.probe", Title: "Probe", Category: "Thread",
		Run: func(_ context.Context, c command.Context, _ command.Args) (command.Result, error) {
			return command.Result{Message: "after a click: " + strconv.FormatBool(c.AfterClick || c.OpensDialogs())}, nil
		}}); err != nil {
		t.Fatal(err)
	}
	a, err := m.PageAct("plugin.hello.yes", `{"command":"thread.probe"}`, `Page "x.html"`, "", false)
	if err != nil {
		t.Fatal(err)
	}
	res, err := a.Run(t.Context())
	if err != nil || res.Message != "after a click: false" {
		t.Fatalf("the plugin's process asked: %+v, %v", res, err)
	}
}
