// Package gitopstest provides an in-memory gitops.Store for tests of code that consumes
// the gitops store (API handlers, EventService).
package gitopstest

import (
	"context"
	"fmt"

	"github.com/alexwaumann/code-foundry/internal/store/gitops"
	"github.com/alexwaumann/code-foundry/internal/store/operation"
	"github.com/alexwaumann/code-foundry/internal/store/operation/operationtest"
)

// Fake is an in-memory gitops.Store whose operations finish at once (operationtest.Fake).
// Set its maps before use.
type Fake struct {
	*operationtest.Fake
	// Slugs maps a project id or worktree path to its GitHub slug for GitHubSlug.
	Slugs map[string]string
	// LocalOnlyProjects holds the project ids and worktree paths LocalOnly reports true for.
	LocalOnlyProjects map[string]bool
	// BusyDirs holds the directories Busy reports true for.
	BusyDirs map[string]bool
}

var _ gitops.Store = (*Fake)(nil)

// New returns a fake recording its operations in j.
func New(j *operation.Journal) *Fake {
	return &Fake{Fake: operationtest.New(j), Slugs: map[string]string{}, LocalOnlyProjects: map[string]bool{}, BusyDirs: map[string]bool{}}
}

// Fetch implements gitops.Store.
func (f *Fake) Fetch(_ context.Context, o gitops.FetchOptions) (operation.Op, error) {
	call := "Fetch " + o.WorktreePath
	if o.Remote != "" || o.Branch != "" {
		call += fmt.Sprintf(" remote=%q branch=%q", o.Remote, o.Branch)
	}
	return f.Do(operation.KindFetch, o.WorktreePath, call)
}

// Pull implements gitops.Store.
func (f *Fake) Pull(_ context.Context, o gitops.PullOptions) (operation.Op, error) {
	call := fmt.Sprintf("Pull %s rebase=%v", o.WorktreePath, o.Rebase)
	if o.Fetched {
		call += " fetched"
	}
	return f.Do(operation.KindPull, o.WorktreePath, call)
}

// Push implements gitops.Store.
func (f *Fake) Push(_ context.Context, o gitops.PushOptions) (operation.Op, error) {
	return f.Do(operation.KindPush, o.WorktreePath, fmt.Sprintf("Push %s force=%v", o.WorktreePath, o.ForceWithLease))
}

// CreatePR implements gitops.Store.
func (f *Fake) CreatePR(_ context.Context, o gitops.CreatePROptions) (operation.Op, error) {
	return f.Do(operation.KindPRCreate, o.WorktreePath, fmt.Sprintf("CreatePR %s title=%q body=%q draft=%v base=%q", o.WorktreePath, o.Title, o.Body, o.Draft, o.Base))
}

// OpenPR implements gitops.Store.
func (f *Fake) OpenPR(_ context.Context, path string) (operation.Op, error) {
	return f.Do(operation.KindPROpen, path, "OpenPR "+path)
}

// GitHubSlug implements gitops.Store: Slugs[worktreePath], else Slugs[projectID].
func (f *Fake) GitHubSlug(projectID, worktreePath string) string {
	if s, ok := f.Slugs[worktreePath]; ok && worktreePath != "" {
		return s
	}
	return f.Slugs[projectID]
}

// LocalOnly implements gitops.Store: LocalOnlyProjects[worktreePath], else
// LocalOnlyProjects[projectID].
func (f *Fake) LocalOnly(projectID, worktreePath string) bool {
	if worktreePath != "" && f.LocalOnlyProjects[worktreePath] {
		return true
	}
	return f.LocalOnlyProjects[projectID]
}

// Busy implements gitops.Store: BusyDirs.
func (f *Fake) Busy(dir string) bool { return f.BusyDirs[dir] }
