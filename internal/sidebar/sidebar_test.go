package sidebar_test

import (
	"errors"
	"slices"
	"sync"
	"testing"

	"github.com/alexwaumann/code-foundry/internal/sidebar"
)

// windows is the open windows, the first in front.
type windows []string

// screen is a window as the daemon's layout and the window's popup have it: the focused thread
// moves with each Go, as the layout's open does.
type screen struct {
	mu      sync.Mutex
	focused string
	popup   string
}

func (s *screen) where() (sidebar.Where, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return sidebar.Where{Thread: s.focused, Anchor: s.focused}, nil
}

func (s *screen) move(g sidebar.Go) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if g.Popup {
		s.popup = g.Thread
		return nil
	}
	s.focused = g.Thread
	return nil
}

func TestChoose(t *testing.T) {
	report := sidebar.Report{
		List:    []string{"n1", "a1", "a2", "w1", "w2", "x1"},
		Folded:  []string{"w1", "w2"},
		Waiting: []string{"e", "n1", "n2"},
		Ember:   "e",
		Done:    []string{"d1", "d2"},
	}
	tests := []struct {
		name   string
		among  sidebar.Among
		back   bool
		at     sidebar.Where
		popup  string
		want   string
		wantUp bool
	}{
		{name: "down", at: sidebar.Where{Thread: "a1", Anchor: "a1"}, want: "a2"},
		{name: "down past a folded section", at: sidebar.Where{Thread: "a2", Anchor: "a2"}, want: "x1"},
		{name: "a folded row that is open is on screen", at: sidebar.Where{Thread: "w2", Anchor: "w2"}, want: "x1"},
		{name: "up from a folded row that is open", back: true, at: sidebar.Where{Thread: "w2", Anchor: "w2"}, want: "a2"},
		{name: "wraps at the bottom", at: sidebar.Where{Thread: "x1", Anchor: "x1"}, want: "n1"},
		{name: "wraps at the top", back: true, at: sidebar.Where{Thread: "n1", Anchor: "n1"}, want: "x1"},
		{name: "from a page: the first", want: "n1"},
		{name: "from a page going up: the last", back: true, want: "x1"},
		{name: "a child goes on from its creator's row", at: sidebar.Where{Thread: "child", Anchor: "a1"}, want: "a2"},
		{name: "a thread not listed: the first", at: sidebar.Where{Thread: "gone", Anchor: "gone"}, want: "n1"},
		{name: "waiting from nothing: Ember first, opened", among: sidebar.Waiting, want: "e"},
		{name: "waiting after Ember: a popup", among: sidebar.Waiting, at: sidebar.Where{Thread: "e"}, want: "n1", wantUp: true},
		{name: "waiting goes on from the open popup", among: sidebar.Waiting, popup: "n1", want: "n2", wantUp: true},
		{name: "waiting wraps", among: sidebar.Waiting, popup: "n2", want: "e"},
		{name: "done: the most recent", among: sidebar.Done, want: "d1"},
		{name: "done: the next when the first is open", among: sidebar.Done, at: sidebar.Where{Thread: "d1"}, want: "d2"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			o := sidebar.New(&windows{"w"})
			r := report
			r.Popup = tt.popup
			if err := o.Publish("w", r); err != nil {
				t.Fatal(err)
			}
			among := tt.among
			if among == "" {
				among = sidebar.List
			}
			var moved []sidebar.Go
			g, err := o.Next("", among, tt.back, func() (sidebar.Where, error) { return tt.at, nil }, func(g sidebar.Go) error {
				moved = append(moved, g)
				return nil
			})
			if err != nil {
				t.Fatal(err)
			}
			if g.Thread != tt.want || g.Popup != tt.wantUp {
				t.Errorf("went to %q (popup %v), want %q (popup %v)", g.Thread, g.Popup, tt.want, tt.wantUp)
			}
			if len(moved) != 1 || moved[0] != g {
				t.Errorf("moved %v, want once to %v", moved, g)
			}
		})
	}
}

// Nothing to go to moves nothing; no report is no window.
func TestNothingToGoTo(t *testing.T) {
	o := sidebar.New(&windows{"w"})
	noMove := func(sidebar.Go) error { t.Fatal("moved"); return nil }
	here := func() (sidebar.Where, error) { return sidebar.Where{}, nil }
	if _, err := o.Next("", sidebar.List, false, here, noMove); !errors.Is(err, sidebar.ErrNoWindow) {
		t.Fatalf("with no report: %v, want ErrNoWindow", err)
	}
	if err := o.Publish("w", sidebar.Report{}); err != nil {
		t.Fatal(err)
	}
	for _, among := range []sidebar.Among{sidebar.List, sidebar.Waiting, sidebar.Done} {
		g, err := o.Next("", among, false, here, noMove)
		if err != nil || g.Thread != "" {
			t.Errorf("%s: %v, %v; want nothing", among, g, err)
		}
	}
}

