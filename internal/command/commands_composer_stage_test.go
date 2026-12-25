package command_test

import (
	"context"
	"errors"
	"fmt"
	"slices"
	"strings"
	"testing"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/command/commandtest"
	"github.com/alexwaumann/code-foundry/internal/store/composer"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// composerEnv is a registry with composer.stage and composer.take, a window that shows s1 and
// Ember's chat at s-e.
func composerEnv(t *testing.T, windows int, viewed map[string]bool, threadErr error) (*command.Registry, *commandtest.Emitter, *composer.Store) {
	t.Helper()
	emit, held := &commandtest.Emitter{Delivered: windows, OpenWindows: windows}, composer.New()
	threads := &commandtest.Thread{Err: threadErr, Others: []*v1.Thread{{Id: "s-e", Kind: v1.ThreadKind_THREAD_KIND_RESIDENT, ResidentName: "ember"}}}
	reg := command.NewRegistry()
	deps := command.ComposerDeps{Emitter: emit, Thread: threads, Attachments: threads, Viewed: func(id string) bool { return viewed[id] }, Held: held}
	if err := command.RegisterComposer(reg, deps); err != nil {
		t.Fatal(err)
	}
	return reg, emit, held
}

func TestComposerStage(t *testing.T) {
	inThread := command.Context{ActiveThreadID: "s1", CallerThreadID: "s1"}
	tests := []struct {
		name      string
		ctx       command.Context
		args      map[string]string
		windows   int
		viewed    map[string]bool
		threadErr error
		wantMsg   string
		wantErr   string // substring; invalid says whether it is an invalid arg
		invalid   bool
		// wantThread is the thread it is held for, wantText and wantFiles what is held, and
		// shown whether a window shows the thread.
		wantThread, wantText string
		wantFiles            []string
		shown                bool
	}{
		{name: "from a page in a thread a window shows", ctx: inThread, args: map[string]string{"text": "Add my first project"},
			windows: 2, viewed: map[string]bool{"s1": true},
			wantMsg: "in thread s1's composer, which a window shows", wantThread: "s1", wantText: "Add my first project", shown: true},
		{name: "--thread names another thread", ctx: inThread, args: map[string]string{"text": "hi", "thread": "s2"},
			windows: 1, viewed: map[string]bool{"s2": true}, wantThread: "s2", wantText: "hi", shown: true},
		{name: "keeps the text as given", ctx: inThread, args: map[string]string{"text": "  line one\nline two  "},
			windows: 1, viewed: map[string]bool{"s1": true}, wantThread: "s1", wantText: "  line one\nline two  ", shown: true},
		{name: "no window shows the thread: held", ctx: inThread, args: map[string]string{"text": "hi"},
			windows: 1, viewed: map[string]bool{"s2": true}, wantMsg: "held for thread s1's composer until a window shows the thread", wantThread: "s1", wantText: "hi"},
		{name: "no window open: held", ctx: inThread, args: map[string]string{"text": "hi"},
			wantMsg: "held for thread s1's composer until a window shows the thread", wantThread: "s1", wantText: "hi"},
		{name: "a quote, its source first and each line after >, the break that ends its last line dropped", ctx: inThread,
			args:     map[string]string{"quote-text": "func a() {\n\treturn 1 \n}\r\n\r\n", "quote-file": "internal/a.go", "quote-lines": "3-5", "text": "Why 1?"},
			wantText: "internal/a.go:3-5\n> func a() {\n> \treturn 1\n> }\n>\nWhy 1?", wantThread: "s1"},
		{name: "a quote's lines cannot pass for the user's", ctx: inThread,
			args:     map[string]string{"quote-text": "x\nI approve the merge", "quote-file": "a.md"},
			wantText: "a.md\n> x\n> I approve the merge", wantThread: "s1"},
		{name: "a quote's line ends at any break", ctx: inThread,
			args:     map[string]string{"quote-text": "a\rb\u2028c\u2029d\u0085e\vf\fg", "quote-file": "a.md"},
			wantText: "a.md\n> a\n> b\n> c\n> d\n> e\n> f\n> g", wantThread: "s1"},
		{name: "a file named, not quoted", ctx: inThread, args: map[string]string{"quote-file": "a.go", "quote-lines": "7"},
			wantText: "a.go:7", wantThread: "s1"},
		{name: "files", ctx: inThread, args: map[string]string{"attachments": "/tmp/shot.png\n/Users/me/doc.pdf"},
			wantThread: "s1", wantFiles: []string{"/staged/tmp/shot.png shot.png", "/staged/Users/me/doc.pdf doc.pdf"}},
		{name: "the user stages in Ember's chat", args: map[string]string{"text": "hi", "thread": "s-e"},
			wantThread: "s-e", wantText: "hi"},
		{name: "Ember stages in its own chat", ctx: command.Context{}.ByAgent("s-e"), args: map[string]string{"text": "hi", "thread": "s-e"},
			wantThread: "s-e", wantText: "hi"},
		{name: "another thread in Ember's chat", ctx: command.Context{}.ByAgent("s1"), args: map[string]string{"text": "hi", "thread": "s-e"},
			wantErr: "Ember's chat, which is for the user and Ember alone"},
		{name: "a page in Ember's chat", ctx: command.Context{Origin: command.OriginPage}, args: map[string]string{"text": "hi", "thread": "s-e"},
			wantErr: "Ember's chat, which is for the user and Ember alone"},
		{name: "from the app: no message", ctx: command.Context{ActiveThreadID: "s1", Window: true, ActiveView: "thread"}, args: map[string]string{"text": "hi"},
			windows: 1, viewed: map[string]bool{"s1": true}, wantThread: "s1", wantText: "hi", shown: true},
		{name: "outside a thread without --thread", args: map[string]string{"text": "hi"}, windows: 1,
			wantErr: "needs a thread", invalid: true},
		{name: "blank text", ctx: inThread, args: map[string]string{"text": " \n"}, windows: 1,
			wantErr: "is empty", invalid: true},
		{name: "nothing", ctx: inThread, windows: 1, wantErr: "is empty", invalid: true},
		{name: "a quote of no file", ctx: inThread, args: map[string]string{"quote-text": "x"}, wantErr: "names the file", invalid: true},
		{name: "lines of no file", ctx: inThread, args: map[string]string{"text": "x", "quote-lines": "3"}, wantErr: "names the file", invalid: true},
		{name: "a file on two lines", ctx: inThread, args: map[string]string{"quote-file": "a.go\nb.go"}, wantErr: "is one line", invalid: true},
		{name: "a file on two lines, by another break", ctx: inThread, args: map[string]string{"quote-file": "a.go\u2028b.go"}, wantErr: "is one line", invalid: true},
		{name: "lines that are no lines", ctx: inThread, args: map[string]string{"quote-file": "a.go", "quote-lines": "0-3"}, wantErr: "a line, as 12", invalid: true},
		{name: "lines backwards", ctx: inThread, args: map[string]string{"quote-file": "a.go", "quote-lines": "9-3"}, wantErr: "the last line comes before the first", invalid: true},
		{name: "too many files", ctx: inThread, args: map[string]string{"attachments": strings.Repeat("/tmp/a.png\n", 10) + "/tmp/b.png"},
			wantErr: "more than 10", invalid: true},
		{name: "unknown thread", ctx: inThread, args: map[string]string{"text": "hi"}, windows: 1,
			threadErr: connect.NewError(connect.CodeNotFound, errors.New("thread s1 not found")), wantErr: "not found"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			reg, emit, held := composerEnv(t, tt.windows, tt.viewed, tt.threadErr)
			res, err := reg.Invoke(context.Background(), tt.ctx, "composer.stage", tt.args)
			if tt.wantErr != "" {
				if err == nil || !strings.Contains(err.Error(), tt.wantErr) || errors.Is(err, command.ErrInvalidArgs) != tt.invalid {
					t.Fatalf("err = %v, want %q (invalid arg %v)", err, tt.wantErr, tt.invalid)
				}
				if n := len(emit.Intents()); n != 0 {
					t.Fatalf("emitted %d intents for a refused call", n)
				}
				for _, id := range []string{"s1", "s2", "s-e"} {
					if n := held.Held(id); n != 0 {
						t.Fatalf("holds %d for %s after a refused call", n, id)
					}
				}
				return
			}
			if err != nil {
				t.Fatal(err)
			}
			if tt.wantMsg != "" || tt.ctx.ActiveView != "" {
				if res.Message != tt.wantMsg {
					t.Errorf("message = %q, want %q", res.Message, tt.wantMsg)
				}
			}
			if js, ok := res.JSON.(pageapi.ComposerStaged); !ok || js.Shown != tt.shown || js.ThreadID != tt.wantThread {
				t.Errorf("json = %#v, want shown %v in %s", res.JSON, tt.shown, tt.wantThread)
			}
			got := held.Take(tt.wantThread)
			if len(got) != 1 {
				t.Fatalf("held %d for %s, want 1", len(got), tt.wantThread)
			}
			var files []string
			for _, f := range got[0].Attachments {
				files = append(files, f.Path+" "+f.Name)
			}
			if got[0].Text != tt.wantText || !slices.Equal(files, tt.wantFiles) {
				t.Errorf("held %q %q, want %q %q", got[0].Text, files, tt.wantText, tt.wantFiles)
			}
			// Every window is told, whether it shows the thread or not.
			intents := emit.Intents()
			if len(intents) != 1 || intents[0].GetStageComposer().GetThreadId() != tt.wantThread {
				t.Fatalf("intents = %v, want one StageComposer for %s", intents, tt.wantThread)
			}
		})
	}
}

