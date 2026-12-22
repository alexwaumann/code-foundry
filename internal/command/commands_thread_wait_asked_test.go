package command_test

import (
	"context"
	"encoding/json"
	"strings"
	"testing"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/api"
	"github.com/alexwaumann/code-foundry/internal/bus"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/publicrecord"
	"github.com/alexwaumann/code-foundry/internal/store/thread"
	"github.com/alexwaumann/code-foundry/internal/store/thread/threadtest"
)

// askedBackend ends every wait with a worker's question.
type askedBackend struct{ command.ThreadBackend }

func (askedBackend) Wait(context.Context, *connect.Request[v1.WaitThreadRequest]) (*connect.Response[v1.WaitThreadResponse], error) {
	return connect.NewResponse(&v1.WaitThreadResponse{
		Thread: &v1.Thread{Id: "s1", Name: "fix", Status: v1.ThreadStatus_THREAD_STATUS_BUSY},
		Asked:  &v1.ThreadAsk{Id: "s2", Name: "worker", Question: "Which port?", Assuming: "8080"},
	}), nil
}

// A wait that a worker's question ends says so in its --json, in the same fields for
// thread.wait and thread.send --wait: a script otherwise takes the thread for settled.
func TestWaitEndedByAQuestion(t *testing.T) {
	b := bus.New()
	fake := threadtest.New(b)
	fake.Put(thread.Thread{ID: "s1", Name: "fix", State: thread.StateConnected})
	reg := command.NewRegistry()
	if err := command.RegisterThread(reg, askedBackend{api.NewThread(fake, b)}); err != nil {
		t.Fatal(err)
	}
	for name, args := range map[string]map[string]string{
		"thread.wait": {"id": "s1"},
		"thread.send": {"id": "s1", "text": "go on", "wait": "true"},
	} {
		t.Run(name, func(t *testing.T) {
			res, err := reg.Invoke(context.Background(), command.Context{}, name, args)
			if err != nil || !strings.Contains(res.Message, "wait ended early: worker (s2)") {
				t.Fatalf("%q, %v", res.Message, err)
			}
			raw, err := publicrecord.Encode(res.JSON, name)
			if err != nil {
				t.Fatal(err)
			}
			var got struct {
				Item    *struct{ Text string }
				Thread  struct{ ID string }
				Ended   string
				Asked   map[string]string
				Pending []any
			}
			if err := json.Unmarshal(raw, &got); err != nil {
				t.Fatal(err)
			}
			if got.Thread.ID != "s1" || got.Ended != "asked" || got.Asked["threadId"] != "s2" || got.Asked["question"] != "Which port?" ||
				got.Asked["assuming"] != "8080" || got.Pending == nil || (got.Item != nil) != (name == "thread.send") {
				t.Errorf("JSON %s", raw)
			}
		})
	}
}
