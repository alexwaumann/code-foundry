// Package netpathtest is a network path that a test sets.
package netpathtest

import "github.com/alexwaumann/code-foundry/internal/netpath"

// Fake is a netpath.Source whose state the test sets: Unknown until Set.
type Fake struct{ netpath.Settable }

var _ netpath.Source = (*Fake)(nil)

// New is a Fake in state s.
func New(s netpath.State) *Fake {
	f := &Fake{}
	f.Set(s)
	return f
}
