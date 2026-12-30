package api

import (
	"slices"
	"sync"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/command"
)

// How much MissedCloses keeps: a window that never comes back leaves no more than this behind.
const (
	missedWindows = 16
	missedPerWin  = 32
)

// MissedCloses is an Emitter that keeps each dialog.close for a window without a stream, and
// sends it again once that window's stream joins. A resumed events stream replays no intent
// (uiSource), so a window that was away when its question or dialog ended, as one that stayed
// away past its grace (Clients.Kept), would come back to a dialog whose answer goes nowhere: told
// again, it closes it with a word of why.
type MissedCloses struct {
	emit  command.Emitter
	front func() []string

	mu sync.Mutex
	// byWindow are the closes kept for each window, and order the windows, oldest first.
	byWindow map[string][]*v1.UiIntent
	order    []string
}

// NewMissedCloses wraps emit for the windows of clients, and sends a window what it missed when
// it comes back (Clients.OnChange). stop ends that.
func NewMissedCloses(clients *Clients, emit command.Emitter) (m *MissedCloses, stop func()) {
	m = &MissedCloses{emit: emit, front: clients.Front, byWindow: map[string][]*v1.UiIntent{}}
	return m, clients.OnChange(m.flush)
}

// Emit implements command.Emitter.
func (m *MissedCloses) Emit(intent *v1.UiIntent) int {
	if v := intent.GetShowView(); v != nil && v.GetName() == command.ViewDialogClose {
		if w := v.GetParams()["window"]; w != "" && !slices.Contains(m.front(), w) {
			m.keep(w, intent)
		}
	}
	return m.emit.Emit(intent)
}

// Windows implements command.Emitter.
func (m *MissedCloses) Windows() int { return m.emit.Windows() }

func (m *MissedCloses) keep(window string, intent *v1.UiIntent) {
	m.mu.Lock()
	defer m.mu.Unlock()
	kept, known := m.byWindow[window]
	if !known {
		m.order = append(m.order, window)
		if len(m.order) > missedWindows {
			delete(m.byWindow, m.order[0])
			m.order = m.order[1:]
		}
	}
	if len(kept) >= missedPerWin {
		kept = kept[1:]
	}
	m.byWindow[window] = append(kept, intent)
}

// flush sends each window that has a stream again what it missed. It runs as a window's stream
// joins, after the stream joined the events hub, so the stream gets it.
func (m *MissedCloses) flush() {
	front := m.front()
	m.mu.Lock()
	var send []*v1.UiIntent
	for _, w := range front {
		if kept, ok := m.byWindow[w]; ok {
			send = append(send, kept...)
			delete(m.byWindow, w)
			m.order = slices.DeleteFunc(m.order, func(o string) bool { return o == w })
		}
	}
	m.mu.Unlock()
	for _, intent := range send {
		m.emit.Emit(intent)
	}
}
