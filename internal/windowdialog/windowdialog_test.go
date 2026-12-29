package windowdialog

import (
	"context"
	"errors"
	"sync"
	"testing"
	"time"
)

type windows struct {
	mu    sync.Mutex
	front []string
}

func (w *windows) Front() []string {
	w.mu.Lock()
	defer w.mu.Unlock()
	return append([]string(nil), w.front...)
}

func (w *windows) set(ids ...string) {
	w.mu.Lock()
	defer w.mu.Unlock()
	w.front = ids
}

// shown is what Ask told the window: the dialog's id and the window.
type shown struct{ id, window string }

// saving is the Words of a save dialog, whose answer is a path.
var saving = Words{
	NoWindow: "no app window is open to show the save dialog", Busy: "the window in front shows a save dialog already",
	Gone: "the window closed before a place was picked", Timeout: "no place was picked in time", NotAsked: "no save dialog waits for that answer",
}

func newDialogs(w Windows, wait time.Duration) *Dialogs[string] { return New[string](w, wait, saving) }

type answer = Answer[string]

type result struct {
	ans answer
	err error
}

func ask(t *testing.T, d *Dialogs[string], ctx context.Context) (<-chan shown, <-chan result) {
	t.Helper()
	told := make(chan shown, 1)
	done := make(chan result, 1)
	go func() {
		ans, err := d.Ask(ctx, func(id, window string) { told <- shown{id, window} })
		done <- result{ans, err}
	}()
	return told, done
}

func TestTheWindowInFrontAnswers(t *testing.T) {
	w := &windows{front: []string{"front", "back"}}
	d := newDialogs(w, time.Minute)
	told, done := ask(t, d, t.Context())
	s := <-told
	if s.window != "front" || s.id == "" {
		t.Fatalf("shown %+v, want the window in front", s)
	}
	if err := d.Answered(s.id, "back", answer{Value: "/elsewhere"}); !errors.Is(err, ErrNotAsked) {
		t.Fatalf("another window's answer: %v, want ErrNotAsked", err)
	}
	if err := d.Answered(s.id, "front", answer{Value: "/Users/u/notes.md"}); err != nil {
		t.Fatal(err)
	}
	r := <-done
	if r.err != nil || r.ans.Value != "/Users/u/notes.md" {
		t.Fatalf("Ask = %+v, %v", r.ans, r.err)
	}
	if err := d.Answered(s.id, "front", answer{Cancelled: true}); !errors.Is(err, ErrNotAsked) {
		t.Fatalf("a second answer: %v, want ErrNotAsked", err)
	}
}

func TestNoDialogIsShown(t *testing.T) {
	d := newDialogs(&windows{}, time.Minute)
	if _, err := d.Ask(t.Context(), func(string, string) { t.Fatal("shown with no window") }); !errors.Is(err, ErrNoWindow) {
		t.Fatalf("no window: %v", err)
	}

	w := &windows{front: []string{"w"}}
	d = newDialogs(w, time.Minute)
	told, done := ask(t, d, t.Context())
	s := <-told
	if _, err := d.Ask(t.Context(), func(string, string) { t.Fatal("a second dialog shown") }); !errors.Is(err, ErrBusy) {
		t.Fatalf("a second dialog in the window: %v", err)
	}
	if err := d.Answered(s.id, "w", answer{Cancelled: true}); err != nil {
		t.Fatal(err)
	}
	if r := <-done; r.err != nil || !r.ans.Cancelled {
		t.Fatalf("Ask = %+v, %v", r.ans, r.err)
	}
	// Answered, the window may show the next one.
	told, done = ask(t, d, t.Context())
	s = <-told
	_ = d.Answered(s.id, "w", answer{NoDialog: true})
	if r := <-done; r.err != nil || !r.ans.NoDialog {
		t.Fatalf("Ask = %+v, %v", r.ans, r.err)
	}
}

func TestADialogEndsWithoutAnAnswer(t *testing.T) {
	w := &windows{front: []string{"w"}}
	d := newDialogs(w, time.Minute)
	told, done := ask(t, d, t.Context())
	s := <-told
	w.set()
	d.Prune()
	if r := <-done; !errors.Is(r.err, ErrGone) {
		t.Fatalf("the window went: %v", r.err)
	}
	if err := d.Answered(s.id, "w", answer{Value: "/late"}); !errors.Is(err, ErrNotAsked) {
		t.Fatalf("a late answer: %v", err)
	}

	w.set("w")
	d = newDialogs(w, 10*time.Millisecond)
	_, done = ask(t, d, t.Context())
	if r := <-done; !errors.Is(r.err, ErrTimeout) {
		t.Fatalf("nobody answered: %v", r.err)
	}

	d = newDialogs(w, time.Minute)
	ctx, cancel := context.WithCancel(t.Context())
	told, done = ask(t, d, ctx)
	s = <-told
	cancel()
	if r := <-done; !errors.Is(r.err, context.Canceled) {
		t.Fatalf("the caller went: %v", r.err)
	}
	// The window still shows that one: no other until the user answers it, which writes nothing.
	if _, err := d.Ask(t.Context(), func(string, string) { t.Fatal("a second dialog on the window") }); !errors.Is(err, ErrBusy) {
		t.Fatalf("asked again while it shows one: %v", err)
	}
	if err := d.Answered(s.id, "w", answer{Value: "/late"}); !errors.Is(err, ErrNotAsked) {
		t.Fatalf("the answer after the caller went: %v", err)
	}
	told, _ = ask(t, d, t.Context())
	<-told
}

