package pageop_test

import (
	"errors"
	"slices"
	"strings"
	"testing"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/command/commandtest"
	"github.com/alexwaumann/code-foundry/internal/store/composer"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// What composer.stage tells a page that no thread's tab holds, and what it holds for the
// composer: the page's quote and files become the command's arguments. The command's own tests
// have the rest.
func TestComposerStage(t *testing.T) {
	const longest = 16384
	ember := &v1.Thread{Id: "s-e", Kind: v1.ThreadKind_THREAD_KIND_RESIDENT, ResidentName: "ember"}
	for _, tc := range []struct {
		name string
		args map[string]any
		gone bool
		// data is the result, empty for a call refused with code and text. held is the text
		// held for the thread, and files its attachments.
		data  string
		held  string
		files []string
		code  pageapi.ErrorCode
		text  string
	}{
		{name: "in a thread on screen", args: map[string]any{"text": "why?", "thread": "s-1"}, data: `{"shown":true,"threadId":"s-1"}`, held: "why?"},
		{name: "in one on no screen", args: map[string]any{"text": "a", "thread": "s-2"}, data: `{"shown":false,"threadId":"s-2"}`, held: "a"},
		{name: "a quote", args: map[string]any{"text": "why?", "quote": map[string]any{"text": "x := 1\n\ty := 2", "file": "a.go", "lines": "12-13"}, "thread": "s-2"},
			data: `{"shown":false,"threadId":"s-2"}`, held: "a.go:12-13\n> x := 1\n> \ty := 2\nwhy?"},
		{name: "a file named, not quoted", args: map[string]any{"quote": map[string]any{"file": "a.go", "lines": "7"}, "thread": "s-2"},
			data: `{"shown":false,"threadId":"s-2"}`, held: "a.go:7"},
		{name: "files", args: map[string]any{"attachments": []any{"/tmp/a.png", "/tmp/b.pdf"}, "thread": "s-2"},
			data: `{"shown":false,"threadId":"s-2"}`, files: []string{"/staged/tmp/a.png a.png", "/staged/tmp/b.pdf b.pdf"}},
		{name: "the longest text", args: map[string]any{"text": strings.Repeat("é", longest), "thread": "s-1"}, data: `{"shown":true,"threadId":"s-1"}`, held: strings.Repeat("é", longest)},
		{name: "in one that is gone", args: map[string]any{"text": "a", "thread": "s-1"}, gone: true, code: pageapi.NotFound, text: "thread s-1 not found"},
		{name: "in Ember's chat", args: map[string]any{"text": "a", "thread": "s-e"}, code: pageapi.NotFound, text: "Ember's chat, which is for the user and Ember alone"},
		{name: "in none", args: map[string]any{"text": "a"}, code: pageapi.Invalid, text: "needs a thread: pass its id as thread"},
		{name: "blank", args: map[string]any{"text": " \n", "thread": "s-1"}, code: pageapi.Invalid, text: "is empty"},
		{name: "a quote of no file", args: map[string]any{"quote": map[string]any{"text": "x"}, "thread": "s-1"}, code: pageapi.Invalid, text: "file"},
		{name: "lines backwards", args: map[string]any{"quote": map[string]any{"file": "a.go", "lines": "9-3"}, "thread": "s-1"}, code: pageapi.Invalid, text: "the last line comes before the first"},
		{name: "a file on two lines", args: map[string]any{"attachments": []any{"/tmp/a.png\n/tmp/b.png"}, "thread": "s-1"}, code: pageapi.Invalid, text: "one line"},
		{name: "too long", args: map[string]any{"text": strings.Repeat("é", longest+1), "thread": "s-1"}, code: pageapi.Invalid, text: "text"},
		{name: "to send", args: map[string]any{"text": "a", "thread": "s-1", "send": true}, code: pageapi.Invalid, text: "send"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			p := newFilePages(t)
			emit, threads := &commandtest.Emitter{Delivered: 1, OpenWindows: 1}, &commandtest.Thread{Others: []*v1.Thread{ember}}
			if tc.gone {
				threads.Err = connect.NewError(connect.CodeNotFound, errors.New("thread s-1 not found"))
			}
			reg, held := command.NewRegistry(), composer.New()
			deps := command.ComposerDeps{Emitter: emit, Thread: threads, Attachments: threads, Viewed: func(id string) bool { return id == "s-1" }, Held: held}
			if err := command.RegisterComposer(reg, deps); err != nil {
				t.Fatal(err)
			}
			p.m = manager(t, p.d, func(o *plugin.Options) { o.Commands = reg })
			res, code, err := p.does("composer.stage", tc.args)
			if code != tc.code || string(res.Data) != tc.data || err != nil && !strings.Contains(plugin.PageErrorText(err), tc.text) {
				t.Errorf("%s %q %v, want %s %q %q", res.Data, code, err, tc.data, tc.code, tc.text)
			}
			var text string
			var files []string
			for _, id := range []string{"s-1", "s-2"} {
				for _, st := range held.Take(id) {
					text += st.Text
					for _, f := range st.Attachments {
						files = append(files, f.Path+" "+f.Name)
					}
				}
			}
			if text != tc.held || !slices.Equal(files, tc.files) {
				t.Errorf("held %q %q, want %q %q", text, files, tc.held, tc.files)
			}
			// Every window hears of what a thread holds, whether it shows the thread or not:
			// shown in data says whether one does.
			if told := len(emit.Intents()) > 0; told != (tc.data != "") {
				t.Errorf("the windows were told %v, for data %q", told, tc.data)
			}
		})
	}
}
