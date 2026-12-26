package project

import (
	"path/filepath"

	"github.com/alexwaumann/code-foundry/internal/bus"
)

// FileWritten is published when the app itself has written a file, in a checkout or not, so
// that who shows the file need not wait for the watcher. A change by anybody else is not
// one. Path is absolute, with its symlinks resolved.
type FileWritten struct{ Path string }

// FileWritten is told of a file the app has written at path. The checkout it is in gets its
// status read at once: what it returns is closed once that is published, and nil for a file
// that is in no checkout.
func (g *Git) FileWritten(path string) (read <-chan struct{}) {
	if real, err := filepath.EvalSymlinks(path); err == nil {
		path = real
	}
	_, w, inCheckout := g.Snapshot().Containing(path)
	key, ok := jobKey{}, false
	if inCheckout {
		key, ok = g.statusKey(w.Path)
	}
	if ok {
		// Before anyone hears of it: the watcher may tell of the write only later (TreeMark).
		g.madeChange(key)
	}
	bus.Publish(g.bus, FileWritten{Path: path})
	if !ok {
		return nil
	}
	g.touch.cancel(key) // this covers a pending debounced one
	return g.sched.requestHigh(key)
}
