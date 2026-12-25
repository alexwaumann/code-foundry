package command_test

import (
	"maps"
	"testing"

	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/store/request"
)

// A request that waited over the update to 1.0.0 holds its call by the names of then, and the yes
// carries it out as the user saw it: a link of a folder, with its watch as it was.
func TestPluginsAskOfAnEarlierVersion(t *testing.T) {
	mine := "Enable mine 0.1.0? It can read your files and runs programs as you (./mine)."
	for _, call := range []request.Call{
		{Command: "plugin.enable", Args: map[string]string{"name": "pulse", "consent-digest": command.ConfirmDigest(pulseConsent)}},
		{Command: "plugin.dev", Args: map[string]string{"path": "/Users/x/mine", "force": "false", "consent-digest": command.ConfirmDigest(mine)}},
		{Command: "skill.install", Args: map[string]string{"name": "pdf", "kind": "skill"}},
	} {
		t.Run(call.Command, func(t *testing.T) {
			f := newInstallFixture(t)
			if _, err := f.reg.CarryOut(t.Context(), "s-1", call); err != nil || f.changed() != 1 {
				t.Fatalf("the yes: %v, %d changes", err, f.changed())
			}
			for _, c := range f.plug.Requests() {
				if dev, ok := c.(command.DevPluginParams); ok && !dev.DryRun && (dev.Path != "/Users/x/mine" || dev.Watch != nil) {
					t.Errorf("linked %+v, want /Users/x/mine with its watch as it was", dev)
				}
			}
		})
	}
}

// The code area's requests of before 1.0.0 are carried out by the commands that do the same now.
func TestCodeAsksOfAnEarlierVersion(t *testing.T) {
	for _, tc := range []struct{ was, now request.Call }{
		{request.Call{Command: "terminal.rerun", Args: map[string]string{"id": "t-1", "command": "make"}},
			request.Call{Command: "terminal.send", Args: map[string]string{"terminal": "t-1", "run": "make"}}},
		{request.Call{Command: "action.add", Args: map[string]string{"name": "Build", "command": "make", "in-terminal": "false"}},
			request.Call{Command: "action.add", Args: map[string]string{"name": "Build", "command": "make", "mode": "background"}}},
		{request.Call{Command: "action.edit", Args: map[string]string{"action": "a", "in-terminal": "true"}},
			request.Call{Command: "action.edit", Args: map[string]string{"action": "a", "mode": "terminal"}}},
		{request.Call{Command: "action.edit", Args: map[string]string{"action": "a", "name": "b"}},
			request.Call{Command: "action.edit", Args: map[string]string{"action": "a", "name": "b"}}},
		{request.Call{Command: "data.read", Args: map[string]string{"resource": "terminal.text", "args": `{"terminal":"t-1"}`, "reason": "why", "select": "text"}},
			request.Call{Command: "terminal.text", Args: map[string]string{"terminal": "t-1", "reason": "why", "select": "text"}}},
		{request.Call{Command: "project.remove", Args: map[string]string{"project": "p", "in-terminal": "true"}},
			request.Call{Command: "project.remove", Args: map[string]string{"project": "p", "in-terminal": "true"}}},
	} {
		was := maps.Clone(tc.was.Args)
		got := command.EarlierCall(tc.was)
		if got.Command != tc.now.Command || !maps.Equal(got.Args, tc.now.Args) {
			t.Errorf("%s %v is %s %v, want %s %v", tc.was.Command, was, got.Command, got.Args, tc.now.Command, tc.now.Args)
		}
		if !maps.Equal(tc.was.Args, was) {
			t.Errorf("%s: the stored call changed to %v", tc.was.Command, tc.was.Args)
		}
	}
}
