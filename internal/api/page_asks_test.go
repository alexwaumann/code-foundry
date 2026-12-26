package api

import (
	"context"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"connectrpc.com/connect"

	"github.com/alexwaumann/code-foundry/internal/store/plugin"
)

// fakeClock is now and its timers, which fire as it is moved on.
type fakeClock struct {
	mu     sync.Mutex
	now    time.Time
	timers []*fakeTimer
}

type fakeTimer struct {
	at      time.Time
	f       func()
	stopped bool
}

func (c *fakeClock) Now() time.Time {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.now
}

func (c *fakeClock) after(d time.Duration, f func()) func() bool {
	c.mu.Lock()
	defer c.mu.Unlock()
	t := &fakeTimer{at: c.now.Add(d), f: f}
	c.timers = append(c.timers, t)
	return func() bool {
		c.mu.Lock()
		defer c.mu.Unlock()
		was := !t.stopped
		t.stopped = true
		return was
	}
}

// move moves the clock on by d, and runs what is due.
func (c *fakeClock) move(d time.Duration) {
	c.mu.Lock()
	c.now = c.now.Add(d)
	var due []func()
	for _, t := range c.timers {
		if !t.stopped && !t.at.After(c.now) {
			t.stopped = true
			due = append(due, t.f)
		}
	}
	c.mu.Unlock()
	for _, f := range due {
		f()
	}
}

func testAsks() (*pageAsks, *fakeClock) {
	c := &fakeClock{now: time.Date(2026, 12, 25, 12, 0, 0, 0, time.UTC)}
	return &pageAsks{now: c.Now, after: c.after}, c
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
	id, _, err := s.open(by, afterYes, q.step(), func() { q.end.Add(1) }, gone...)
	return id, err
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
// question back: not the user's, nor the time's, nor the page's end. It still has one open at a
// time.
func TestAPressedPageAsksAfterANo(t *testing.T) {
	s, c := testAsks()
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
	if _, err := q.openBy(s, mount, false); err != nil {
		t.Fatal(err)
	}
	c.move(pageAskTime)
	if q.no.Load() != 5 {
		t.Fatalf("noes: %d, want the time's too", q.no.Load())
	}
	page, leave := context.WithCancel(t.Context())
	if _, err := q.openBy(s, mount, false, page); err != nil {
		t.Fatalf("the question after the time's no: %v", err)
	}
	leave()
	for q.end.Load() != 6 {
		time.Sleep(time.Millisecond)
	}
	if _, err := q.openBy(s, mount, false); err != nil {
		t.Fatalf("the question after the page's end: %v", err)
	}
}

func TestPageAsksEndUnanswered(t *testing.T) {
	s, c := testAsks()
	var timed question
	id, err := timed.open(s, "p", "w", false)
	if err != nil {
		t.Fatal(err)
	}
	c.move(pageAskTime - time.Second)
	if timed.no.Load() != 0 {
		t.Fatal("ended before its time")
	}
	c.move(time.Second)
	if timed.no.Load() != 1 || timed.end.Load() != 1 {
		t.Fatalf("no, end after its time: %d %d", timed.no.Load(), timed.end.Load())
	}
	if err := answer(t, s, id, "w", true); connect.CodeOf(err) != connect.CodeNotFound {
		t.Fatalf("a yes after the time: %v", err)
	}
	_, err = timed.open(s, "p", "w", false)
	wantTooOften(t, err, "ask again in 5 s") // an end in time is a no

	s, _ = testAsks()
	var gone question
	page, leave := context.WithCancel(t.Context())
	ended := make(chan struct{})
	id, _, err = s.open(pageAsker{page: "p", who: "w"}, false, gone.step(), func() { close(ended) }, page)
	if err != nil {
		t.Fatal(err)
	}
	leave()
	<-ended
	if gone.no.Load() != 1 {
		t.Fatal("the page's going is no no")
	}
	if err := answer(t, s, id, "w", true); connect.CodeOf(err) != connect.CodeNotFound {
		t.Fatalf("a yes after the page went: %v", err)
	}
	_, err = gone.open(s, "p", "w", false)
	wantTooOften(t, err, "ask again in 5 s")
}

// A mounted page lets go of its bound yes 2 minutes after the call began, before the question
// opened: the question ends then, and says so, so that a yes in its last moment finds it.
func TestPageAsksEndWithTheirYes(t *testing.T) {
	s, c := testAsks()
	var q question
	step := q.step()
	step.question.Expires = c.Now().Add(pageAskTime - 10*time.Second)
	id, expires, err := s.open(pageAsker{page: "p", who: "w"}, false, step, func() { q.end.Add(1) })
	if err != nil || !expires.Equal(step.question.Expires) {
		t.Fatalf("shows %v, want %v: %v", expires, step.question.Expires, err)
	}
	c.move(pageAskTime - 10*time.Second)
	if q.no.Load() != 1 || q.end.Load() != 1 {
		t.Fatalf("no, end when the yes went: %d %d", q.no.Load(), q.end.Load())
	}
	if err := answer(t, s, id, "w", true); connect.CodeOf(err) != connect.CodeNotFound {
		t.Fatalf("a yes after the time: %v", err)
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
