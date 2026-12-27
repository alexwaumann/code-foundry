package main

import (
	"time"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
)

// What the menu bar item asks of the hold key: a hands-free dictation with no key pressed, its
// end, a pause of the key, and which Escape is the menu's own.

// holdStatus is what the menu shows of the hold key.
type holdStatus struct {
	// Running: a dictation that Stop would end: hands-free, or a composer's or a script's session.
	Running bool
	// Paused: the user paused the hold key.
	Paused bool
	// Trusted: macOS lets the app hear the key, and paste.
	Trusted bool
}

// status is the state as of the loop's last step. Safe from any goroutine.
func (s *holdService) status() holdStatus {
	if st := s.shown.Load(); st != nil {
		return *st
	}
	return holdStatus{}
}

// publish keeps status right; the loop calls it before it waits.
func (s *holdService) publish() {
	st := holdStatus{
		Running: s.current != nil && s.current.handsFree || s.openSession() != "",
		Paused:  s.paused,
		Trusted: s.trusted,
	}
	if st != s.status() {
		s.shown.Store(&st)
	}
}

// ask has fn run in the loop.
func (s *holdService) ask(fn func()) {
	select {
	case s.asks <- fn:
	case <-s.ctx.Done():
	}
}

// menuShown is told that our menu opened or closed, on the main thread, which must not wait: a loop
// that far behind misses it, and an Escape is then taken for the dictation's.
func (s *holdService) menuShown(open bool, at time.Duration) {
	select {
	case s.asks <- func() { s.menuOpen(open, at) }:
	default:
	}
}

// openSession is the open session that no hold of the host's runs: a composer's, whoever started
// it there, or a script's. "" for none, and for one that is ending.
func (s *holdService) openSession() string {
	if s.conn == nil || s.snap.GetState() != v1.DictationState_DICTATION_STATE_LISTENING {
		return ""
	}
	sess := s.snap.GetSession()
	if sess.GetClientId() == overlayClientID || sess.GetStopping() {
		return ""
	}
	return sess.GetId()
}

// startHandsFree is Start dictation at the time at on the tap's clock: what a double tap does, with
// nothing pressed. It does nothing while a dictation runs.
func (s *holdService) startHandsFree(at time.Duration) {
	// The menu took a click, and with the key paused no tap has heard it.
	s.inputs.Add(1)
	if s.current != nil || s.openSession() != "" {
		return
	}
	for _, r := range s.hold.start(at) {
		s.act(r)
	}
}

// stopHandsFree is Stop dictation: what the ending tap does. A session that is not the hold key's
// ends too, and its words go to whoever has it.
func (s *holdService) stopHandsFree(at time.Duration) {
	s.inputs.Add(1)
	if s.current != nil {
		for _, r := range s.hold.stop(at) {
			s.act(r)
		}
		return
	}
	if id := s.openSession(); id != "" {
		conn := s.conn
		go func() {
			if err := conn.Finish(s.ctx, id); err != nil {
				s.log.Warn("dictation: stop the session", "err", err)
			}
		}()
	}
}

// pause stops listening for the hold key, or listens again. A hands-free dictation lands first, as
// nothing would hear the tap that ends it.
func (s *holdService) pause(on bool, now time.Time) {
	if on == s.paused || on && !s.snap.GetEnabled() {
		return
	}
	s.paused = on
	s.inputs.Add(1) // keys went by unheard, or will
	s.check(now)
}

// menuOpen: our menu opened or closed, at the time at on the tap's clock. An Escape while it is
// open closes it, and must not also drop the dictation the user may have opened it to stop.
func (s *holdService) menuOpen(open bool, at time.Duration) {
	if s.menu.open = open; open {
		s.menu.from = at
		if r := s.current; r != nil {
			r.setMenuOpen(true)
			s.leaveEscape(r)
		}
		return
	}
	s.menu.till = at
	if r := s.current; r != nil {
		r.setMenuOpen(false)
		if holdRoute(r.route.Load()) != routeNowhere {
			s.takeEscape(r)
		}
	}
}

func (r *holdRun) setMenuOpen(open bool) {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.menuOpen = open
}

// menuTime is when our menu was last open.
type menuTime struct {
	open       bool
	from, till time.Duration
}

// has reports whether ev is an Escape for the menu.
func (m menuTime) has(ev altEvent) bool {
	return ev.Kind == altEventKeyDown && ev.KeyCode == keyCodeEscape && ev.At >= m.from && (m.open || ev.At <= m.till)
}
