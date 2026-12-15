package plugin

import (
	"fmt"

	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// ArtifactAction reports an action or a navigation a trusted HTML page may ask for (pageapi's
// operations).
func ArtifactAction(name string) bool {
	op, _ := pageapi.Lookup(name)
	return artifactAction(op)
}

func artifactAction(op pageapi.Operation) bool {
	return (op.Kind == pageapi.Action || op.Kind == pageapi.Navigation) && op.Needs != pageapi.InstalledPlugin
}

// ArtifactAction is an action or a navigation that a trusted HTML page asks for, by the same
// checks as a plugin's. caller is what the user knows the page by. It names its target itself,
// since it has nothing of the active tab, and only the app's window calls for it.
func (m *Manager) ArtifactAction(name, args, caller string) (*PageAction, error) {
	op := m.operations[name]
	if !artifactAction(op) || caller == "" {
		return nil, fmt.Errorf("%w: unavailable artifact action", ErrInvalidArgument)
	}
	return m.action(op, pageCall{args: args}, actionCaller{name: caller, window: true, context: command.Context{Origin: command.OriginPage}})
}
