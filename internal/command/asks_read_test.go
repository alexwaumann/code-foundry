package command_test

import (
	"context"
	"encoding/json"
	"strings"
	"testing"

	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/store/request"
)

// reads is a data backend that counts its reads.
type reads struct{ n int }

func (b *reads) ReadData(context.Context, command.DataRequest) (json.RawMessage, error) {
	b.n++
	return json.RawMessage(`{"text":""}`), nil
}

// A sandboxed thread that reads a terminal other than its own command's asks the user, by
// data.read, and nothing is read before the yes. The queue says which terminals those are.
func TestTerminalReadAsks(t *testing.T) {
	read := &request.Ask{Action: request.ReadAction, Title: "Let this thread read your terminal?", Summary: "Read the terminal zsh", Allow: "Allow once", Deny: "Deny", InThread: true}
	for _, tt := range []struct {
		name, thread, resource string
		read                   *request.Ask // the queue's question
		asked                  bool
	}{
		{"the user's terminal", "s-1", "terminal.text", read, true},
		{"one it reads freely", "s-1", "terminal.text", nil, false},
		{"another resource", "s-1", "terminal.list", read, false},
		{"a thread in no sandbox", "s-free", "terminal.text", read, false},
	} {
		t.Run(tt.name, func(t *testing.T) {
			f := newAskingFixture(t)
			f.queue.read = tt.read
			b := &reads{}
			if err := command.RegisterData(f.reg, b); err != nil {
				t.Fatal(err)
			}
			res, err := f.reg.Invoke(t.Context(), byThread(tt.thread), "data.read",
				map[string]string{"resource": tt.resource, "args": `{"terminal":"t-shell"}`, "reason": "to see why it failed"})
			if err != nil {
				t.Fatal(err)
			}
			a := f.queue.take()
			if !tt.asked {
				if a != nil || b.n != 1 {
					t.Errorf("asked %+v, %d reads", a, b.n)
				}
				return
			}
			if a == nil || b.n != 0 {
				t.Fatalf("asked %+v, %d reads", a, b.n)
			}
			if a.Action != request.ReadAction || a.Read == nil || a.Read.Terminal != "t-shell" || a.Thread != tt.thread || a.Reason != "to see why it failed" {
				t.Errorf("asked %+v", a)
			}
			if !strings.Contains(res.Message, "woken with the text if the user allows it") {
				t.Errorf("it is told %q", res.Message)
			}
		})
	}
}

// A page that reads the user's terminal by data.read asks in the app's dialog, which names the
// terminal and says that a page asks.
func TestTerminalReadAsksForAPage(t *testing.T) {
	f := newAskingFixture(t)
	f.queue.read = &request.Ask{Action: request.ReadAction, Title: "Let this thread read your terminal?", Summary: "Read the terminal zsh in ~/x", Note: "It gets the text once: 3 lines.", Allow: "Allow once", Deny: "Deny", InThread: true}
	b := &reads{}
	if err := command.RegisterData(f.reg, b); err != nil {
		t.Fatal(err)
	}
	page := command.Context{ActiveThreadID: "s-1", Window: true, Origin: command.OriginPage}
	_, err := f.reg.Invoke(t.Context(), page, "data.read", map[string]string{"resource": "terminal.text", "args": `{"terminal":"t-shell"}`})
	ce := asked(err)
	if ce == nil || b.n != 0 {
		t.Fatalf("err %v, %d reads", err, b.n)
	}
	if ce.Title != "Let this page read your terminal?" || ce.Message != "Read the terminal zsh in ~/x.\n\nIt gets the text once: 3 lines." || ce.Label != "Allow once" {
		t.Errorf("dialog %+v", ce)
	}
}
