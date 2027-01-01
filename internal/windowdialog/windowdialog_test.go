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
	// kept are the windows that left a moment ago (Kept).
	kept []string
}

func (w *windows) Front() []string {
	w.mu.Lock()
	defer w.mu.Unlock()
	return append([]string(nil), w.front...)
}

func (w *windows) Kept() []string {
	w.mu.Lock()
	defer w.mu.Unlock()
	return append(append([]string(nil), w.front...), w.kept...)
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
	Gone: "the window closed before a place was picked", NotAsked: "no save dialog waits for that answer",
}

func newDialogs(w Windows) *Dialogs[string] { return New[string](w, saving) }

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
	d := newDialogs(w)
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
	d := newDialogs(&windows{})
	if _, err := d.Ask(t.Context(), func(string, string) { t.Fatal("shown with no window") }); !errors.Is(err, ErrNoWindow) {
		t.Fatalf("no window: %v", err)
	}

	w := &windows{front: []string{"w"}}
	d = newDialogs(w)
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

// AskIn asks the window named, in front or not, and only one that has a stream now.
func TestTheWindowNamedAnswers(t *testing.T) {
	w := &windows{front: []string{"front", "back"}}
	d := newDialogs(w)
	for _, gone := range []string{"", "closed"} {
		if _, err := d.AskIn(t.Context(), gone, "", 0, func(string, string) { t.Fatalf("shown in %q", gone) }); !errors.Is(err, ErrNoWindow) {
			t.Fatalf("window %q: %v, want ErrNoWindow", gone, err)
		}
	}
	told := make(chan shown, 1)
	done := make(chan result, 1)
	go func() {
		ans, err := d.AskIn(t.Context(), "back", "", 0, func(id, window string) { told <- shown{id, window} })
		done <- result{ans, err}
	}()
	s := <-told
	if s.window != "back" {
		t.Fatalf("shown in %q, want back", s.window)
	}
	// The window in front is free for one of its own.
	front, frontDone := ask(t, d, t.Context())
	if f := <-front; f.window != "front" {
		t.Fatalf("the next in %q, want front", f.window)
	} else {
		_ = d.Answered(f.id, "front", answer{Cancelled: true})
		<-frontDone
	}
	if _, err := d.AskIn(t.Context(), "back", "", 0, func(string, string) { t.Fatal("a second dialog shown in back") }); !errors.Is(err, ErrBusy) {
		t.Fatalf("a second dialog in back: %v, want ErrBusy", err)
	}
	if err := d.Answered(s.id, "back", answer{Value: "yes"}); err != nil {
		t.Fatal(err)
	}
	if r := <-done; r.err != nil || r.ans.Value != "yes" {
		t.Fatalf("AskIn = %+v, %v", r.ans, r.err)
	}
}

// A window that lost the daemon for a moment comes back to its dialog: only one that is not kept
// ends it.
func TestADialogOutlastsItsWindowsBreak(t *testing.T) {
	w := &windows{front: []string{"w"}}
	d := newDialogs(w)
	told, done := ask(t, d, t.Context())
	s := <-told
	w.mu.Lock()
	w.front, w.kept = nil, []string{"w"}
	w.mu.Unlock()
	d.Prune()
	select {
	case r := <-done:
		t.Fatalf("the dialog ended while its window was kept: %+v, %v", r.ans, r.err)
	default:
	}
	w.mu.Lock()
	w.front, w.kept = []string{"w"}, nil
	w.mu.Unlock()
	d.Prune()
	if err := d.Answered(s.id, "w", answer{Value: "/back"}); err != nil {
		t.Fatalf("the answer of the window that came back: %v", err)
	}
	if r := <-done; r.err != nil || r.ans.Value != "/back" {
		t.Fatalf("Ask = %+v, %v", r.ans, r.err)
	}
}

