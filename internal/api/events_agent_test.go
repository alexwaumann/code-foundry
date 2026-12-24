package api

import (
	"testing"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
)

// An agent's stream has the program that runs in a terminal, and none of the command lines,
// which hold what the user typed. The window's keeps them, and the event that both share is
// left as it is.
func TestTerminalEventsForAgents(t *testing.T) {
	ev := &v1.Event{Event: &v1.Event_Terminal{Terminal: &v1.TerminalEvent{Event: &v1.TerminalEvent_Updated{Updated: &v1.Terminal{
		Id: "t-1", Foreground: "/usr/bin/mysql -p hunter2", LastCommand: "curl -H 'token: s3cret' x",
	}}}}}
	got := forAgent(ev).GetTerminal().GetUpdated()
	if got.GetForeground() != "mysql" || got.GetLastCommand() != "" {
		t.Errorf("an agent gets %q and %q", got.GetForeground(), got.GetLastCommand())
	}
	if u := ev.GetTerminal().GetUpdated(); u.GetLastCommand() == "" || u.GetForeground() == "mysql" {
		t.Error("the shared event was changed")
	}
	quiet := &v1.Event{Event: &v1.Event_Terminal{Terminal: &v1.TerminalEvent{Event: &v1.TerminalEvent_Updated{Updated: &v1.Terminal{Id: "t-2", Foreground: "vim"}}}}}
	if forAgent(quiet) != quiet {
		t.Error("an event with nothing to leave out is copied")
	}
}
