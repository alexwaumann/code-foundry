package projecttest

import (
	"context"
	"fmt"

	"github.com/alexwaumann/code-foundry/internal/store/project"
)

// Locatable implements project.Registry: LocatableErr, nil when unset.
func (f *Fake) Locatable(string) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.LocatableErr
}

// Locate implements project.Registry: the project's path, and its worktrees' inside it, become
// path's. It checks only that the path is not another project's; the folder and repository
// rules are the real store's (moved.go), tested there.
func (f *Fake) Locate(_ context.Context, id, path string) (project.Located, error) {
	f.mu.Lock()
	f.Calls = append(f.Calls, "Locate "+id+" "+path)
	if f.Err != nil {
		defer f.mu.Unlock()
		return project.Located{}, f.Err
	}
	r, ok := f.projects[id]
	others := f.snap
	f.mu.Unlock()
	if !ok {
		return project.Located{}, fmt.Errorf("%w: no project %q", project.ErrNotFound, id)
	}
	if others != nil {
		for _, p := range others.Projects {
			if p.ID != id && p.Path == path {
				return project.Located{}, fmt.Errorf("%w: %s is the folder of project %s", project.ErrFailedPrecondition, path, p.Name)
			}
		}
	}
	from := r.Path
	r.Path = path
	r.Worktrees = append([]project.Worktree(nil), r.Worktrees...)
	for i, w := range r.Worktrees {
		r.Worktrees[i].Path = project.MovedPath(w.Path, from, path)
	}
	f.Put(r)
	return project.Located{Project: r}, nil
}
