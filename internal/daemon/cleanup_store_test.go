package daemon

import (
	"context"
	"fmt"
	"slices"
	"sync"

	"github.com/alexwaumann/code-foundry/internal/store/project"
)

// cleanupProjects is a project.CleanupStore and nothing more.
type cleanupProjects struct {
	mu   sync.Mutex
	list []project.Project
	// removes are RemoveWorktree's calls.
	removes []project.RemoveWorktreeOptions
}

var _ project.CleanupStore = (*cleanupProjects)(nil)

// Put adds p.
func (c *cleanupProjects) Put(p project.Project) { c.list = append(c.list, p) }

func (c *cleanupProjects) Snapshot() *project.Snapshot {
	c.mu.Lock()
	defer c.mu.Unlock()
	return &project.Snapshot{Projects: slices.Clone(c.list)}
}

func (c *cleanupProjects) Refresh(context.Context, string) error { return nil }

func (c *cleanupProjects) RemoveWorktree(_ context.Context, o project.RemoveWorktreeOptions) error {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.removes = append(c.removes, o)
	for i, p := range c.list {
		j := slices.IndexFunc(p.Worktrees, func(w project.Worktree) bool { return p.ID == o.ProjectID && w.Path == o.Path })
		if j >= 0 {
			c.list[i].Worktrees = slices.Delete(slices.Clone(p.Worktrees), j, j+1)
			return nil
		}
	}
	return fmt.Errorf("%w: no worktree %q", project.ErrNotFound, o.Path)
}

// removed are the paths RemoveWorktree was called with, sorted.
func (c *cleanupProjects) removed() []string {
	c.mu.Lock()
	defer c.mu.Unlock()
	var out []string
	for _, o := range c.removes {
		out = append(out, o.Path)
	}
	slices.Sort(out)
	return out
}
