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
	// Front are the windows with a stream now: a dialog opens in the first.
	Front() []string
	// Kept are those and the windows whose stream ended a moment ago, which may come back: a
	// dialog lasts while its window is kept.
	Kept() []string
}

// What ended a dialog, or kept it from being shown. Ask and Answered give them in the Words of
// their kind of dialog: errors.Is tells them apart.
var (
	// ErrNoWindow is a dialog with no window open to show it.
	ErrNoWindow = errors.New("no app window is open to show the dialog")
	// ErrBusy is a dialog for a window that shows one of its kind already: the user answers that
	// one first.
	ErrBusy = errors.New("the window in front shows that dialog already")
	// ErrGone is a dialog whose window closed, or lost the daemon for longer than a moment, before
	// it answered.
	ErrGone = errors.New("the window closed before the dialog was answered")
	// ErrRunning is a dialog whose work the user started, and which had not ended within the
	// time that work takes: it goes on in the window.
	ErrRunning = errors.New("what the user started in the dialog was still running")
	// ErrNotAsked is an answer that no dialog waits for: it ended, or it was another window's.
	ErrNotAsked = errors.New("no dialog waits for that answer")
)

// Words say the errors of a kind of dialog as its caller's user knows it, each in place of the
// error of the same name.
type Words struct {
	NoWindow, Busy, Gone, Running, NotAsked string
}

// Err is err in these words: the same error to errors.Is.
func (w Words) Err(err error) error {
	text := map[error]string{ErrNoWindow: w.NoWindow, ErrBusy: w.Busy, ErrGone: w.Gone, ErrRunning: w.Running, ErrNotAsked: w.NotAsked}[err]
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
	// left: the caller stopped waiting, and the window still shows the dialog, so it shows no
	// other until the user answers it or the window goes.
	left bool
	// started: the work that the user asked for in the dialog runs (Started). work is how long it
	// may take before its caller hears that it runs on (over), 0 for as long as it takes.
	started bool
	work    time.Duration
	over    chan struct{}
	timer   *time.Timer
}

// Dialogs are the dialogs of one kind that windows show for the daemon, whose answers have a
// Value of type T. The zero value is not usable: New.
type Dialogs[T any] struct {
	windows Windows
	words   Words

	mu   sync.Mutex
	byID map[string]*asked[T]
}

// New is Dialogs over the open windows. A dialog waits for the user as long as they take: until
// they answer, the window goes, or the caller stops waiting. words say its errors.
func New[T any](w Windows, words Words) *Dialogs[T] {
	return &Dialogs[T]{windows: w, words: words, byID: map[string]*asked[T]{}}
}

// Ask has the window in front show a dialog, and waits for its answer: show tells that window,
// with the dialog's id. It ends without one when ctx does or when the window goes (Prune).
// ErrNoWindow and ErrBusy say that no dialog was shown. A dialog whose caller stopped waiting
// stays on the window, which is busy until the user answers it, and that answer writes nothing.
func (d *Dialogs[T]) Ask(ctx context.Context, show func(id, window string)) (Answer[T], error) {
	return d.AskFor(ctx, "", 0, show)
}

// AskFor is Ask for a dialog of what of names, which Of tells whoever answers. Once the user
// started what the dialog is for (Started), the caller waits for that work up to work, and then
// hears ErrRunning: the window still shows the dialog, which the caller has left. Zero work waits
// for as long as it takes.
func (d *Dialogs[T]) AskFor(ctx context.Context, of string, work time.Duration, show func(id, window string)) (Answer[T], error) {
	return d.ask(ctx, "", of, work, show)
}

// AskIn is AskFor in the window named, not the one in front: the window where the caller is, as a
// page's question over the page's own dialog. ErrNoWindow when that window has no stream now.
func (d *Dialogs[T]) AskIn(ctx context.Context, window, of string, work time.Duration, show func(id, window string)) (Answer[T], error) {
	if window == "" {
		return Answer[T]{}, d.words.Err(ErrNoWindow)
	}
	return d.ask(ctx, window, of, work, show)
}

// ask is AskFor in window, or with "" in the window in front.
func (d *Dialogs[T]) ask(ctx context.Context, window, of string, work time.Duration, show func(id, window string)) (Answer[T], error) {
	d.mu.Lock()
	front := d.windows.Front()
	switch {
	case window == "" && len(front) > 0:
		window = front[0]
	case window == "" || !slices.Contains(front, window):
		d.mu.Unlock()
		return Answer[T]{}, d.words.Err(ErrNoWindow)
	}
	for _, a := range d.byID {
		if a.window == window {
			d.mu.Unlock()
			return Answer[T]{}, d.words.Err(ErrBusy)
		}
	}
	id := rand.Text()
	a := &asked[T]{window: window, of: of, answer: make(chan Answer[T], 1), gone: make(chan struct{}), work: work, over: make(chan struct{}, 1)}
	d.byID[id] = a
	d.mu.Unlock()
	show(id, window)
	select {
	case ans := <-a.answer:
		return ans, nil
	case <-a.gone:
		return Answer[T]{}, d.words.Err(ErrGone)
	case <-a.over:
		d.leave(id)
		return Answer[T]{}, d.words.Err(ErrRunning)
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
	a.stopWork()
	if a.left {
		return d.words.Err(ErrNotAsked)
	}
	a.answer <- ans
	return nil
}

// Prune ends the dialogs of the windows that went and did not come back (Windows.Kept): nobody
// answers those.
func (d *Dialogs[T]) Prune() {
	d.mu.Lock()
	defer d.mu.Unlock()
	open := d.windows.Kept()
	for id, a := range d.byID {
		if !slices.Contains(open, a.window) {
			delete(d.byID, id)
			a.stopWork()
			close(a.gone)
		}
	}
}

// leave is a caller that stopped waiting: its window still shows the dialog, and is busy until
// the user answers it or the window goes.
func (d *Dialogs[T]) leave(id string) {
	d.mu.Lock()
	defer d.mu.Unlock()
	if a := d.byID[id]; a != nil {
		a.left = true
		a.stopWork()
	}
}

// stopWork stops the time of the work that the user started. Callers hold d.mu.
func (a *asked[T]) stopWork() {
	if a.timer != nil {
		a.timer.Stop()
		a.timer = nil
	}
}

// Of is what the dialog id is for (AskFor) and the window that shows it, while a caller waits for
// it or the window still shows it after its caller left: ok false once it ended or was never
// asked.
func (d *Dialogs[T]) Of(id string) (of, window string, ok bool) {
	d.mu.Lock()
	defer d.mu.Unlock()
	a := d.byID[id]
	if a == nil {
		return "", "", false
	}
	return a.of, a.window, true
}

// Started says whether the work that the user asked for in the dialog id runs now. Its caller
// waits for it as long as AskFor's work, and is then told that it runs (ErrRunning); a run that
// stops (a refusal the user sees in the dialog) gives the next one that time again.
func (d *Dialogs[T]) Started(id, window string, on bool) error {
	d.mu.Lock()
	defer d.mu.Unlock()
	a := d.byID[id]
	if a == nil || a.window != window {
		return d.words.Err(ErrNotAsked)
	}
	a.started = on
	a.stopWork()
	if on && a.work > 0 && !a.left {
		over := a.over
		a.timer = time.AfterFunc(a.work, func() {
			select {
			case over <- struct{}{}:
			default:
			}
		})
	}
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
