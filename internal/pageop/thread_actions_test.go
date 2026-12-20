package pageop_test

import (
	"errors"
	"strings"
	"testing"

	"connectrpc.com/connect"

	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/command/commandtest"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// What composer.stage tells a page that no thread's tab holds. The command's own tests have
// the rest.
func TestComposerStage(t *testing.T) {
	const longest = 16384
	for _, tc := range []struct {
		name string
		args map[string]any
		gone bool
		// data is the result, empty for a call refused with code and text. sent is the text that
		// the windows got.
		data string
		sent string
		code pageapi.ErrorCode
		text string
	}{
		{name: "in a thread on screen", args: map[string]any{"text": "a.go:12-18\n> x", "thread": "s-1"}, data: `{"staged":true,"threadId":"s-1"}`, sent: "a.go:12-18\n> x"},
		{name: "in one on no screen", args: map[string]any{"text": "a", "thread": "s-2"}, data: `{"staged":false,"threadId":"s-2"}`},
		{name: "the longest text", args: map[string]any{"text": strings.Repeat("é", longest), "thread": "s-1"}, data: `{"staged":true,"threadId":"s-1"}`, sent: strings.Repeat("é", longest)},
		{name: "in one that is gone", args: map[string]any{"text": "a", "thread": "s-1"}, gone: true, code: pageapi.NotFound, text: "thread s-1 not found"},
		{name: "in none", args: map[string]any{"text": "a"}, code: pageapi.Invalid, text: "needs a thread: pass its id as thread"},
		{name: "blank", args: map[string]any{"text": " \n", "thread": "s-1"}, code: pageapi.Invalid, text: "is empty"},
		{name: "too long", args: map[string]any{"text": strings.Repeat("é", longest+1), "thread": "s-1"}, code: pageapi.Invalid, text: "text"},
		{name: "to send", args: map[string]any{"text": "a", "thread": "s-1", "send": true}, code: pageapi.Invalid, text: "send"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			p := newFilePages(t)
			emit, threads := &commandtest.Emitter{Delivered: 1, OpenWindows: 1}, &commandtest.Thread{}
			if tc.gone {
				threads.Err = connect.NewError(connect.CodeNotFound, errors.New("thread s-1 not found"))
			}
			reg := command.NewRegistry()
			if err := command.RegisterView(reg, command.ViewDeps{Emitter: emit, Thread: threads, Viewed: func(id string) bool { return id == "s-1" }}); err != nil {
				t.Fatal(err)
			}
			p.m = manager(t, p.d, func(o *plugin.Options) { o.Commands = reg })
			res, code, err := p.does("composer.stage", tc.args)
			if code != tc.code || string(res.Data) != tc.data || err != nil && !strings.Contains(plugin.PageErrorText(err), tc.text) {
				t.Errorf("%s %q %v, want %s %q %q", res.Data, code, err, tc.data, tc.code, tc.text)
			}
			var sent string
			for _, i := range emit.Intents() {
				sent += i.GetStageComposer().GetText()
			}
			if sent != tc.sent {
				t.Errorf("the windows got %q, want %q", sent, tc.sent)
			}
		})
	}
}
