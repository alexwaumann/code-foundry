package api

import (
	"cmp"
	"slices"
	"sync"

	"github.com/alexwaumann/code-foundry/internal/bus"
	"github.com/alexwaumann/code-foundry/internal/store/project"
)

// projectList is the ProjectSnapshots the filesystem and events tests use: projects put
// there, and nothing that acts on one.
type projectList struct {
	bus  *bus.Bus // Put publishes there; may be nil
	mu   sync.Mutex
	list []project.Project
}

var _ ProjectSnapshots = (*projectList)(nil)

func (l *projectList) Snapshot() *project.Snapshot {
	l.mu.Lock()
	defer l.mu.Unlock()
	return &project.Snapshot{Projects: slices.Clone(l.list)}
}

// Put adds p, or replaces the one with its id, and publishes ProjectUpdated.
func (l *projectList) Put(p project.Project) {
	l.mu.Lock()
	l.list = append(slices.DeleteFunc(l.list, func(q project.Project) bool { return q.ID == p.ID }), p)
	slices.SortFunc(l.list, func(a, b project.Project) int { return cmp.Compare(a.Name+a.Path, b.Name+b.Path) })
	l.mu.Unlock()
	l.publish(project.ProjectUpdated{Project: p})
}

func (l *projectList) publish(ev project.Event) {
	if l.bus != nil {
		bus.Publish(l.bus, ev)
	}
}
