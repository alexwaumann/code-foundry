package projecttest

import (
	"sync"

	"github.com/alexwaumann/code-foundry/internal/bus"
	"github.com/alexwaumann/code-foundry/internal/store/project"
)

// GitStatuses is a project.GitStatusReader with the values a test gives it.
type GitStatuses struct {
	bus *bus.Bus

	mu    sync.Mutex
	reads int
	byID  map[string]project.GitStatus
}

var _ project.GitStatusReader = (*GitStatuses)(nil)

// NewGitStatuses has no projects. Set and Remove are published on b.
func NewGitStatuses(b *bus.Bus) *GitStatuses {
	return &GitStatuses{bus: b, byID: map[string]project.GitStatus{}}
}

// GitStatus implements project.GitStatusReader.
func (g *GitStatuses) GitStatus(id string) (project.GitStatus, bool) {
	g.mu.Lock()
	defer g.mu.Unlock()
	g.reads++
	st, ok := g.byID[id]
	return st, ok
}

// Reads is how often GitStatus was called.
func (g *GitStatuses) Reads() int {
	g.mu.Lock()
	defer g.mu.Unlock()
	return g.reads
}

// Set registers project id, or changes its status.
func (g *GitStatuses) Set(id string, st project.GitStatus) {
	g.mu.Lock()
	g.byID[id] = st
	g.mu.Unlock()
	bus.Publish(g.bus, project.GitStatusChanged{ProjectID: id})
}

// Remove unregisters project id.
func (g *GitStatuses) Remove(id string) {
	g.mu.Lock()
	delete(g.byID, id)
	g.mu.Unlock()
	bus.Publish(g.bus, project.GitStatusChanged{ProjectID: id})
}
