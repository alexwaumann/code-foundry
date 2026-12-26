package api

import (
	"context"
	"sync"
	"time"
)

// A page's act tells the page what it did only once the page's watches show it
// (plugin.Manager.SettlePageWatches). The window used to ask for that with DataService.Settle after
// the act's reply; with InvokeCommandRequest.settle the reply carries it, which saves the window
// a round trip on every act. What it waits for is the same: Settle's number, from the moment the
// act ran.

// actRun is a page's act that ran: its operation, and when it began to run, after the user's
// yes if it asked first.
type actRun struct {
	name  string
	began time.Time
}

// pageSessions are the sessions of the pages' watches that are open (DataService.Watch), each
// with the page that it is of, as the act's who names it (htmlWho, pluginWho). An act's reply
// settles only a session of its own page: the window's credential is heard for every page, and a
// session of another one would hold the reply for what that page shows.
type pageSessions struct {
	mu sync.Mutex
	of map[string]*pageSession
}

type pageSession struct{ who string }

// hold records that session is of who, until release. A session that is held already stays as it
// is: the store refuses the second stream of one name, and the first one's page keeps it.
func (s *pageSessions) hold(session, who string) (release func()) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if session == "" || s.of[session] != nil {
		return func() {}
	}
	if s.of == nil {
		s.of = make(map[string]*pageSession)
	}
	mine := &pageSession{who: who}
	s.of[session] = mine
	return func() {
		s.mu.Lock()
		defer s.mu.Unlock()
		if s.of[session] == mine {
			delete(s.of, session)
		}
	}
}

// whose is the page that session is of, "" for none that is open.
func (s *pageSessions) whose(session string) string {
	s.mu.Lock()
	defer s.mu.Unlock()
	if p := s.of[session]; p != nil {
		return p.who
	}
	return ""
}

// actSettled is the number for the reply of the act ran of the page who (InvokeCommandResponse.
// settled): what Settle answers for it by the watches of session. Nil, and the window asks Settle,
// when nothing ran, no session is named, or it is not one of who's: the act has run by then, and
// its result reaches the page whatever this says.
func (h *Page) actSettled(ctx context.Context, session, who string, ran *actRun) *uint64 {
	if ran == nil || session == "" || h.sessions.whose(session) != who || h.needPlugins() != nil {
		return nil
	}
	number, err := h.plugins.surfaces.SettlePageWatches(ctx, session, ran.began, ran.name)
	if err != nil {
		return nil
	}
	return &number
}
