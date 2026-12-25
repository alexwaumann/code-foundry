package command_test

import (
	"context"
	"testing"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/command/commandtest"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// thread.new --key sends the key; a reused thread prints so, focuses nothing and
// answers the thread as JSON, as the first time.
func TestThreadNewRequestID(t *testing.T) {
	for _, reused := range []bool{false, true} {
		reg, b, e := newLifecycleRegistry(t)
		b.Reused = reused
		res, err := reg.Invoke(context.Background(), command.Context{}, "thread.new",
			map[string]string{"project": "r1", "key": "k1", "name": "fix"})
		if err != nil {
			t.Fatal(err)
		}
		reqs := b.Requests()
		want := command.CreateThreadParams{ProjectID: "r1", Name: "fix", RequestID: "k1", PermissionMode: v1.PermissionMode_PERMISSION_MODE_AUTO}
		if len(reqs) != 1 || !commandtest.Equal(reqs[0], want) {
			t.Errorf("requests = %v", reqs)
		}
		wantMsg, wantIntents := "created thread fix (s1) in ", 1
		if reused {
			wantMsg, wantIntents = "thread fix (s1) in  was created earlier for request id k1; nothing new started", 0
		}
		if res.Message != wantMsg || len(e.Intents()) != wantIntents {
			t.Errorf("reused %v: message %q, %d intents", reused, res.Message, len(e.Intents()))
		}
		if made, ok := res.JSON.(pageapi.ThreadCreated); !ok || made.Thread.ID != "s1" || made.Reused != reused {
			t.Errorf("JSON = %v", res.JSON)
		}
	}
}
