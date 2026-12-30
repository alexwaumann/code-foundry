package command_test

import (
	"context"
	"errors"
	"slices"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// guardedEnv is a dialogEnv with test.link, whose dialog is Guarded, as thread.pr.link's and
// pr.task's are. runs counts what it ran; a run of kind hold says so on held and waits for hold to
// close.
type guardedEnv struct {
	dialogEnv
	runs       *atomic.Int32
	held, hold chan struct{}
}

func newGuardedEnv(t *testing.T) guardedEnv {
	t.Helper()
	env := guardedEnv{dialogEnv: newDialogEnv(t, nil), runs: new(atomic.Int32), held: make(chan struct{}, 1), hold: make(chan struct{})}
	err := env.reg.Register(command.Command{
		Name: "test.link", Title: "Link", Category: "Test", NoPalette: true,
		Dialog: &command.AppDialog{View: "test.link", Name: "the Link dialog", Guarded: true},
		Args:   []command.ArgSpec{{Name: "kind", Type: command.String}, {Name: "thread", Type: command.String}},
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
	ctx := command.WithDialogCaller(t.Context(), command.DialogCaller{Name: `Page "a.html"`, Page: "a.html", Gone: gone, Still: still})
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

// closes are what the dialog.close ShowViews that the window has had since said to the user.
func (env guardedEnv) closes() (said []string) {
	for len(env.shown) > 0 {
		if v := <-env.shown; v.name == command.ViewDialogClose {
			said = append(said, v.params["said"])
		}
	}
	return said
}

func refusedForItsPage(err error) bool {
	return errCode(err) == pageapi.Unavailable && strings.Contains(err.Error(), "the page that asked for the Link dialog has gone or changed")
}

// A Guarded dialog whose page goes ends: its caller hears unavailable, the window's place is free
// for the next ask, the dialog closes with a word to the user, and an answer after that runs
// nothing, a second one neither.
func TestAGuardedDialogGoesWithItsPage(t *testing.T) {
	env := newGuardedEnv(t)
	gone := make(chan struct{})
	shown, done := env.page(t, "link", gone, func() error { return nil })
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
	if said := env.closes(); !slices.Equal(said, []string{"a.html closed, so its question closed."}) {
		t.Errorf("dialog.close said %q", said)
	}
	for range 2 {
		if err := env.save(shown); !refusedForItsPage(err) {
			t.Fatalf("an answer after the page went: %v, want refused", err)
		}
	}
	if env.runs.Load() != 0 {
		t.Fatalf("ran %d times", env.runs.Load())
	}
}

// At the user's answer the page is checked again (its trust, document and thread, which
// internal/api reads then), however long after they answer: one that changed while the dialog was
// up runs nothing, and its caller hears why. The dialog closes with a word to the user. The same
// page runs it.
func TestAGuardedDialogChecksItsPageAtTheAnswer(t *testing.T) {
	for why, changed := range map[string]error{"trust taken back": errors.New("not trusted"), "document changed": errors.New("edited"), "thread changed": errors.New("the thread that it acts for changed")} {
		t.Run(why, func(t *testing.T) {
			env := newGuardedEnv(t)
			var now atomic.Pointer[error]
			shown, done := env.page(t, "link", nil, func() error {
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
			if said := env.closes(); !slices.Equal(said, []string{"a.html changed, so its question closed."}) {
				t.Errorf("dialog.close said %q", said)
			}
			if err := env.save(shown); !refusedForItsPage(err) || env.runs.Load() != 0 {
				t.Fatalf("again: %v, ran %d", err, env.runs.Load())
			}
		})
	}
	env := newGuardedEnv(t)
	shown, done := env.page(t, "link", nil, func() error { return nil })
	if err := env.save(shown); err != nil {
		t.Fatal(err)
	}
	if err := <-done; err != nil || env.runs.Load() != 1 {
		t.Fatalf("the same page: %v, ran %d", err, env.runs.Load())
	}
}

// An answer to a Guarded dialog that a daemon before a restart showed runs nothing: its page may
// have gone.
func TestAGuardedDialogNobodyWaitsFor(t *testing.T) {
	env := newGuardedEnv(t)
	shown, _ := env.page(t, "link", nil, func() error { return nil })
	restarted := newGuardedEnv(t)
	if err := restarted.save(shown); !refusedForItsPage(err) {
		t.Fatalf("after a restart: %v, want refused", err)
	}
	if env.runs.Load()+restarted.runs.Load() != 0 {
		t.Fatal("ran")
	}
}

// A page that goes after the user started its work in the dialog does not stop that work: its call
// hears running, not that nothing ran, the dialog stays until the work is done, and it runs once.
func TestAGuardedDialogsWorkOutlivesItsPage(t *testing.T) {
	env := newGuardedEnv(t)
	gone := make(chan struct{})
	shown, done := env.page(t, "hold", gone, func() error { return nil })
	saved := make(chan error, 1)
	go func() { saved <- env.save(shown) }()
	<-env.held
	close(gone)
	if err := <-done; errCode(err) != pageapi.Running || strings.Contains(err.Error(), "nothing ran") {
		t.Fatalf("the page's call: %v, want running", err)
	}
	if said := env.closes(); len(said) != 0 {
		t.Errorf("dialog.close %q while the work runs, want none", said)
	}
	close(env.hold)
	if err := <-saved; err != nil {
		t.Fatalf("the window's run: %v", err)
	}
	if env.runs.Load() != 1 {
		t.Fatalf("ran %d times", env.runs.Load())
	}
}
