package plugin_test

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"strings"
	"testing"

	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/pluginsdk"
)

// The "oldnames" helper plugin speaks the protocol by hand with the names of an earlier one:
// once started it sets a fact for threadId and creates a thread in projectId, and writes what
// the host answered to stderr.
var _ = func() bool {
	extraHelpers["oldnames"] = func() int {
		var c *pluginsdk.Conn
		c = pluginsdk.NewConn(os.Stdin, os.Stdout, pluginsdk.ConnOptions{
			Handle: func(context.Context, string, json.RawMessage) (any, error) {
				return pluginsdk.InitializeResult{Protocol: pluginsdk.ProtocolVersion}, nil
			},
			Notify: func(ctx context.Context, method string, _ json.RawMessage) {
				if method != pluginsdk.MethodInitialized {
					return
				}
				_ = c.Notify(pluginsdk.MethodContextSet, map[string]any{"key": "phase", "value": "deploying", "threadId": "s-1"})
				err := c.Call(ctx, pluginsdk.MethodThreadCreate, map[string]any{"title": "Fix", "projectId": "p-1"}, nil)
				fmt.Fprintf(os.Stderr, "thread/create: code %d: %v\n", pluginsdk.ErrorCode(err), err)
			},
		})
		<-c.Done()
		return 0
	}
	return true
}()

// What a plugin sends with a name that the protocol does not have is refused, never read as a
// name left out: a request is answered with invalid params, a notification is dropped and the
// log says why.
func TestOldParamNamesRefused(t *testing.T) {
	e := newEnv(t, nil)
	e.install(e.opts.Dir, "old", "oldnames", pluginsdk.Manifest{
		Name: "old", Version: "0.1.0", Protocol: pluginsdk.ProtocolVersion, Exec: []string{"bin/plugin"},
	})
	m := e.start()
	if _, err := m.Enable(context.Background(), "old", true); err != nil {
		t.Fatal(err)
	}
	e.waitState("old", plugin.StateRunning)
	e.eventually("both answers in the log", func() bool { return strings.Contains(e.logText("old"), "thread/create: code") })
	log := e.logText("old")
	for _, want := range []string{
		`host warn dropped: context/set has no field "threadId" in protocol 2`,
		fmt.Sprintf(`thread/create: code %d: thread/create has no field "projectId" in protocol 2`, pluginsdk.CodeInvalidParams),
	} {
		if !strings.Contains(log, want) {
			t.Errorf("no %q in the log:\n%s", want, log)
		}
	}
}
