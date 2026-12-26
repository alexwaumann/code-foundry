package api

import (
	"context"
	"crypto/rand"
	"errors"
	"fmt"
	"sync"
	"time"

	"connectrpc.com/connect"

	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// How long a page's question waits for the user, and how often a page may ask. A question of an
// HTML page that ends without a yes (a no, or no answer in time, or the page gone) holds the
// page's next one back pageAskGap, and pageAskNoes of them in a minute until the oldest is a
// minute old. A yes holds nothing back. A plugin's page has no such wait (pageAsker.pressed).
const (
	pageAskTime = 2 * time.Minute
	pageAskGap  = 5 * time.Second
	pageAskNoes = 3
)

// pageAsks are the questions that pages' acts wait on (CommandService.Invoke with a page and a
// gesture), each until the window's answer. They are kept in memory only: a page does not
// outlive the daemon, nor its question the page. Only the window's credential names a page, so
// nothing else can answer one, and nothing lists them.
type pageAsks struct {
	now func() time.Time
	// after calls f after d unless the stop it returns is called first (time.AfterFunc).
	after func(d time.Duration, f func()) (stop func() bool)

	mu    sync.Mutex
	asks  map[string]*pageAsk
	pages map[string]*pageAskCount
}

// pageAsker is the page that asks: page is whose count its questions are in, who the page that
// may answer them.
type pageAsker struct {
	page, who string
	// pressed: the page asks only after a press of the user's that the window saw and that a no
	// ends (PageGesture), as a plugin's page does, so its noes hold nothing back: a page cannot
	// nag without the user. An HTML page in a frame has only what bridge.js says of its press,
	// and keeps the wait.
	pressed bool
}

// pageAsk is one question of a page.
type pageAsk struct {
	id string
	// by is the page that asked it: for an HTML page its count is the resolved path's, the same in
	// each of its tabs, and who also names the document. A plugin's page counts by its mount.
	by      pageAsker
	expires time.Time
	// yes runs what the user was asked about and no tells that they did not want it. end lets go
	// of what the question held, after either.
	yes func(context.Context) (pageStep, error)
	no  func()
	end func()
	// gone end the question as a no: the page's trust, its held view, its mount.
	gone []context.Context
	// stop the timer and the watches of gone.
	stop []func() bool
}

type pageAskCount struct {
	// open is the id of the page's open question, "" for none.
	open string
	// noes are when its questions ended without a yes, in the last minute.
	noes []time.Time
}

// pageStep is one step of a page's act: what it did, or its question.
type pageStep struct {
	result plugin.ActionResult
	// ran is the act that gave result, for the reply's settled number (page_settled.go).
	ran *actRun
	// question, when set, is what the user is asked first: nothing has run. yes is the call
	// that they are asked about, and no tells that they did not want it.
	question *plugin.FrontendConfirmation
	yes      func(context.Context) (pageStep, error)
	no       func()
}

func newPageAsks() *pageAsks {
	return &pageAsks{now: time.Now, after: func(d time.Duration, f func()) func() bool { return time.AfterFunc(d, f).Stop }}
}

// open puts the question q of page before the user. afterYes: the user said yes to it a moment
// ago, and what it was about has changed since, so that it is asked again however soon.
func (s *pageAsks) open(by pageAsker, afterYes bool, q pageStep, end func(), gone ...context.Context) (string, time.Time, error) {
	s.mu.Lock()
	now := s.now()
	c := s.countLocked(by.page, now)
	if c.open != "" {
		s.mu.Unlock()
		return "", time.Time{}, asksTooOften("this page already has a question open; wait for the answer")
	}
	if wait := c.wait(now); wait > 0 && !afterYes {
		s.mu.Unlock()
		return "", time.Time{}, asksTooOften(fmt.Sprintf("this page is asking too often; ask again in %d s", int((wait+time.Second-1)/time.Second)))
	}
	// It ends with what it would run: a mounted page lets go of its bound yes in time of its own.
	expires := now.Add(pageAskTime)
	if e := q.question.Expires; !e.IsZero() && e.Before(expires) {
		expires = e
	}
	a := &pageAsk{id: "pq-" + rand.Text(), by: by, expires: expires, yes: q.yes, no: q.no, end: end, gone: gone}
	c.open = a.id
	if s.asks == nil {
		s.asks = map[string]*pageAsk{}
	}
	s.asks[a.id] = a
	a.stop = append(a.stop, s.after(expires.Sub(now), func() { s.withdraw(a.id) }))
	for _, g := range gone {
		a.stop = append(a.stop, context.AfterFunc(g, func() { s.withdraw(a.id) }))
	}
	s.mu.Unlock()
	return a.id, a.expires, nil
}

// take is question id for its answer, once: who must be the page that asked it. allow is the
// answer: a no counts as the question ends, so that no question of the page's opens in between
// without its wait.
func (s *pageAsks) take(id, who string, allow bool) (*pageAsk, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	a := s.asks[id]
	if a == nil || a.by.who != who {
		return nil, connect.NewError(connect.CodeNotFound, errors.New("this page has no question open with that id: it was answered, or it ended"))
	}
	s.closeLocked(a, !allow)
	return a, nil
}

// declined tells a's command that the user did not want it, after take or withdraw.
func (a *pageAsk) declined() {
	a.no()
	a.end()
}

// withdraw ends question id unanswered, as a no: it was not answered in time, or the page went.
func (s *pageAsks) withdraw(id string) {
	s.mu.Lock()
	a := s.asks[id]
	if a == nil {
		s.mu.Unlock()
		return
	}
	s.closeLocked(a, true)
	s.mu.Unlock()
	a.declined()
}

// closeLocked takes a out of the open questions, counting it as a no when no is set. Callers hold
// s.mu.
func (s *pageAsks) closeLocked(a *pageAsk, no bool) {
	delete(s.asks, a.id)
	if no && !a.by.pressed {
		now := s.now()
		c := s.countLocked(a.by.page, now)
		c.noes = append(c.noes, now)
	}
	if c := s.pages[a.by.page]; c != nil && c.open == a.id {
		c.open = ""
		if len(c.noes) == 0 {
			delete(s.pages, a.by.page)
		}
	}
	for _, stop := range a.stop {
		stop()
	}
}

// countLocked is page's count, without what is older than a minute. Callers hold s.mu.
func (s *pageAsks) countLocked(page string, now time.Time) *pageAskCount {
	if s.pages == nil {
		s.pages = map[string]*pageAskCount{}
	}
	c := s.pages[page]
	if c == nil {
		c = &pageAskCount{}
		s.pages[page] = c
	}
	for len(c.noes) > 0 && now.Sub(c.noes[0]) >= time.Minute {
		c.noes = c.noes[1:]
	}
	return c
}

// wait is how long the page waits before its next question.
func (c *pageAskCount) wait(now time.Time) time.Duration {
	var wait time.Duration
	if n := len(c.noes); n > 0 {
		wait = c.noes[n-1].Add(pageAskGap).Sub(now)
		if n >= pageAskNoes {
			wait = max(wait, c.noes[n-pageAskNoes].Add(time.Minute).Sub(now))
		}
	}
	return wait
}

func asksTooOften(why string) error {
	return pageCallError(fmt.Errorf("%w: %w", plugin.ErrFailedPrecondition, pageapi.Errorf(pageapi.Unavailable, "%s", why)))
}