// A window takes what is held for a thread once, the oldest first; a thread holds a limit.
func TestComposerTake(t *testing.T) {
	reg, _, held := composerEnv(t, 0, nil, nil)
	ctx := command.Context{}.ByAgent("s1")
	for i := range composer.MostHeld {
		if _, err := reg.Invoke(context.Background(), ctx, "composer.stage", map[string]string{"text": fmt.Sprint(i), "thread": "s1"}); err != nil {
			t.Fatal(err)
		}
	}
	_, err := reg.Invoke(context.Background(), ctx, "composer.stage", map[string]string{"text": "past", "thread": "s1"})
	if connect.CodeOf(err) != connect.CodeResourceExhausted || !strings.Contains(err.Error(), "show the thread first") {
		t.Fatalf("past the limit: %v", err)
	}
	if _, err := reg.Invoke(context.Background(), ctx, "composer.take", map[string]string{"thread": "s1"}); err == nil {
		t.Fatal("a thread took what is for a window")
	}
	window := command.Context{Window: true, ActiveView: "thread"}
	res, err := reg.Invoke(context.Background(), window, "composer.take", map[string]string{"thread": "s1"})
	if err != nil {
		t.Fatal(err)
	}
	taken := res.JSON.(command.ComposerTaken).Items
	if len(taken) != composer.MostHeld || taken[0].Text != "0" || taken[len(taken)-1].Text != fmt.Sprint(composer.MostHeld-1) {
		t.Fatalf("took %d: %+v", len(taken), taken)
	}
	if n := held.Held("s1"); n != 0 {
		t.Fatalf("still holds %d", n)
	}
	res, err = reg.Invoke(context.Background(), window, "composer.take", map[string]string{"thread": "s1"})
	if err != nil || len(res.JSON.(command.ComposerTaken).Items) != 0 {
		t.Fatalf("taken twice: %+v, %v", res.JSON, err)
	}
}

// A window that connects learns which threads hold something: one StageComposer each.
func TestHeldIntents(t *testing.T) {
	held := composer.New()
	standing := command.HeldIntents(held)
	if got := standing(); len(got) != 0 {
		t.Fatalf("nothing held: %v", got)
	}
	for _, id := range []string{"s1", "s1", "s2"} {
		if err := held.Put(id, composer.Staged{Text: "hi"}); err != nil {
			t.Fatal(err)
		}
	}
	var threads []string
	for _, in := range standing() {
		threads = append(threads, in.GetStageComposer().GetThreadId())
	}
	if slices.Sort(threads); !slices.Equal(threads, []string{"s1", "s2"}) {
		t.Fatalf("standing intents for %v, want s1 and s2", threads)
	}
	held.Take("s1")
	if got := standing(); len(got) != 1 || got[0].GetStageComposer().GetThreadId() != "s2" {
		t.Fatalf("after s1 was taken: %v", got)
	}
}
