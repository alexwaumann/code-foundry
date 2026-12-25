// Package sidebar is what the daemon knows of each window's sidebar: the order of the threads it
// draws, as the window reports it (UiService.PublishSidebarOrder), and what thread.next chooses by
// it. The window computes the order (gui/frontend/src/lib/shellSections.ts) and the daemon takes
// it as given, so the two cannot differ. Where the user is comes from the daemon's own layout, and
// so a second press that comes before the window's next report still goes on from the first.
//
// A report holds the ids of every thread on screen, Ember's and its workers' included: nothing
// reads it but thread.next, whose answer names only the thread it went to.
package sidebar

import (
	"errors"
	"fmt"
	"slices"
	"sync"
)

// Report is one window's sidebar, in thread ids (PublishSidebarOrderRequest).
type Report struct {
	// List is the thread rows top to bottom as if Working, Snoozed and Archived were open (on
	// the collapsed rail only Needs you's and Active's), without those under a collapsed Needs
	// you or Active.
	List []string
	// Folded are the ones of List under a collapsed Working, Snoozed or Archived: on screen only
	// while the thread is the one open.
	Folded []string
	// Waiting is the round of the threads waiting on the user: Ember's first while it waits.
	Waiting []string
	// Ember is Ember's thread while it heads Waiting, else "".
	Ember string
	// Done is the unread threads, the most recent status change first.
	Done []string
	// Popup is the thread whose Needs you popup is open, "" for none.
	Popup string
	// PopupSeq is the last Go.PopupSeq the window carried out.
	PopupSeq int64
}

// Among is which threads thread.next goes through.
type Among string

// The lists of thread.next.
const (
	List    Among = "list"
	Waiting Among = "waiting"
	Done    Among = "done"
)

// Where is where the user is, from the daemon's layout.
type Where struct {
	// Thread is the thread of the current space's focused tab (its own tab, or a tab linked to
	// it), "" for none: what the window has selected.
	Thread string
	// Anchor is Thread's row in the sidebar: Thread, or its nearest creator that the sidebar
	// lists; "" for none.
	Anchor string
}

// Go is where thread.next goes.
type Go struct {
	// Thread is the thread it goes to, "" when there is none.
	Thread string
	// Popup: the window opens Thread's Needs you popup, and the focus stays. Otherwise the
	// thread opens, and with Waiting a popup that is open closes (PopupSeq is set).
	Popup bool
	// PopupSeq is the seq of the window's needs.popup to carry out, 0 for none.
	PopupSeq int64
}

// window is what the daemon keeps of one window.
type window struct {
	report Report
	// popup is the last popup that thread.next asked the window to open (or, with "", to
	// close), and its seq: until a report has carried that seq out, it is the window's.
	popup    string
	popupSeq int64
	// went are the threads thread.next done went to that the window still reports unread: the
	// turn is seen once its view is open, which is after a quick second press.
	went []string
}

// Windows is which windows are open, the one in front first (api.Clients).
type Windows interface {
	Front() []string
}

// ErrNoWindow is a thread.next with no window that shows a sidebar.
var ErrNoWindow = errors.New("no window shows a sidebar")

// ErrUnknownWindow is a report from a window that has no open stream.
var ErrUnknownWindow = errors.New("no open stream has this client id")

// Orders is every open window's report.
type Orders struct {
	windows Windows
	// mu is held from a choice through its move, so that the next press sees the focus moved.
	mu   sync.Mutex
	byID map[string]*window
	// seq is the greatest popup seq given out or reported. Every window carries out every
	// needs.popup, and a window's own count outlives its stream and the daemon, so one count
	// for all windows that starts above any report keeps each new popup above what a window has
	// done already.
	seq int64
}

// New is Orders over the open windows.
func New(w Windows) *Orders {
	return &Orders{windows: w, byID: map[string]*window{}}
}

// Publish keeps id's report in place of the one before. ErrUnknownWindow when id has no stream.
func (o *Orders) Publish(id string, r Report) error {
	o.mu.Lock()
	defer o.mu.Unlock()
	if id == "" || !slices.Contains(o.windows.Front(), id) {
		return ErrUnknownWindow
	}
	w := o.byID[id]
	if w == nil {
		w = &window{}
		o.byID[id] = w
	}
	w.report = r
	o.seq = max(o.seq, r.PopupSeq)
	w.went = slices.DeleteFunc(w.went, func(t string) bool { return !slices.Contains(r.Done, t) })
	o.pruneLocked()
	return nil
}

// Prune forgets the reports of the windows that went.
func (o *Orders) Prune() {
	o.mu.Lock()
	defer o.mu.Unlock()
	o.pruneLocked()
}

