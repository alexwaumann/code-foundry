package api

import (
	"context"
	"crypto/rand"
	"errors"
	"fmt"
	"slices"
	"sync"
	"time"

	"connectrpc.com/connect"

	"github.com/alexwaumann/code-foundry/internal/refuse"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// How often a page may ask. A question of an HTML page that ends without a yes (a no, or the page
// gone) holds the page's next one back pageAskGap, and pageAskNoes of them in a minute until the
// oldest is a minute old. A yes holds nothing back. A plugin's page has no such wait
// (pageAsker.pressed).
const (
	pageAskGap  = 5 * time.Second
	pageAskNoes = 3
)

// pageAsks are the questions that pages' acts wait on (CommandService.Invoke with a page and a
// gesture), each until the window's answer, however long the user takes. They are kept in memory
// only: a page does not outlive the daemon, nor its question the page or the window that shows
// it. Only the window's credential names a page, so nothing else can answer one, and nothing
// lists them.
type pageAsks struct {
	now func() time.Time
	// windows are the windows that may show a question: those open now, and those that lost the
	// daemon a moment ago and may come back (Clients.Kept). Nil: not known, and a question ends
	// only with its page.
	windows func() []string
	// closed tells window that the daemon ended its question id unanswered because its page or
	// the window itself went, with what the app says of it there (ShowView dialog.close). A window
	// that comes back after that hears it on the resumed stream. Nil: nobody is told.
	closed func(id, window, said string)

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

// askFrom is where a question comes from, and what ends it unanswered.
type askFrom struct {
	// by is the page that asked it: for an HTML page its count is the resolved path's, the same in
	// each of its tabs, and who also names the document. A plugin's page counts by its mount.
	by pageAsker
	// window is the one that shows the question (InvokeCommandRequest.window), "" for one not
	// named: that question ends when no window is open.
	window string
	// gone end the question as a no: the page's trust, its held view, its mount.
	gone []context.Context
	// said is what the app tells the user when gone ends the question while its dialog is up:
	// "Release Notes stopped, so its question closed."
	said func() string
	// name is the page's, as the app names it when its window was away too long and comes back
	// to find the question ended: "" for none.
	name string
}

// pageAsk is one question of a page.
type pageAsk struct {
	id string
	askFrom
	// yes runs what the user was asked about and no tells that they did not want it. end lets go
	// of what the question held, after either.
	yes func(context.Context) (pageStep, error)
	no  func()
	end func()
	// stop the watches of gone.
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
	return &pageAsks{now: time.Now}
}

// errAskWindowGone is a question whose window closed before it opened: nobody would see it.
// It may pass in a window that is open then.
var errAskWindowGone = refuse.Said(pageapi.Unavailable, errors.New("the window that showed the page closed before its question opened"))

// open puts the question q of a page before the user. afterYes: the user said yes to it a moment
// ago, and what it was about has changed since, so that it is asked again however soon.
func (s *pageAsks) open(from askFrom, afterYes bool, q pageStep, end func()) (string, error) {
	s.mu.Lock()
	now := s.now()
	c := s.countLocked(from.by.page, now)
	if c.open != "" {
		s.mu.Unlock()
		return "", asksTooOften("this page already has a question open; wait for the answer")
	}
	if wait := c.wait(now); wait > 0 && !afterYes {
		s.mu.Unlock()
		return "", asksTooOften(fmt.Sprintf("this page is asking too often; ask again in %d s", int((wait+time.Second-1)/time.Second)))
	}
	if !s.shownLocked(from.window) {
		s.mu.Unlock()
		return "", errAskWindowGone
	}
	a := &pageAsk{id: "pq-" + rand.Text(), askFrom: from, yes: q.yes, no: q.no, end: end}
	c.open = a.id
	if s.asks == nil {
		s.asks = map[string]*pageAsk{}
	}
	s.asks[a.id] = a
	for _, g := range from.gone {
		a.stop = append(a.stop, context.AfterFunc(g, func() { s.withdraw(a.id) }))
	}
	s.mu.Unlock()
	return a.id, nil
}

// shownLocked reports whether window is open to show a question: any window for "". Callers hold
// s.mu.
func (s *pageAsks) shownLocked(window string) bool {
	if s.windows == nil {
		return true
	}
	open := s.windows()
	if window == "" {
		return len(open) > 0
	}
	return slices.Contains(open, window)
}

// prune ends the questions whose window went and did not come back, as a no: no other window
// shows them. The windows call it as they come and go, and as the grace of one that went ends
// (Clients.OnChange). The window is told, should it come back later still.
func (s *pageAsks) prune() {
	s.mu.Lock()
	var gone []string
	for id, a := range s.asks {
		if !s.shownLocked(a.window) {
			gone = append(gone, id)
		}
	}
	s.mu.Unlock()
	for _, id := range gone {
		s.withdrawAway(id)
	}
}

// withdrawAway ends question id because its window was away too long.
func (s *pageAsks) withdrawAway(id string) {
	s.end(id, func(a *pageAsk) string {
		if a.name == "" {
			return "A question closed while this window was away."
		}
		return "The question from " + a.name + " closed while this window was away."
	})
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

// withdraw ends question id unanswered, as a no: its page went. The window hears why, as a.said
// says it.
func (s *pageAsks) withdraw(id string) {
	s.end(id, func(a *pageAsk) string {
		if a.said == nil {
			return ""
		}
		return a.said()
	})
}

// end ends question id unanswered, as a no, and tells its window what said gives.
func (s *pageAsks) end(id string, said func(*pageAsk) string) {
	s.mu.Lock()
	a := s.asks[id]
	if a == nil {
		s.mu.Unlock()
		return
	}
	s.closeLocked(a, true)
	closed := s.closed
	s.mu.Unlock()
	if closed != nil {
		closed(a.id, a.window, said(a))
	}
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