func TestADialogEndsWithoutAnAnswer(t *testing.T) {
	w := &windows{front: []string{"w"}}
	d := newDialogs(w)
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
	d = newDialogs(w)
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

// A dialog waits for the user as long as they take: there is no time after which nobody hears
// their answer.
func TestADialogWaitsForTheUser(t *testing.T) {
	d := newDialogs(&windows{front: []string{"w"}})
	told, done := ask(t, d, t.Context())
	s := <-told
	select {
	case r := <-done:
		t.Fatalf("ended before the user answered: %+v, %v", r.ans, r.err)
	case <-time.After(50 * time.Millisecond):
	}
	if err := d.Answered(s.id, "w", answer{Value: "/late"}); err != nil {
		t.Fatal(err)
	}
	if r := <-done; r.err != nil || r.ans.Value != "/late" {
		t.Fatalf("Ask = %+v, %v", r.ans, r.err)
	}
}

// Each kind of dialog says its errors in its own words, which errors.Is still tells apart; a
// window that shows one kind may be asked for another.
func TestEachKindHasItsWords(t *testing.T) {
	w := &windows{front: []string{"w"}}
	adding := New[int](w, Words{Busy: "the window in front shows Add Project already"})
	saves := newDialogs(w)
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	go func() { _, _ = saves.Ask(ctx, func(string, string) {}) }()
	if _, err := New[int](&windows{}, saving).Ask(t.Context(), nil); !errors.Is(err, ErrNoWindow) || err.Error() != saving.NoWindow {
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

// Work that the user started in the dialog and that outlasts its time is running: its caller
// hears so and leaves, and the window still shows the dialog, which nobody hears the answer of.
// Zero work waits for as long as it takes.
func TestWorkStartedInADialogOutlastsItsTime(t *testing.T) {
	d := newDialogs(&windows{front: []string{"w"}})
	ids := make(chan string, 1)
	_, err := d.AskFor(t.Context(), "workspace.new", 10*time.Millisecond, func(id, window string) {
		ids <- id
		if err := d.Started(id, window, true); err != nil {
			t.Error(err)
		}
	})
	if !errors.Is(err, ErrRunning) {
		t.Fatalf("the user started it: %v", err)
	}
	id := <-ids
	if of, window, ok := d.Of(id); !ok || of != "workspace.new" || window != "w" {
		t.Fatalf("Of = %q, %q, %v: the window still shows it", of, window, ok)
	}
	if _, err := d.Ask(t.Context(), func(string, string) { t.Fatal("a second dialog on the window") }); !errors.Is(err, ErrBusy) {
		t.Fatalf("asked again while it shows one: %v", err)
	}
	if err := d.Answered(id, "w", answer{Value: "done"}); !errors.Is(err, ErrNotAsked) {
		t.Fatalf("the answer after its caller left: %v", err)
	}

	d = newDialogs(&windows{front: []string{"w"}})
	done := make(chan error, 1)
	go func() {
		_, err := d.AskFor(t.Context(), "workspace.new", 0, func(id, window string) {
			ids <- id
			_ = d.Started(id, window, true)
		})
		done <- err
	}()
	id = <-ids
	select {
	case err := <-done:
		t.Fatalf("zero work ended: %v", err)
	case <-time.After(50 * time.Millisecond):
	}
	if err := d.Answered(id, "w", answer{Value: "done"}); err != nil || <-done != nil {
		t.Fatalf("the answer: %v", err)
	}
}

// A caller that goes closes its dialog, unless the user started what it is for there.
func TestACallerThatGoesClosesItsDialog(t *testing.T) {
	d := newDialogs(&windows{front: []string{"w"}})
	ctx, cancel := context.WithCancel(t.Context())
	told, done := ask(t, d, ctx)
	s := <-told
	cancel()
	<-done
	if !d.Close(s.id) {
		t.Fatal("a dialog nobody started stays")
	}
	if _, _, ok := d.Of(s.id); ok {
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
