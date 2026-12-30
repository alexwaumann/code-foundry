package api

import (
	"context"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"connectrpc.com/connect"

	"github.com/alexwaumann/code-foundry/internal/store/plugin"
)

// fakeClock is now, which a test moves on.
type fakeClock struct {
	mu  sync.Mutex
	now time.Time
}

func (c *fakeClock) Now() time.Time {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.now
}

// move moves the clock on by d.
func (c *fakeClock) move(d time.Duration) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.now = c.now.Add(d)
}

func testAsks() (*pageAsks, *fakeClock) {
	c := &fakeClock{now: time.Date(2026, 12, 25, 12, 0, 0, 0, time.UTC)}
	return &pageAsks{now: c.Now}, c
}

// question is a question whose yes counts its runs, and whose no and end count theirs.
type question struct{ yes, no, end atomic.Int32 }

func (q *question) step() pageStep {
	return pageStep{
		question: &plugin.FrontendConfirmation{},
		yes:      func(context.Context) (pageStep, error) { q.yes.Add(1); return pageStep{}, nil },
		no:       func() { q.no.Add(1) },
	}
}

// open asks q for the HTML page page, as who.
func (q *question) open(s *pageAsks, page, who string, afterYes bool, gone ...context.Context) (string, error) {
	return q.openBy(s, pageAsker{page: page, who: who}, afterYes, gone...)
}

func (q *question) openBy(s *pageAsks, by pageAsker, afterYes bool, gone ...context.Context) (string, error) {
	return s.open(askFrom{by: by, gone: gone}, afterYes, q.step(), func() { q.end.Add(1) })
}

// answer is the user's answer to question id, as answerPage gives it.
func answer(t *testing.T, s *pageAsks, id, who string, allow bool) error {
	t.Helper()
	a, err := s.take(id, who, allow)
	if err != nil {
		return err
	}
	if !allow {
		a.declined()
		return nil
	}
	_, err = a.yes(t.Context())
	a.end()
	return err
}

func wantTooOften(t *testing.T, err error, words string) {
	t.Helper()
	if connect.CodeOf(err) != connect.CodeFailedPrecondition || !strings.Contains(err.Error(), words) {
		t.Fatalf("want the page refused (%s), got %v", words, err)
	}
}

func TestPageAsksOneAtATime(t *testing.T) {
	s, _ := testAsks()
	var first, second question
	id, err := first.open(s, "p", "w", false)
	if err != nil {
		t.Fatal(err)
	}
	_, err = second.open(s, "p", "w2", false) // another tab of the same page
	wantTooOften(t, err, "already has a question open")
	if _, err := second.open(s, "other", "w", false); err != nil {
		t.Fatalf("another page asks on its own: %v", err)
	}
	if err := answer(t, s, id, "w", true); err != nil {
		t.Fatal(err)
	}
	if _, err := second.open(s, "p", "w2", false); err != nil {
		t.Fatalf("a yes leaves no gap behind it: %v", err)
	}
	if first.yes.Load() != 1 || first.no.Load() != 0 || first.end.Load() != 1 {
		t.Fatalf("yes, no, end: %d %d %d", first.yes.Load(), first.no.Load(), first.end.Load())
	}
}

func TestPageAsksAfterANo(t *testing.T) {
	s, c := testAsks()
	var q question
	id, _ := q.open(s, "p", "w", false)
	if err := answer(t, s, id, "w", false); err != nil {
		t.Fatal(err)
	}
	if q.no.Load() != 1 || q.end.Load() != 1 || q.yes.Load() != 0 {
		t.Fatalf("yes, no, end: %d %d %d", q.yes.Load(), q.no.Load(), q.end.Load())
	}
	_, err := q.open(s, "p", "w2", false) // the gap is the page's, in every tab
	wantTooOften(t, err, "ask again in 5 s")
	// A no counts as its question ends, before its command hears it.
	id, _ = q.open(s, "p", "w", true)
	a, err := s.take(id, "w", false)
	if err != nil {
		t.Fatal(err)
	}
	_, err = q.open(s, "p", "w2", false)
	wantTooOften(t, err, "ask again in 5 s")
	a.declined()
	c.move(4 * time.Second)
	_, err = q.open(s, "p", "w", false)
	wantTooOften(t, err, "ask again in 1 s")
	if _, err := q.open(s, "p", "w", true); err != nil {
		t.Fatalf("a question asked again after a yes is not held back: %v", err)
	}
}

