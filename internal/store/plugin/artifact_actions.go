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
	return (op.Kind == pageapi.Action || op.Kind == pageapi.Navigation) && !op.PluginPagesOnly()
}

// ArtifactAction is an action or a navigation that a trusted HTML page asks for, by the same
// checks as a plugin's. caller is what the user knows the page by. It names its target itself,
// since it has nothing of the active tab, and only the app's window calls for it. thread is the
// one it acts for, "" for none: its command runs as in that thread's page, as cf.run's does, so
// that the page can do no more, and is asked no less, than its thread. yes is the page's own to a
// command's question (command.Yes).
func (m *Manager) ArtifactAction(name, args, caller, thread string, yes bool) (*PageAction, error) {
	return m.artifactAction(name, args, actionCaller{name: caller, window: true, yes: yes, context: command.Context{Origin: command.OriginPage, ActiveThreadID: thread}})
}

// PageAct is ArtifactAction for a page's act on CommandService.Invoke, whose yes is asked again
// when what it was given for has changed before it runs (actionCaller.reask).
// A plugin's command (PluginCommand) is one too, by its name.
func (m *Manager) PageAct(name, args, caller, thread string, yes bool) (*PageAction, error) {
	by := actionCaller{name: caller, window: true, yes: yes, reask: true, context: command.Context{Origin: command.OriginPage, ActiveThreadID: thread}}
	if PluginCommand(name) {
		return m.pageCommand(name, args, by)
	}
	return m.artifactAction(name, args, by)
}

func (m *Manager) artifactAction(name, args string, by actionCaller) (*PageAction, error) {
	op := m.operations[name]
	if !artifactAction(op) || by.name == "" {
		return nil, fmt.Errorf("%w: unavailable artifact action", ErrInvalidArgument)
	}
	return m.action(op, pageCall{args: args}, by)
}
