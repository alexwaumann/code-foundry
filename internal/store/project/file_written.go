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
// status read at once.
func (g *Git) FileWritten(path string) {
	if real, err := filepath.EvalSymlinks(path); err == nil {
		path = real
	}
	bus.Publish(g.bus, FileWritten{Path: path})
	if _, w, ok := g.Snapshot().Containing(path); ok {
		g.TouchNow(w.Path)
	}
}