func TestPageAsksThreeNoesAMinute(t *testing.T) {
	s, c := testAsks()
	var q question
	for range 3 {
		id, err := q.open(s, "p", "w", false)
		if err != nil {
			t.Fatal(err)
		}
		if err := answer(t, s, id, "w", false); err != nil {
			t.Fatal(err)
		}
		c.move(10 * time.Second)
	}
	// The first no is 30 s old: the fourth question waits until it is a minute old.
	_, err := q.open(s, "p", "w", false)
	wantTooOften(t, err, "ask again in 30 s")
	c.move(29 * time.Second)
	_, err = q.open(s, "p", "w", false)
	wantTooOften(t, err, "ask again in 1 s")
	c.move(time.Second)
	if _, err := q.open(s, "p", "w", false); err != nil {
		t.Fatal(err)
	}
}

// A plugin's page asks only after a press of the user's that a no ends, so no no holds its next
// question back: not the user's, nor the page's end. It still has one open at a time.
func TestAPressedPageAsksAfterANo(t *testing.T) {
	s, _ := testAsks()
	mount := pageAsker{page: "m", who: "m", pressed: true}
	var q question
	for n := range 4 {
		id, err := q.openBy(s, mount, false)
		if err != nil {
			t.Fatalf("the question after %d noes: %v", n, err)
		}
		_, err = q.openBy(s, mount, false)
		wantTooOften(t, err, "already has a question open")
		if err := answer(t, s, id, "m", false); err != nil {
			t.Fatal(err)
		}
	}
	page, leave := context.WithCancel(t.Context())
	if _, err := q.openBy(s, mount, false, page); err != nil {
		t.Fatal(err)
	}
	leave()
	for q.end.Load() != 5 {
		time.Sleep(time.Millisecond)
	}
	if _, err := q.openBy(s, mount, false); err != nil {
		t.Fatalf("the question after the page's end: %v", err)
	}
}

// A question waits for the user however long they take, and its yes then runs.
func TestPageAsksWaitForTheUser(t *testing.T) {
	s, c := testAsks()
	var q question
	id, err := q.open(s, "p", "w", false)
	if err != nil {
		t.Fatal(err)
	}
	c.move(24 * time.Hour)
	if q.no.Load() != 0 || q.end.Load() != 0 {
		t.Fatalf("no, end after a day: %d %d", q.no.Load(), q.end.Load())
	}
	if err := answer(t, s, id, "w", true); err != nil {
		t.Fatalf("a yes a day later: %v", err)
	}
	if q.yes.Load() != 1 {
		t.Fatalf("ran %d times", q.yes.Load())
	}
}

// The page that goes ends its question as a no, and the window that shows it hears why.
func TestPageAsksEndWithTheirPage(t *testing.T) {
	s, _ := testAsks()
	type told struct{ id, window, said string }
	heard := make(chan told, 1)
	s.closed = func(id, window, said string) { heard <- told{id, window, said} }
	var gone question
	page, leave := context.WithCancel(t.Context())
	ended := make(chan struct{})
	from := askFrom{by: pageAsker{page: "p", who: "w"}, window: "w1", gone: []context.Context{page}, said: func() string { return "a.html closed, so its question closed." }}
	id, err := s.open(from, false, gone.step(), func() { close(ended) })
	if err != nil {
		t.Fatal(err)
	}
	leave()
	<-ended
	if gone.no.Load() != 1 {
		t.Fatal("the page's going is no no")
	}
	if got, want := <-heard, (told{id, "w1", "a.html closed, so its question closed."}); got != want {
		t.Fatalf("told %+v, want %+v", got, want)
	}
	if err := answer(t, s, id, "w", true); connect.CodeOf(err) != connect.CodeNotFound {
		t.Fatalf("a yes after the page went: %v", err)
	}
	_, err = gone.open(s, "p", "w", false)
	wantTooOften(t, err, "ask again in 5 s")
}

