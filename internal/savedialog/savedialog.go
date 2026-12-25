// Package savedialog has a window of the app show the Mac's save dialog, and waits for the place
// that the user picks there (file.write --save-as). The daemon has no window of its own, so it
// names one: the window in front, which the user is at, and which a page that asked from a click
// is in. Every window hears of it (a ShowView), only the one named shows the dialog, as a sheet of
// that window, and it answers by its own credential (file.picked). The daemon then writes: what is
// written never goes to the window, which learns a name to suggest and a folder to start in.
package savedialog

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

var (
	// ErrNoWindow is a dialog with no window open to show it.
	ErrNoWindow = errors.New("no app window is open to show the save dialog")
	// ErrBusy is a dialog for a window that shows one already: the user answers that one first.
	ErrBusy = errors.New("the window in front shows a save dialog already")
	// ErrGone is a dialog whose window closed, or lost the daemon, before it answered.
	ErrGone = errors.New("the window closed before a place was picked")
	// ErrTimeout is a dialog that nobody answered within the wait.
	ErrTimeout = errors.New("no place was picked in time")
	// ErrNotAsked is an answer that no dialog waits for: it ended, or it was another window's.
	ErrNotAsked = errors.New("no save dialog waits for that answer")
)

// Answer is a window's answer: one of the four.
type Answer struct {
	// Path is the place that the user picked, absolute.
	Path string
	// Cancelled: the user closed the dialog without saving.
	Cancelled bool
	// NoDialog: the window has none of the Mac's dialogs, as a browser has not.
	NoDialog bool
	// Failed: the window's host could not show the dialog.
	Failed bool
}

type asked struct {
	window string
	answer chan Answer
	gone   chan struct{}
	// until is the end of the wait. left: the caller stopped waiting before it, and the window
	// still shows the dialog, so it shows no other until the user answers, it goes, or until.
	until time.Time
	left  bool
}

// Dialogs are the save dialogs that windows show for the daemon. The zero value is not usable: New.
type Dialogs struct {
	windows Windows
	wait    time.Duration
	now     func() time.Time

	mu   sync.Mutex
	byID map[string]*asked
}

// New is Dialogs over the open windows, each of which waits for its answer at most wait.
func New(w Windows, wait time.Duration) *Dialogs {
	return &Dialogs{windows: w, wait: wait, now: time.Now, byID: map[string]*asked{}}
}

// Ask has the window in front show a dialog, and waits for its answer: show tells that window,
// with the dialog's id. It ends without one when ctx does, when the window goes (Prune), or
// after the wait. ErrNoWindow and ErrBusy say that no dialog was shown. A dialog whose caller
// stopped waiting stays on the window, which is busy until the user answers it, and that answer
// writes nothing.
func (d *Dialogs) Ask(ctx context.Context, show func(id, window string)) (Answer, error) {
	d.mu.Lock()
	front := d.windows.Front()
	if len(front) == 0 {
		d.mu.Unlock()
		return Answer{}, ErrNoWindow
	}
	window := front[0]
	now := d.now()
	for id, a := range d.byID {
		if a.left && now.After(a.until) {
			delete(d.byID, id)
		} else if a.window == window {
			d.mu.Unlock()
			return Answer{}, ErrBusy
		}
	}
	id := rand.Text()
	a := &asked{window: window, answer: make(chan Answer, 1), gone: make(chan struct{}), until: now.Add(d.wait)}
	d.byID[id] = a
	d.mu.Unlock()
	show(id, window)
	timer := time.NewTimer(d.wait)
	defer timer.Stop()
	select {
	case ans := <-a.answer:
		return ans, nil
	case <-a.gone:
		return Answer{}, ErrGone
	case <-timer.C:
		d.forget(id)
		return Answer{}, ErrTimeout
	case <-ctx.Done():
		d.leave(id)
		return Answer{}, context.Cause(ctx)
	}
}

// Answered is window's answer to the dialog id. ErrNotAsked when no dialog of that window waits
// for it: it ended, so nothing is done with the answer.
func (d *Dialogs) Answered(id, window string, ans Answer) error {
	d.mu.Lock()
	defer d.mu.Unlock()
	a := d.byID[id]
	if a == nil || a.window != window {
		return ErrNotAsked
	}
	delete(d.byID, id)
	if a.left {
		return ErrNotAsked
	}
	a.answer <- ans
	return nil
}

// Prune ends the dialogs of the windows that went: nobody answers those.
func (d *Dialogs) Prune() {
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

func (d *Dialogs) forget(id string) {
	d.mu.Lock()
	defer d.mu.Unlock()
	delete(d.byID, id)
}

// leave is a caller that stopped waiting: its window still shows the dialog.
func (d *Dialogs) leave(id string) {
	d.mu.Lock()
	defer d.mu.Unlock()
	if a := d.byID[id]; a != nil {
		a.left = true
	}
}