func TestADialogLeftIsForgottenAfterTheWait(t *testing.T) {
	w := &windows{front: []string{"w"}}
	d := newDialogs(w, time.Minute)
	at := time.Now()
	d.now = func() time.Time { return at }
	ctx, cancel := context.WithCancel(t.Context())
	told, done := ask(t, d, ctx)
	<-told
	cancel()
	<-done
	// A window that never answers, as one that missed the ShowView, is not busy for ever.
	at = at.Add(time.Minute + time.Second)
	told, _ = ask(t, d, t.Context())
	<-told
}

// Each kind of dialog says its errors in its own words, which errors.Is still tells apart; a
// window that shows one kind may be asked for another.
func TestEachKindHasItsWords(t *testing.T) {
	w := &windows{front: []string{"w"}}
	adding := New[int](w, time.Minute, Words{Busy: "the window in front shows Add Project already"})
	saves := newDialogs(w, time.Minute)
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	go func() { _, _ = saves.Ask(ctx, func(string, string) {}) }()
	if _, err := New[int](&windows{}, time.Minute, saving).Ask(t.Context(), nil); !errors.Is(err, ErrNoWindow) || err.Error() != saving.NoWindow {
		t.Fatalf("no window: %v", err)
	}
	told := make(chan string, 1)
	go func() { _, _ = adding.Ask(ctx, func(id, _ string) { told <- id }) }()
	id := <-told
	_, err := adding.Ask(t.Context(), func(string, string) { t.Fatal("a second Add Project shown") })
	if !errors.Is(err, ErrBusy) || err.Error() != "the window in front shows Add Project already" {
		t.Fatalf("a second one of its kind: %v", err)
	}
	// Words it lacks are the generic ones.
	if err := adding.Answered("other", "w", Answer[int]{Value: 1}); !errors.Is(err, ErrNotAsked) || err.Error() != ErrNotAsked.Error() {
		t.Fatalf("an answer nobody asked for: %v", err)
	}
	if err := adding.Answered(id, "w", Answer[int]{Value: 7}); err != nil {
		t.Fatal(err)
	}
}

// Past the wait the dialog stays for the user, who may still finish it: the window is busy, and
// the dialog is still the one it shows for what it is for. Work that the user started there is
// running, not late.
func TestADialogPastTheWaitStaysForTheUser(t *testing.T) {
	w := &windows{front: []string{"w"}}
	d := newDialogs(w, 10*time.Millisecond)
	ids := make(chan string, 1)
	_, err := d.AskFor(t.Context(), "project.add", func(id, _ string) { ids <- id })
	if !errors.Is(err, ErrTimeout) {
		t.Fatalf("nobody answered: %v", err)
	}
	id := <-ids
	if of, ok := d.Of(id, "w"); !ok || of != "project.add" {
		t.Fatalf("Of = %q, %v: the window still shows it", of, ok)
	}
	if _, ok := d.Of(id, "other"); ok {
		t.Fatal("another window's answer counts")
	}
	if _, err := d.Ask(t.Context(), func(string, string) { t.Fatal("a second dialog on the window") }); !errors.Is(err, ErrBusy) {
		t.Fatalf("asked again while it shows one: %v", err)
	}

	d = newDialogs(&windows{front: []string{"w"}}, 10*time.Millisecond)
	_, err = d.AskFor(t.Context(), "workspace.new", func(id, window string) {
		if err := d.Started(id, window, true); err != nil {
			t.Error(err)
		}
	})
	if !errors.Is(err, ErrRunning) {
		t.Fatalf("the user started it: %v", err)
	}
}

// A caller that goes closes its dialog, unless the user started what it is for there.
func TestACallerThatGoesClosesItsDialog(t *testing.T) {
	d := newDialogs(&windows{front: []string{"w"}}, time.Minute)
	ctx, cancel := context.WithCancel(t.Context())
	told, done := ask(t, d, ctx)
	s := <-told
	cancel()
	<-done
	if !d.Close(s.id) {
		t.Fatal("a dialog nobody started stays")
	}
	if _, ok := d.Of(s.id, "w"); ok {
		t.Fatal("a closed dialog is still asked")
	}

	ctx, cancel = context.WithCancel(t.Context())
	told, done = ask(t, d, ctx)
	s = <-told
	if err := d.Started(s.id, "w", true); err != nil {
		t.Fatal(err)
	}
	cancel()
	<-done
	if d.Close(s.id) {
		t.Fatal("a dialog whose work runs was closed")
	}
	if err := d.Started("nope", "w", true); !errors.Is(err, ErrNotAsked) {
		t.Fatalf("Started of no dialog: %v", err)
	}
}
