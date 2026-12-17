package plugin

import (
	"maps"
	"slices"
	"testing"

	"github.com/alexwaumann/code-foundry/pluginsdk"
)

// Every method the host serves is one that a plugin sends, by the protocol's declaration, so
// the one check of params (handle, notify) knows its type.
func TestHostMethodsDeclared(t *testing.T) {
	sent := map[string]bool{}
	for _, m := range pluginsdk.Methods() {
		if !m.FromHost {
			sent[m.Name] = true
		}
	}
	for _, name := range slices.Concat(slices.Collect(maps.Keys(hostMethods)), slices.Collect(maps.Keys(hostNotifications))) {
		if !sent[name] {
			t.Errorf("the host serves %s, which pluginsdk.Methods does not have as a plugin's", name)
		}
	}
}
