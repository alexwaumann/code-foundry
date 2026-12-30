package api

import (
	"cmp"
	"context"
	"maps"
	"os"
	"strings"
	"sync"
	"sync/atomic"
	"testing"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/store/page"
	"github.com/alexwaumann/code-foundry/internal/windowdialog"
)

// oneWindow is the app's one window, in front, which hears each ShowView.
type oneWindow struct{ shown chan map[string]string }

func (oneWindow) Front() []string { return []string{"w1"} }
func (oneWindow) Kept() []string  { return []string{"w1"} }
func (w oneWindow) Emit(i *v1.UiIntent) int {
	if v := i.GetShowView(); v != nil {
		p := maps.Clone(v.GetParams())
		p["view"] = v.GetName()
		w.shown <- p
	}
	return 1
}
func (oneWindow) Windows() int { return 1 }

// An HTML page's ask of the Link to thread dialog is checked again at the user's answer, against
// the page as it is then: one whose trust was taken back, whose document changed, or that acts for
// another thread since runs nothing. The same page runs it.
func TestAPagesThreadDialogChecksThePageAtTheAnswer(t *testing.T) {
	for _, change := range []string{"", "trust taken back", "document changed", "thread changed"} {
		t.Run(cmp.Or(change, "the same page"), func(t *testing.T) {
			e := newPageEnv(t)
			const html = "<!-- cf:artifact v1 -->links"
			art := e.artifact(t, "links.html", html)
			if err := e.store.Record(t.Context(), "t-1", art.Path, page.Shown); err != nil {
				t.Fatal(err)
			}
			var live atomic.Bool
			live.Store(true)
			var runs atomic.Int32
			reg := command.NewRegistry()
			if err := reg.Register(command.Command{Name: "thread.pr.link", Title: "Link", Category: "Test",
				Dialog: &command.AppDialog{View: "thread.pr.link", Name: "the Link to thread dialog", Guarded: true},
				Args:   []command.ArgSpec{{Name: "repo", Type: command.String}, {Name: "number", Type: command.Int}, {Name: "thread", Type: command.String}},
				Run: func(context.Context, command.Context, command.Args) (command.Result, error) {
					runs.Add(1)
					return command.Result{Message: "linked"}, nil
				}}); err != nil {
				t.Fatal(err)
			}
			window := oneWindow{shown: make(chan map[string]string, 8)}
			reg.SetDialogs(command.AppDialogs{Emitter: window, Waits: windowdialog.New[command.DialogAnswer](window, command.DialogWords)})
			p := newActingPages(t, e, reg, func(_ context.Context, id string) bool { return id == "t-1" && live.Load() })

			var mu sync.Mutex
			var asked error
			done := make(chan struct{})
			go func() {
				defer close(done)
				_, err := p.client.Invoke(t.Context(), connect.NewRequest(&v1.InvokeCommandRequest{Name: "thread.pr.link", Page: artifactRef(art),
					ArgsJson: `{"repo":"o/r","number":7}`, Gesture: true, Ask: true, Context: &v1.UiContext{ActiveThreadId: "t-1"}}))
				mu.Lock()
				asked = err
				mu.Unlock()
			}()
			shown := <-window.shown
			if shown["view"] != "thread.pr.link" || shown["caller"] != `Page "links.html"` {
				t.Fatalf("shown %v", shown)
			}
			switch change {
			case "trust taken back":
				e.trust(t, art.Path, false)
			case "document changed":
				if err := os.WriteFile(art.Path, []byte(html+"!"), 0o600); err != nil {
					t.Fatal(err)
				}
			case "thread changed":
				live.Store(false)
			}
			_, err := reg.Invoke(t.Context(), command.Context{Window: true, ActiveView: "pullrequest"}, "thread.pr.link",
				map[string]string{"repo": "o/r", "number": "7", "thread": "s-c", "dialog": shown["id"], "window": shown["window"]})
			if change == "" && err != nil {
				t.Fatalf("the window's run: %v", err)
			}
			<-done
			mu.Lock()
			defer mu.Unlock()
			if change == "" {
				if err != nil || asked != nil || runs.Load() != 1 {
					t.Fatalf("the window's run: %v, the page's call: %v, ran %d", err, asked, runs.Load())
				}
				return
			}
			if err == nil || !strings.Contains(err.Error(), "the page that asked for the Link to thread dialog has gone or changed") || asked == nil || runs.Load() != 0 {
				t.Fatalf("the window's run: %v, the page's call: %v, ran %d", err, asked, runs.Load())
			}
		})
	}
}
