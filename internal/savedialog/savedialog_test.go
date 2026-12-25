package savedialog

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

func ask(t *testing.T, d *Dialogs, ctx context.Context) (<-chan shown, <-chan struct {
	ans Answer
	err error
}) {
	t.Helper()
	told := make(chan shown, 1)
	done := make(chan struct {
		ans Answer
		err error
	}, 1)
	go func() {
		ans, err := d.Ask(ctx, func(id, window string) { told <- shown{id, window} })
		done <- struct {
			ans Answer
			err error
		}{ans, err}
	}()
	return told, done
}

func TestTheWindowInFrontAnswers(t *testing.T) {
	w := &windows{front: []string{"front", "back"}}
	d := New(w, time.Minute)
	told, done := ask(t, d, t.Context())
	s := <-told
	if s.window != "front" || s.id == "" {
		t.Fatalf("shown %+v, want the window in front", s)
	}
	if err := d.Answered(s.id, "back", Answer{Path: "/elsewhere"}); !errors.Is(err, ErrNotAsked) {
		t.Fatalf("another window's answer: %v, want ErrNotAsked", err)
	}
	if err := d.Answered(s.id, "front", Answer{Path: "/Users/u/notes.md"}); err != nil {
		t.Fatal(err)
	}
	r := <-done
	if r.err != nil || r.ans.Path != "/Users/u/notes.md" {
		t.Fatalf("Ask = %+v, %v", r.ans, r.err)
	}
	if err := d.Answered(s.id, "front", Answer{Cancelled: true}); !errors.Is(err, ErrNotAsked) {
		t.Fatalf("a second answer: %v, want ErrNotAsked", err)
	}
}

func TestNoDialogIsShown(t *testing.T) {
	d := New(&windows{}, time.Minute)
	if _, err := d.Ask(t.Context(), func(string, string) { t.Fatal("shown with no window") }); !errors.Is(err, ErrNoWindow) {
		t.Fatalf("no window: %v", err)
	}

	w := &windows{front: []string{"w"}}
	d = New(w, time.Minute)
	told, done := ask(t, d, t.Context())
	s := <-told
	if _, err := d.Ask(t.Context(), func(string, string) { t.Fatal("a second dialog shown") }); !errors.Is(err, ErrBusy) {
		t.Fatalf("a second dialog in the window: %v", err)
	}
	if err := d.Answered(s.id, "w", Answer{Cancelled: true}); err != nil {
		t.Fatal(err)
	}
	if r := <-done; r.err != nil || !r.ans.Cancelled {
		t.Fatalf("Ask = %+v, %v", r.ans, r.err)
	}
	// Answered, the window may show the next one.
	told, done = ask(t, d, t.Context())
	s = <-told
	_ = d.Answered(s.id, "w", Answer{NoDialog: true})
	if r := <-done; r.err != nil || !r.ans.NoDialog {
		t.Fatalf("Ask = %+v, %v", r.ans, r.err)
	}
}

func TestADialogEndsWithoutAnAnswer(t *testing.T) {
	w := &windows{front: []string{"w"}}
	d := New(w, time.Minute)
	told, done := ask(t, d, t.Context())
	s := <-told
	w.set()
	d.Prune()
	if r := <-done; !errors.Is(r.err, ErrGone) {
		t.Fatalf("the window went: %v", r.err)
	}
	if err := d.Answered(s.id, "w", Answer{Path: "/late"}); !errors.Is(err, ErrNotAsked) {
		t.Fatalf("a late answer: %v", err)
	}

	w.set("w")
	d = New(w, 10*time.Millisecond)
	_, done = ask(t, d, t.Context())
	if r := <-done; !errors.Is(r.err, ErrTimeout) {
		t.Fatalf("nobody answered: %v", r.err)
	}

	d = New(w, time.Minute)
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
	if err := d.Answered(s.id, "w", Answer{Path: "/late"}); !errors.Is(err, ErrNotAsked) {
		t.Fatalf("the answer after the caller went: %v", err)
	}
	told, _ = ask(t, d, t.Context())
	<-told
}

func TestADialogLeftIsForgottenAfterTheWait(t *testing.T) {
	w := &windows{front: []string{"w"}}
	d := New(w, time.Minute)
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