// Quick presses go one thread on each, though the window has not reported since the first: the
// list from the layout's focus, waiting from the popup asked for, done past the threads it went to.
func TestQuickPresses(t *testing.T) {
	report := sidebar.Report{
		List:    []string{"a", "b", "c", "d"},
		Waiting: []string{"p", "q", "r"},
		Done:    []string{"x", "y", "z"},
	}
	tests := []struct {
		among sidebar.Among
		want  []string
	}{
		{sidebar.List, []string{"b", "c", "d"}},
		{sidebar.Waiting, []string{"q", "r", "p"}},
		{sidebar.Done, []string{"x", "y", "z", "x"}},
	}
	for _, tt := range tests {
		t.Run(string(tt.among), func(t *testing.T) {
			o := sidebar.New(&windows{"w"})
			if err := o.Publish("w", report); err != nil {
				t.Fatal(err)
			}
			s := &screen{focused: "a", popup: ""}
			if tt.among == sidebar.Waiting {
				s.focused = "p"
			}
			var got []string
			for range tt.want {
				g, err := o.Next("", tt.among, false, s.where, s.move)
				if err != nil {
					t.Fatal(err)
				}
				got = append(got, g.Thread)
			}
			if !slices.Equal(got, tt.want) {
				t.Errorf("went to %v, want %v", got, tt.want)
			}
		})
	}
}

// A report that carried out the popup asked for gives the window's popup back to it; one that
// still says unread for a thread it went to keeps it out of done's round.
func TestReportsAfterPresses(t *testing.T) {
	o := sidebar.New(&windows{"w"})
	r := sidebar.Report{Waiting: []string{"p", "q", "r"}, Done: []string{"x", "y"}}
	if err := o.Publish("w", r); err != nil {
		t.Fatal(err)
	}
	s := &screen{}
	g, _ := o.Next("", sidebar.Waiting, false, s.where, s.move)
	if g.Thread != "p" || g.PopupSeq != 1 {
		t.Fatalf("first press: %+v", g)
	}
	// The window carried it out, then the user opened r's popup from its row.
	r.Popup, r.PopupSeq = "r", 1
	if err := o.Publish("w", r); err != nil {
		t.Fatal(err)
	}
	if g, _ = o.Next("", sidebar.Waiting, false, s.where, s.move); g.Thread != "p" {
		t.Errorf("after the window's own popup: %q, want p (after r, wrapping)", g.Thread)
	}

	// done: x was seen, and leaves the report; y is next, then the round starts over at y.
	if g, _ = o.Next("", sidebar.Done, false, s.where, s.move); g.Thread != "x" {
		t.Fatalf("done: %q, want x", g.Thread)
	}
	r.Done = []string{"y"}
	if err := o.Publish("w", r); err != nil {
		t.Fatal(err)
	}
	for _, want := range []string{"y", "y"} {
		if g, _ = o.Next("", sidebar.Done, false, s.where, s.move); g.Thread != want {
			t.Errorf("done: %q, want %q", g.Thread, want)
		}
	}
}

// Presses in one tick (calls at once) each go one on: the choice and its move are one step.
func TestPressesAtOnce(t *testing.T) {
	o := sidebar.New(&windows{"w"})
	if err := o.Publish("w", sidebar.Report{List: []string{"a", "b", "c", "d", "e"}}); err != nil {
		t.Fatal(err)
	}
	s := &screen{focused: "a"}
	var wg sync.WaitGroup
	gone := make(chan string, 3)
	for range 3 {
		wg.Go(func() {
			g, err := o.Next("", sidebar.List, false, s.where, s.move)
			if err != nil {
				t.Error(err)
			}
			gone <- g.Thread
		})
	}
	wg.Wait()
	close(gone)
	var got []string
	for id := range gone {
		got = append(got, id)
	}
	slices.Sort(got)
	if !slices.Equal(got, []string{"b", "c", "d"}) || s.focused != "d" {
		t.Errorf("went to %v and ended on %q, want b, c, d and d", got, s.focused)
	}
}

