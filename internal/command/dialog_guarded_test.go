package command_test

import (
	"context"
	"errors"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// guardedEnv is a dialogEnv with test.link, whose dialog is Guarded, as thread.pr.link's and
// pr.task's are: one with kind ask has a field (Typed). runs counts what it ran; a run of kind hold
// says so on held and waits for hold to close.
type guardedEnv struct {
	dialogEnv
	runs       *atomic.Int32
	held, hold chan struct{}
}

func newGuardedEnv(t *testing.T, wait time.Duration) guardedEnv {
	t.Helper()
	env := guardedEnv{dialogEnv: newDialogEnv(t, wait, nil), runs: new(atomic.Int32), held: make(chan struct{}, 1), hold: make(chan struct{})}
	err := env.reg.Register(command.Command{
		Name: "test.link", Title: "Link", Category: "Test", NoPalette: true,
		Dialog: &command.AppDialog{View: "test.link", Name: "the Link dialog", Guarded: true,
			Typed: func(p map[string]string) bool { return p["kind"] == "ask" }},
		Args: []command.ArgSpec{{Name: "kind", Type: command.String}, {Name: "thread", Type: command.String}},
		Run: func(_ context.Context, _ command.Context, a command.Args) (command.Result, error) {
			env.runs.Add(1)
			if a.String("kind") == "hold" {
				env.held <- struct{}{}
				<-env.hold
			}
			return command.Result{Message: "linked"}, nil
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	return env
}

// page is a page's call of test.link with ask, which goes when gone closes and is the same while
// still says so; done has its answer once it ends.
func (env guardedEnv) page(t *testing.T, kind string, gone chan struct{}, still func() error) (shown shownView, done chan error) {
	t.Helper()
	ctx := command.WithDialogCaller(t.Context(), command.DialogCaller{Name: `Page "a.html"`, Gone: gone, Still: still})
	done = make(chan error, 1)
	go func() {
		_, err := env.reg.Invoke(ctx, pageClick, "test.link", map[string]string{"kind": kind}, command.Ask())
		done <- err
	}()
	return <-env.shown, done
}

// save is the window's run of test.link from the dialog shown.
func (env guardedEnv) save(shown shownView) error {
	_, err := env.reg.Invoke(context.Background(), theWindow, "test.link",
		map[string]string{"kind": shown.params["kind"], "thread": "s-c", "dialog": shown.params["id"], "window": shown.params["window"]})
	return err
}

// closes are the dialog.close ShowViews that the window has had since.
func (env guardedEnv) closes() (n int) {
	for len(env.shown) > 0 {
		if (<-env.shown).name == command.ViewDialogClose {
			n++
		}
	}
	return n
}

func refusedForItsPage(err error) bool {
	return errCode(err) == pageapi.Unavailable && strings.Contains(err.Error(), "the page that asked for the Link dialog has gone or changed")
}

// A Guarded dialog whose page goes ends: its caller hears unavailable, the window's place is free
// for the next ask, and an answer after that runs nothing, a second one neither. The dialog
// closes, unless it has a field, which stays with what the user typed.
func TestAGuardedDialogGoesWithItsPage(t *testing.T) {
	for _, kind := range []string{"link", "ask"} {
		t.Run(kind, func(t *testing.T) {
			env := newGuardedEnv(t, time.Minute)
			gone := make(chan struct{})
			shown, done := env.page(t, kind, gone, func() error { return nil })
			if shown.params["caller"] != `Page "a.html"` {
				t.Errorf("params %v, want the page that asks named", shown.params)
			}
			close(gone)
			if err := <-done; errCode(err) != pageapi.Unavailable {
				t.Fatalf("the page's call: %v, want unavailable", err)
			}
			if _, _, open := env.dialogs.Of(shown.params["id"]); open {
				t.Error("the window's place is still taken")
			}
			if n, want := env.closes(), map[string]int{"link": 1, "ask": 0}[kind]; n != want {
				t.Errorf("%d dialog.close, want %d", n, want)
			}
			for range 2 {
				if err := env.save(shown); !refusedForItsPage(err) {
					t.Fatalf("an answer after the page went: %v, want refused", err)
				}
			}
			if env.runs.Load() != 0 {
				t.Fatalf("ran %d times", env.runs.Load())
			}
		})
	}
}

// At the user's answer the page is checked again (its trust, document and thread, which
// internal/api reads then): one that changed while the dialog was up runs nothing, and its caller
// hears why. The dialog closes, unless it has a field. The same page runs it.
func TestAGuardedDialogChecksItsPageAtTheAnswer(t *testing.T) {
	for _, kind := range []string{"link", "ask"} {
		for why, changed := range map[string]error{"trust taken back": errors.New("not trusted"), "document changed": errors.New("edited"), "thread changed": errors.New("the thread that it acts for changed")} {
			t.Run(kind+": "+why, func(t *testing.T) {
				env := newGuardedEnv(t, time.Minute)
				var now atomic.Pointer[error]
				shown, done := env.page(t, kind, nil, func() error {
					if p := now.Load(); p != nil {
						return *p
					}
					return nil
				})
				now.Store(&changed)
				if err := env.save(shown); !refusedForItsPage(err) || !strings.Contains(err.Error(), changed.Error()) {
					t.Fatalf("the window's run: %v, want refused", err)
				}
				if err := <-done; !refusedForItsPage(err) {
					t.Fatalf("the page's call: %v, want refused", err)
				}
				if n, want := env.closes(), map[string]int{"link": 1, "ask": 0}[kind]; n != want {
					t.Errorf("%d dialog.close, want %d", n, want)
				}
				if err := env.save(shown); !refusedForItsPage(err) || env.runs.Load() != 0 {
					t.Fatalf("again: %v, ran %d", err, env.runs.Load())
				}
			})
		}
	}
	env := newGuardedEnv(t, time.Minute)
	shown, done := env.page(t, "link", nil, func() error { return nil })
	if err := env.save(shown); err != nil {
		t.Fatal(err)
	}
	if err := <-done; err != nil || env.runs.Load() != 1 {
		t.Fatalf("the same page: %v, ran %d", err, env.runs.Load())
	}
}

// A Guarded dialog that its wait ended closes, unless it has a field; an answer to it, or to one
// that a daemon before a restart showed, runs nothing.
func TestAGuardedDialogNobodyWaitsFor(t *testing.T) {
	for _, kind := range []string{"link", "ask"} {
		env := newGuardedEnv(t, 50*time.Millisecond)
		shown, done := env.page(t, kind, nil, func() error { return nil })
		// It is not left open for the user to finish, as another dialog is: it closed, or its answer
		// no longer runs.
		says := map[string]string{"link": "it closed, and nothing ran", "ask": "it stays open with what they typed, and an answer there no longer runs"}[kind]
		if err := <-done; errCode(err) != pageapi.Timeout || !strings.Contains(err.Error(), says) {
			t.Fatalf("%s: %v, want timeout that says %q", kind, err, says)
		}
		if n, want := env.closes(), map[string]int{"link": 1, "ask": 0}[kind]; n != want {
			t.Errorf("%s: %d dialog.close, want %d", kind, n, want)
		}
		if err := env.save(shown); !refusedForItsPage(err) {
			t.Fatalf("%s after the wait: %v, want refused", kind, err)
		}
		restarted := newGuardedEnv(t, time.Minute)
		if err := restarted.save(shown); !refusedForItsPage(err) {
			t.Fatalf("%s after a restart: %v, want refused", kind, err)
		}
		if env.runs.Load()+restarted.runs.Load() != 0 {
			t.Fatalf("%s ran", kind)
		}
	}
}

// A page that goes after the user started its work in the dialog does not stop that work: its call
// hears running, not that nothing ran, the dialog stays until the work is done, and it runs once.
func TestAGuardedDialogsWorkOutlivesItsPage(t *testing.T) {
	env := newGuardedEnv(t, time.Minute)
	gone := make(chan struct{})
	shown, done := env.page(t, "hold", gone, func() error { return nil })
	saved := make(chan error, 1)
	go func() { saved <- env.save(shown) }()
	<-env.held
	close(gone)
	if err := <-done; errCode(err) != pageapi.Running || strings.Contains(err.Error(), "nothing ran") {
		t.Fatalf("the page's call: %v, want running", err)
	}
	if n := env.closes(); n != 0 {
		t.Errorf("%d dialog.close while the work runs, want 0", n)
	}
	close(env.hold)
	if err := <-saved; err != nil {
		t.Fatalf("the window's run: %v", err)
	}
	if env.runs.Load() != 1 {
		t.Fatalf("ran %d times", env.runs.Load())
	}
}
