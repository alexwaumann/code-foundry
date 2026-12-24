package command_test

import (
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