// A move that fails records nothing; a window that goes takes its report with it; the window in
// front is the one chosen for; a report from a window with no stream is refused.
func TestWindows(t *testing.T) {
	open := windows{"front", "back"}
	o := sidebar.New(&open)
	if err := o.Publish("nobody", sidebar.Report{}); !errors.Is(err, sidebar.ErrUnknownWindow) {
		t.Errorf("a report of no window: %v", err)
	}
	_ = o.Publish("back", sidebar.Report{List: []string{"b1"}})
	_ = o.Publish("front", sidebar.Report{List: []string{"f1"}, Done: []string{"d"}})
	here := func() (sidebar.Where, error) { return sidebar.Where{}, nil }
	ok := func(sidebar.Go) error { return nil }
	if g, _ := o.Next("", sidebar.List, false, here, ok); g.Thread != "f1" {
		t.Errorf("the window in front: %q, want f1", g.Thread)
	}
	if g, _ := o.Next("back", sidebar.List, false, here, ok); g.Thread != "b1" {
		t.Errorf("the window named: %q, want b1", g.Thread)
	}
	failed := errors.New("refused")
	if _, err := o.Next("", sidebar.Done, false, here, func(sidebar.Go) error { return failed }); !errors.Is(err, failed) {
		t.Errorf("a failed move: %v", err)
	}
	if g, _ := o.Next("", sidebar.Done, false, here, ok); g.Thread != "d" {
		t.Errorf("after a failed move: %q, want d again", g.Thread)
	}
	open = windows{"back"}
	o.Prune()
	if g, _ := o.Next("", sidebar.List, false, here, ok); g.Thread != "b1" {
		t.Errorf("after the front window went: %q, want b1", g.Thread)
	}
	if _, err := o.Next("front", sidebar.List, false, here, ok); !errors.Is(err, sidebar.ErrNoWindow) {
		t.Errorf("the window that went: %v, want ErrNoWindow", err)
	}
}

func (w *windows) Front() []string { return *w }

// A window keeps its popup count across a new stream and a daemon restart: one that reports
// seq 7 to a fresh daemon gets popups numbered above it, so quick presses before its next
// report still go on from the popup each asked for.
func TestPopupSeqAboveTheWindowsCount(t *testing.T) {
	o := sidebar.New(&windows{"w"})
	r := sidebar.Report{Waiting: []string{"p", "q", "r"}, Popup: "p", PopupSeq: 7}
	if err := o.Publish("w", r); err != nil {
		t.Fatal(err)
	}
	s := &screen{focused: "a", popup: "p"}
	var got []string
	var seqs []int64
	for range 3 {
		g, err := o.Next("", sidebar.Waiting, false, s.where, s.move)
		if err != nil {
			t.Fatal(err)
		}
		got, seqs = append(got, g.Thread), append(seqs, g.PopupSeq)
	}
	if want := []string{"q", "r", "p"}; !slices.Equal(got, want) {
		t.Errorf("went to %v, want %v", got, want)
	}
	if want := []int64{8, 9, 10}; !slices.Equal(seqs, want) {
		t.Errorf("seqs %v, want %v", seqs, want)
	}
}

// Every window carries out every popup, so each reports the others' seqs as its own: the
// numbers are one count, and a window's press before its report goes on from its own popup.
func TestPopupSeqTwoWindows(t *testing.T) {
	ws := &windows{"a", "b"}
	o := sidebar.New(ws)
	r := sidebar.Report{Waiting: []string{"p", "q", "r"}}
	for _, id := range []string{"a", "b"} {
		if err := o.Publish(id, r); err != nil {
			t.Fatal(err)
		}
	}
	sa, sb := &screen{focused: "x"}, &screen{focused: "x"}
	ga, err := o.Next("a", sidebar.Waiting, false, sa.where, sa.move)
	if err != nil {
		t.Fatal(err)
	}
	// Both windows carried out a's popup and said so.
	shown := sidebar.Report{Waiting: r.Waiting, Popup: ga.Thread, PopupSeq: ga.PopupSeq}
	for _, id := range []string{"a", "b"} {
		if err := o.Publish(id, shown); err != nil {
			t.Fatal(err)
		}
	}
	gb, err := o.Next("b", sidebar.Waiting, false, sb.where, sb.move)
	if err != nil {
		t.Fatal(err)
	}
	if gb.PopupSeq <= ga.PopupSeq {
		t.Fatalf("b's popup seq %d, want above a's %d", gb.PopupSeq, ga.PopupSeq)
	}
	// b presses again before any report: it goes on from the popup it asked for.
	gb2, err := o.Next("b", sidebar.Waiting, false, sb.where, sb.move)
	if err != nil {
		t.Fatal(err)
	}
	if got := []string{ga.Thread, gb.Thread, gb2.Thread}; !slices.Equal(got, []string{"p", "q", "r"}) {
		t.Errorf("went to %v, want p, q, r", got)
	}
	// a, which carried out b's popups too, goes on from the one on screen.
	if err := o.Publish("a", sidebar.Report{Waiting: r.Waiting, Popup: gb2.Thread, PopupSeq: gb2.PopupSeq}); err != nil {
		t.Fatal(err)
	}
	ga2, err := o.Next("a", sidebar.Waiting, false, sa.where, sa.move)
	if err != nil {
		t.Fatal(err)
	}
	if ga2.Thread != "p" || ga2.PopupSeq <= gb2.PopupSeq {
		t.Errorf("a went to %s with seq %d, want p above %d", ga2.Thread, ga2.PopupSeq, gb2.PopupSeq)
	}
}
