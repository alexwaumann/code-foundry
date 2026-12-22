package all_test

import (
	"slices"
	"strings"
	"testing"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/command/all"
	"github.com/alexwaumann/code-foundry/pluginsdk"
)

// A plugin's commands are plugin.<name>.<command>, so no plugin can have the name of one of the
// host's own plugin.* verbs.
func TestPluginVerbsAreReserved(t *testing.T) {
	reg := command.NewRegistry()
	if err := all.Register(reg, all.Deps{Emitter: noWindows{}}); err != nil {
		t.Fatal(err)
	}
	verbs := 0
	for _, c := range reg.List(command.Context{}, true) {
		rest, ok := strings.CutPrefix(c.Name, "plugin.")
		if !ok {
			continue
		}
		verbs++
		if verb, _, _ := strings.Cut(rest, "."); !slices.Contains(pluginsdk.ReservedNames, verb) {
			t.Errorf("%s: a plugin may be named %q; add it to pluginsdk.ReservedNames", c.Name, verb)
		}
	}
	if verbs == 0 {
		t.Error("no plugin.* verb is registered")
	}
}

type noWindows struct{}

func (noWindows) Emit(*v1.UiIntent) int { return 0 }
func (noWindows) Windows() int          { return 0 }
