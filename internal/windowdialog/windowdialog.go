// Package windowdialog has a window of the app show a dialog for the daemon, and waits for the
// user's answer there: the Mac's save dialog of file.write --save-as, and the app's own dialog of
// an action that a call with ask opens (internal/command/dialog.go). The daemon has no window of
// its own, so it names one: the window in front, which the user is at, and which a page that asked
// from a click is in. Every window hears of it (a ShowView), only the one named shows the dialog,
// and it answers by its own credential (file.picked, dialog.answered, or the action's own run).
// Each kind of dialog has Dialogs of its own: a window that shows one kind may be asked for another.
package windowdialog

import (
	"context"
	"crypto/rand"
	"errors"
	"slices"
	"sync"
	"time"
)

// Windows is which windows are open, the one in front first (api.Clients).
type Windows interface {
	Front() []string
}

// What ended a dialog, or kept it from being shown. Ask and Answered give them in the Words of
// their kind of dialog: errors.Is tells them apart.
var (
	// ErrNoWindow is a dialog with no window open to show it.
	ErrNoWindow = errors.New("no app window is open to show the dialog")
	// ErrBusy is a dialog for a window that shows one of its kind already: the user answers that
	// one first.
	ErrBusy = errors.New("the window in front shows that dialog already")
	// ErrGone is a dialog whose window closed, or lost the daemon, before it answered.
	ErrGone = errors.New("the window closed before the dialog was answered")
	// ErrTimeout is a dialog that nobody answered within the wait. The window still shows it,
	// for the user, who may still finish it.
	ErrTimeout = errors.New("the dialog was not answered in time")
	// ErrRunning is a dialog whose work the user started, and which had not ended within the
	// wait: it goes on in the window.
	ErrRunning = errors.New("what the user started in the dialog was still running")
	// ErrNotAsked is an answer that no dialog waits for: it ended, or it was another window's.
	ErrNotAsked = errors.New("no dialog waits for that answer")
)

// Words say the errors of a kind of dialog as its caller's user knows it, each in place of the
// error of the same name.
type Words struct {
	NoWindow, Busy, Gone, Timeout, Running, NotAsked string
}

// Err is err in these words: the same error to errors.Is.
func (w Words) Err(err error) error {
	text := map[error]string{ErrNoWindow: w.NoWindow, ErrBusy: w.Busy, ErrGone: w.Gone, ErrTimeout: w.Timeout, ErrRunning: w.Running, ErrNotAsked: w.NotAsked}[err]
	if text == "" {
		return err
	}
	return worded{text, err}
}

type worded struct {
	text string
	err  error
}

func (e worded) Error() string { return e.text }
func (e worded) Unwrap() error { return e.err }

// Answer is a window's answer: one of the four.
type Answer[T any] struct {
	// Value is what the user gave: the place picked in the save dialog, what an action's dialog made.
	Value T
	// Cancelled: the user closed the dialog without saving.
	Cancelled bool
	// NoDialog: the window has none of the Mac's dialogs, as a browser has not.
	NoDialog bool
	// Failed: the window's host could not show the dialog.
	Failed bool
}

type asked[T any] struct {
	window string
	// of is what the dialog is for, as its caller named it (AskFor): the command whose dialog it is.
	of     string
	answer chan Answer[T]
	gone   chan struct{}
	// until is the end of the wait. left: the caller stopped waiting before it, and the window
	// still shows the dialog, so it shows no other until the user answers, it goes, or until.
	until time.Time
	left  bool
	// started: the work that the user asked for in the dialog runs (Started).
	started bool
}

// Dialogs are the dialogs of one kind that windows show for the daemon, whose answers have a
// Value of type T. The zero value is not usable: New.
type Dialogs[T any] struct {
	windows Windows
	wait    time.Duration
	words   Words
	now     func() time.Time

	mu   sync.Mutex
	byID map[string]*asked[T]
}

// New is Dialogs over the open windows, each of which waits for its answer at most wait. words
// say its errors.
func New[T any](w Windows, wait time.Duration, words Words) *Dialogs[T] {
	return &Dialogs[T]{windows: w, wait: wait, words: words, now: time.Now, byID: map[string]*asked[T]{}}
}