func (o *Orders) pruneLocked() {
	open := o.windows.Front()
	for id := range o.byID {
		if !slices.Contains(open, id) {
			delete(o.byID, id)
		}
	}
}

// Next chooses where thread.next goes in the window called id, or the one in front for "",
// and runs move with it, which takes the user there; the next call waits for move. where is
// read under the same lock, after the move before it. ErrNoWindow when that window has sent no
// report.
func (o *Orders) Next(id string, among Among, back bool, where func() (Where, error), move func(Go) error) (Go, error) {
	o.mu.Lock()
	defer o.mu.Unlock()
	o.pruneLocked()
	w := o.windowLocked(id)
	if w == nil {
		if id != "" {
			return Go{}, fmt.Errorf("%w: this window has not drawn it yet", ErrNoWindow)
		}
		return Go{}, ErrNoWindow
	}
	at, err := where()
	if err != nil {
		return Go{}, err
	}
	g := w.choose(among, back, at, o.seq+1)
	if g.Thread == "" {
		return g, nil
	}
	if err := move(g); err != nil {
		// What it would have done is not done: the window keeps what it shows.
		return Go{}, err
	}
	w.commit(among, g)
	o.seq = max(o.seq, g.PopupSeq)
	return g, nil
}

// windowLocked is id's window, or the one in front that has a report.
func (o *Orders) windowLocked(id string) *window {
	if id != "" {
		return o.byID[id]
	}
	for _, f := range o.windows.Front() {
		if w := o.byID[f]; w != nil {
			return w
		}
	}
	return nil
}

// choose is where among goes from at, by w's report and what thread.next did since; a popup
// it asks for takes seq. It changes nothing: commit records it once the move is made.
func (w *window) choose(among Among, back bool, at Where, seq int64) Go {
	r := w.report
	switch among {
	case Waiting:
		from := at.Thread
		switch {
		case w.popupSeq > r.PopupSeq:
			// A popup asked for that the report does not show yet.
			if w.popup != "" {
				from = w.popup
			}
		case r.Popup != "":
			from = r.Popup
		}
		next := after(r.Waiting, from)
		if next == "" {
			return Go{}
		}
		g := Go{Thread: next, Popup: next != r.Ember, PopupSeq: seq}
		return g
	case Done:
		return Go{Thread: finished(slices.DeleteFunc(slices.Clone(r.Done), func(t string) bool { return slices.Contains(w.went, t) }), r.Done, at.Thread)}
	default:
		by := 1
		if back {
			by = -1
		}
		return Go{Thread: neighbour(Shown(r, at.Thread), at.Anchor, by)}
	}
}

// commit records that g was carried out.
func (w *window) commit(among Among, g Go) {
	switch among {
	case Waiting:
		w.popupSeq = g.PopupSeq
		w.popup = ""
		if g.Popup {
			w.popup = g.Thread
		}
	case Done:
		if !slices.ContainsFunc(w.report.Done, func(t string) bool { return !slices.Contains(w.went, t) }) {
			// It went to every one of them: the round starts again (finished).
			w.went = nil
		}
		w.went = append(w.went, g.Thread)
	}
}

// Shown is r's list as drawn while open is the thread open: a folded row is on screen only for
// the open thread (lib/tree.ts buildSections).
func Shown(r Report, open string) []string {
	return slices.DeleteFunc(slices.Clone(r.List), func(t string) bool { return t != open && slices.Contains(r.Folded, t) })
}

// neighbour is the id by rows from current in order, wrapping; from none, or one not in order,
// the first going down and the last going up (lib/tree.ts neighbourIn).
func neighbour(order []string, current string, by int) string {
	if len(order) == 0 {
		return ""
	}
	at := slices.Index(order, current)
	if current == "" || at < 0 {
		if by > 0 {
			return order[0]
		}
		return order[len(order)-1]
	}
	return order[(at+by+len(order))%len(order)]
}

// after is the id after from in round, wrapping; the first when from is not in it
// (lib/needsAsk.ts nextNeedsThread).
func after(round []string, from string) string {
	if len(round) == 0 {
		return ""
	}
	at := slices.Index(round, from)
	if from == "" || at < 0 {
		return round[0]
	}
	return round[(at+1)%len(round)]
}

// finished is where thread.next done goes: the first of unread, or the second when the first is
// the focused thread (lib/shellSections.ts nextFinishedThread). unread leaves out what it went to
// before; when that leaves nothing, the round starts again from all.
func finished(unread, all []string, focused string) string {
	if len(unread) == 0 {
		unread = all
	}
	if len(unread) == 0 {
		return ""
	}
	if unread[0] == focused && len(unread) > 1 {
		return unread[1]
	}
	return unread[0]
}
