package request

import (
	"testing"

	"github.com/alexwaumann/code-foundry/internal/store/thread"
)

// "Allow in this thread" remembers the call by the names it had: an answer of before 1.0.0, when
// a folder was linked with plugin.dev, matches no call of now, which asks again.
func TestAllowedInThreadUnderAnEarlierName(t *testing.T) {
	e := newEnv(t)
	link := func(action string, args map[string]string) Ask {
		return Ask{Thread: "s-1", Action: action, Title: "Build it?", Summary: "Develop mine", Allow: "Build", Deny: "Deny", InThread: true,
			Call: &Call{Command: action, Args: args}}
	}
	r := e.ask(link("plugin.dev", map[string]string{"path": "/Users/x/mine", "force": "false", "watch": "true"}))
	e.answer(r.ID, thread.Decision{Allow: true, ForSession: true})
	e.told(1)
	e.start()
	if r := e.ask(link("plugin.install", map[string]string{"ref": "/Users/x/mine", "enable": "true", "force": "false", "watch": "true"})); r.State != Pending {
		t.Errorf("the call of now is %s, want it asked", r.State)
	}
}