// Ask has the window in front show a dialog, and waits for its answer: show tells that window,
// with the dialog's id. It ends without one when ctx does, when the window goes (Prune), or
// after the wait. ErrNoWindow and ErrBusy say that no dialog was shown. A dialog whose caller
// stopped waiting stays on the window, which is busy until the user answers it, and that answer
// writes nothing.
func (d *Dialogs[T]) Ask(ctx context.Context, show func(id, window string)) (Answer[T], error) {
	return d.AskFor(ctx, "", show)
}

// AskFor is Ask for a dialog of what of names, which Of tells whoever answers. Past the wait it
// is ErrRunning once the user started what the dialog is for (Started), and ErrTimeout before:
// either way the window still shows the dialog, which the caller has left.
func (d *Dialogs[T]) AskFor(ctx context.Context, of string, show func(id, window string)) (Answer[T], error) {
	d.mu.Lock()
	front := d.windows.Front()
	if len(front) == 0 {
		d.mu.Unlock()
		return Answer[T]{}, d.words.Err(ErrNoWindow)
	}
	window := front[0]
	now := d.now()
	for id, a := range d.byID {
		if a.left && now.After(a.until) {
			delete(d.byID, id)
		} else if a.window == window {
			d.mu.Unlock()
			return Answer[T]{}, d.words.Err(ErrBusy)
		}
	}
	id := rand.Text()
	a := &asked[T]{window: window, of: of, answer: make(chan Answer[T], 1), gone: make(chan struct{}), until: now.Add(d.wait)}
	d.byID[id] = a
	d.mu.Unlock()
	show(id, window)
	timer := time.NewTimer(d.wait)
	defer timer.Stop()
	select {
	case ans := <-a.answer:
		return ans, nil
	case <-a.gone:
		return Answer[T]{}, d.words.Err(ErrGone)
	case <-timer.C:
		if d.leave(id) {
			return Answer[T]{}, d.words.Err(ErrRunning)
		}
		return Answer[T]{}, d.words.Err(ErrTimeout)
	case <-ctx.Done():
		d.leave(id)
		return Answer[T]{}, context.Cause(ctx)
	}
}

// Answered is window's answer to the dialog id. ErrNotAsked when no dialog of that window waits
// for it: it ended, so nothing is done with the answer.
func (d *Dialogs[T]) Answered(id, window string, ans Answer[T]) error {
	d.mu.Lock()
	defer d.mu.Unlock()
	a := d.byID[id]
	if a == nil || a.window != window {
		return d.words.Err(ErrNotAsked)
	}
	delete(d.byID, id)
	if a.left {
		return d.words.Err(ErrNotAsked)
	}
	a.answer <- ans
	return nil
}

// Prune ends the dialogs of the windows that went: nobody answers those.
func (d *Dialogs[T]) Prune() {
	d.mu.Lock()
	defer d.mu.Unlock()
	open := d.windows.Front()
	for id, a := range d.byID {
		if !slices.Contains(open, a.window) {
			delete(d.byID, id)
			close(a.gone)
		}
	}
}

// leave is a caller that stopped waiting: its window still shows the dialog, for another wait at
// most, and is busy until then. It reports whether the work that the dialog asked for runs.
func (d *Dialogs[T]) leave(id string) bool {
	d.mu.Lock()
	defer d.mu.Unlock()
	a := d.byID[id]
	if a == nil {
		return false
	}
	a.left = true
	a.until = d.now().Add(d.wait)
	return a.started
}

// Of is what the dialog id is for (AskFor) and the window that shows it, while a caller waits for
// it or it stays past its wait: ok false once it ended or was never asked.
func (d *Dialogs[T]) Of(id string) (of, window string, ok bool) {
	d.mu.Lock()
	defer d.mu.Unlock()
	a := d.byID[id]
	if a == nil {
		return "", "", false
	}
	return a.of, a.window, true
}

// Started says whether the work that the user asked for in the dialog id runs now: past the wait,
// the caller is told that it runs (ErrRunning).
func (d *Dialogs[T]) Started(id, window string, on bool) error {
	d.mu.Lock()
	defer d.mu.Unlock()
	a := d.byID[id]
	if a == nil || a.window != window {
		return d.words.Err(ErrNotAsked)
	}
	a.started = on
	return nil
}

// Close ends the dialog id for a caller that went, unless the user started its work there: ok
// says that it ended, and the window is to close it.
func (d *Dialogs[T]) Close(id string) (ok bool) {
	d.mu.Lock()
	defer d.mu.Unlock()
	a := d.byID[id]
	if a == nil || a.started {
		return false
	}
	delete(d.byID, id)
	return true
}