// No question is kept that no window shows: the window that goes and is not kept ends its
// questions as a no, and tells them, should it come back later still; one that went before its
// question opened refuses it. A question that names no window ends with the last one.
func TestPageAsksEndWithTheirWindow(t *testing.T) {
	s, _ := testAsks()
	var mu sync.Mutex
	open := []string{"w1", "w2"}
	s.windows = func() []string {
		mu.Lock()
		defer mu.Unlock()
		return slices.Clone(open)
	}
	setOpen := func(ids ...string) {
		mu.Lock()
		open = ids
		mu.Unlock()
		s.prune()
	}
	var told []string
	s.closed = func(id, window, said string) { told = append(told, window+": "+said) }
	var in1, in2, unnamed question
	id1, err := in1.openBy(s, pageAsker{page: "p1", who: "p1", pressed: true}, false)
	if err != nil {
		t.Fatal(err)
	}
	s.asks[id1].window, s.asks[id1].name = "w1", "Release Notes"
	id2, _ := in2.openBy(s, pageAsker{page: "p2", who: "p2", pressed: true}, false)
	s.asks[id2].window = "w2"
	if _, err := unnamed.openBy(s, pageAsker{page: "p3", who: "p3", pressed: true}, false); err != nil {
		t.Fatal(err)
	}
	setOpen("w2")
	if in1.no.Load() != 1 || in1.end.Load() != 1 || in2.no.Load() != 0 || unnamed.no.Load() != 0 {
		t.Fatalf("noes after w1 went: %d %d %d", in1.no.Load(), in2.no.Load(), unnamed.no.Load())
	}
	if err := answer(t, s, id1, "p1", true); connect.CodeOf(err) != connect.CodeNotFound {
		t.Fatalf("a yes after its window went: %v", err)
	}
	setOpen()
	if in2.no.Load() != 1 || unnamed.no.Load() != 1 {
		t.Fatalf("noes after the last window went: %d %d", in2.no.Load(), unnamed.no.Load())
	}
	slices.Sort(told)
	want := []string{": A question closed while this window was away.", "w1: The question from Release Notes closed while this window was away.", "w2: A question closed while this window was away."}
	if !slices.Equal(told, want) {
		t.Fatalf("told %q, want %q", told, want)
	}
	var late question
	_, err = s.open(askFrom{by: pageAsker{page: "p4", who: "p4"}, window: "w1"}, false, late.step(), func() { late.end.Add(1) })
	if err != errAskWindowGone {
		t.Fatalf("a question for a window that went: %v", err)
	}
}

func TestPageAsksAnsweredOnce(t *testing.T) {
	s, _ := testAsks()
	var q question
	id, _ := q.open(s, "p", "w", false)
	if err := answer(t, s, id, "other", true); connect.CodeOf(err) != connect.CodeNotFound {
		t.Fatalf("another page's answer: %v", err)
	}
	if err := answer(t, s, "pq-none", "w", true); connect.CodeOf(err) != connect.CodeNotFound {
		t.Fatalf("an unknown id: %v", err)
	}
	var wg sync.WaitGroup
	var found atomic.Int32
	for range 8 {
		wg.Go(func() {
			if err := answer(t, s, id, "w", true); err == nil {
				found.Add(1)
			} else if connect.CodeOf(err) != connect.CodeNotFound {
				t.Errorf("a second yes: %v", err)
			}
		})
	}
	wg.Wait()
	if found.Load() != 1 || q.yes.Load() != 1 || q.end.Load() != 1 {
		t.Fatalf("answered %d times, ran %d, ended %d", found.Load(), q.yes.Load(), q.end.Load())
	}
}
