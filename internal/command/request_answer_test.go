package command_test

import (
	"context"
	"testing"

	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/store/request"
	"github.com/alexwaumann/code-foundry/internal/store/thread"
)

// requests answers every request with what it holds.
type requests struct{ answered request.Request }

func (q *requests) List(string) []request.Request { return []request.Request{q.answered} }

func (q *requests) Answer(context.Context, string, thread.Decision) (request.Request, error) {
	return q.answered, nil
}

// The user's answer says what became of it: carried out and the thread woken, or, when what it
// asked about changed before the yes, put again with the words of now (request.Options.Recheck).
func TestRequestAnswerSaysWhatBecameOfIt(t *testing.T) {
	ask := request.Ask{Thread: "s-1", Title: "Restart Code Foundry?", Summary: "Restart Code Foundry", Note: "The unsaved text of ~/b.go is lost."}
	for _, tc := range []struct {
		state    request.State
		decision string
		want     string
	}{
		{request.Running, "allow", "allowed rq-1: Restart Code Foundry; thread s-1 is woken with the result"},
		{request.Pending, "allow", "not done: what rq-1 asks about has changed since you were asked, so it asks again: Restart Code Foundry? The unsaved text of ~/b.go is lost."},
		{request.Over, "deny", "denied rq-1: Restart Code Foundry; thread s-1 is told"},
	} {
		reg := command.NewRegistry()
		if err := command.RegisterRequest(reg, &requests{answered: request.Request{ID: "rq-1", Ask: ask, State: tc.state}}); err != nil {
			t.Fatal(err)
		}
		res, err := reg.Invoke(t.Context(), command.Context{Origin: command.OriginCLI}, "request.answer", map[string]string{"id": "rq-1", "decision": tc.decision})
		if err != nil || res.Message != tc.want {
			t.Errorf("%v %s: %q, %v", tc.state, tc.decision, res.Message, err)
		}
	}
}
