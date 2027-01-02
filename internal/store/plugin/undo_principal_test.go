package plugin_test

import (
	"context"
	"testing"

	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
)

// heard is who a command heard ask: the plugin, the page as the user knows it, and the thread of
// the page's tab (command.Context.Plugin, PageName, PageThread).
type heard struct{ plugin, page, thread, active string }

func probe(t *testing.T, reg *command.Registry, name string, got *[]heard) {
	t.Helper()
	if err := reg.Register(command.Command{Name: name, Title: "Probe", Category: "Thread",
		Args: []command.ArgSpec{{Name: "thread", Type: command.String}, {Name: "name", Type: command.String}},
		Run: func(_ context.Context, c command.Context, _ command.Args) (command.Result, error) {
			*got = append(*got, heard{c.Plugin, c.PageName, c.PageThread, c.ActiveThreadID})
			return command.Result{}, nil
		}}); err != nil {
		t.Fatal(err)
	}
}

// A plugin's page names its plugin and its tab's thread, from what the daemon knows of the page and
// never from the call: what it does on its own is its plugin's (command.Context.principal) and
// shows in that thread.
func TestAPluginPageNamesItsPlugin(t *testing.T) {
	e, _, _ := actionEnv(t)
	var got []heard
	probe(t, e.reg, "thread.rename", &got)
	_, req, _, _ := e.frontendCalls()
	req.Command, req.ArgsJSON, req.Interactive = "thread.rename", `{"name":"next"}`, false
	if _, err := e.m.CallFrontend(t.Context(), req); err != nil {
		t.Fatal(err)
	}
	if len(got) != 1 || got[0].plugin == "" || got[0].page == "" || got[0].thread == "" || got[0].thread != got[0].active {
		t.Fatalf("heard %+v, want the plugin, its name and the tab's thread", got)
	}
}

// A plugin's program names its plugin and no thread: it names its own context, so what it does on
// its own shows in no thread, only in the palette's Undo….
func TestAPluginsProgramNamesNoThread(t *testing.T) {
	e := newEnv(t, nil)
	e.install(e.opts.Dir, "hello", "ok", testManifest("hello"))
	m := e.start()
	if _, err := m.Enable(t.Context(), "hello", true); err != nil {
		t.Fatal(err)
	}
	e.waitState("hello", plugin.StateRunning)
	var got []heard
	probe(t, e.reg, "thread.probe", &got)
	a, err := m.PageAct("plugin.hello.yes", `{"command":"thread.probe"}`, `Page "x.html"`, "s-1", plugin.Upfront{})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := a.Run(t.Context()); err != nil {
		t.Fatal(err)
	}
	if len(got) != 1 || got[0].plugin != "hello" || got[0].thread != "" {
		t.Fatalf("heard %+v, want the plugin and no thread", got)
	}
}
