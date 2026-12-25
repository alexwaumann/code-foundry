// Package netpath is whether the Mac is online, as macOS itself says: the network path of
// Network.framework's path monitor, the same answer the system's own apps go by. It sends
// nothing out: no ping to anybody, no lookup. A path that macOS calls satisfied is online;
// one that needs a connection first (a VPN on demand, a dial-up) or that it calls
// unsatisfied is offline.
package netpath

import (
	"slices"
	"sync"
)

// State is whether the Mac is online.
type State string

const (
	Online  State = "online"
	Offline State = "offline"
	// Unknown is before macOS first answered, or a build that cannot ask it.
	Unknown State = "unknown"
)

// Source is whether the Mac is online, and when that changes. *Monitor implements it, and
// netpathtest.Fake for a test.
type Source interface {
	State() State
	// Changed calls fn, on a goroutine of its own, after each change of State, until stop is
	// called.
	Changed(fn func()) (stop func())
}

// watchers keeps a state and calls its watchers when it changes. Monitor and netpathtest.Fake
// are each one.
type watchers struct {
	mu    sync.Mutex
	state State
	fns   []*func()
}

// State is the last state set, Unknown before any.
func (w *watchers) State() State {
	w.mu.Lock()
	defer w.mu.Unlock()
	if w.state == "" {
		return Unknown
	}
	return w.state
}

func (w *watchers) Changed(fn func()) (stop func()) {
	w.mu.Lock()
	defer w.mu.Unlock()
	p := &fn
	w.fns = append(w.fns, p)
	return func() {
		w.mu.Lock()
		defer w.mu.Unlock()
		w.fns = slices.DeleteFunc(w.fns, func(q *func()) bool { return q == p })
	}
}

// set records s and calls the watchers when it differs from the last state.
func (w *watchers) set(s State) {
	w.mu.Lock()
	if w.state == s {
		w.mu.Unlock()
		return
	}
	w.state = s
	fns := slices.Clone(w.fns)
	w.mu.Unlock()
	for _, fn := range fns {
		go (*fn)()
	}
}

// Settable is a Source whose state its owner sets: netpathtest.Fake, or what follows another
// source.
type Settable struct{ watchers }

var _ Source = (*Settable)(nil)

// Set records s; the watchers hear of it when it differs from the last state.
func (s *Settable) Set(state State) { s.set(state) }

// Monitor is macOS's network path, followed from Start until Close.
type Monitor struct {
	watchers
	stop func()
	once sync.Once
}

var _ Source = (*Monitor)(nil)

// Start follows the network path. Its first answer comes from macOS a moment later; until
// then State is Unknown. A build without cgo stays Unknown.
func Start() *Monitor {
	m := &Monitor{}
	m.stop = startPath(m.set)
	return m
}

// Close stops following the path. State keeps the last answer.
func (m *Monitor) Close() { m.once.Do(m.stop) }
