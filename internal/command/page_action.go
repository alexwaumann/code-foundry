package command

import "time"

// PageAction is what a page's call of a command needs beyond the command itself (Command.Page).
// cmd/pageactiongen writes the action's declaration in pluginsdk/pageapi from it: each argument
// that is not CLIOnly or internal, with its type, its values and its description, the command's
// JSON as the result, and the command's description as what it does. A page's call then runs the
// command, which asks the user what it asks anybody, in the app's dialog.
type PageAction struct {
	// Changes are the reads, by name, that can be watched and whose values the action can change:
	// the watches of the page that asked show what it changed before the action resolves
	// (pageapi.Operation.Changes). internal/daemon/daemontest holds the action to them.
	Changes []string
	// NewTab: the command opens a tab for what it makes, such as a terminal for an action's run.
	// The user is taken there if they clicked in the page (plugin.InNewTab).
	NewTab bool
	// Navigation: the command only takes the user somewhere, a tab of its own, and its JSON is
	// pageapi.NavigationResult. It goes there when the user clicked in the page
	// (plugin.ToOwnTab), so its focus is no argument a page gives.
	Navigation bool
	// AfterClick: the command shows the user something in the app's window, such as a
	// switcher, and has no focus argument that leaves them where they are. Only a page's call
	// just after a click in it does it (plugin.AfterClick). A command with a focus argument
	// needs no mark: a page gives it as the click and its own focus say (plugin.MovesFocus).
	AfterClick bool
	// Takes is how long a page's call may take where the command's own limits come to more than
	// pageapi.CallTime: what its work is given, such as a clone's or a push's, with its wait for a
	// turn (pageapi.Operation.Takes). Zero is CallTime. internal/pageop's TestEveryActionSaysHowLongItTakes
	// holds every action to it.
	Takes time.Duration
}
