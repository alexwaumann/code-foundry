package gh

import (
	"testing"

	"github.com/alexwaumann/code-foundry/internal/bus"
)

// FastPollWorld is fastPollWorld for tests with the daemon's handlers, which import gh.
type FastPollWorld struct{ w fastPollWorld }

func NewFastPollWorld(t *testing.T) FastPollWorld { return FastPollWorld{newFastPollWorld(t)} }

func (w FastPollWorld) Store() *Store { return w.w.s }
func (w FastPollWorld) Bus() *bus.Bus { return w.w.b }

// FastPoll has n of the twelve checks of o/r#1 passed and the fast poll see it.
func (w FastPollWorld) FastPoll(t *testing.T, n int) {
	w.w.passed(n)
	onWorker(t, w.w.s, w.w.s.hotPoll)
}
