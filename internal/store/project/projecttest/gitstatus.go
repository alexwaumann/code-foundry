package projecttest

import (
	"cmp"
	"context"
	"sync"

	"github.com/alexwaumann/code-foundry/internal/bus"
	"github.com/alexwaumann/code-foundry/internal/store/project"
)

// GitStatuses is a project.CheckoutReader with the values a test gives it.
type GitStatuses struct {
	// Each answers the method of its name. Without one that finds nothing. Set them before
	// the first read.
	OnCompare    func(context.Context, project.CompareRequest) (project.WorktreeCompare, error)
	OnReadSource func(context.Context, project.SourceFileRequest) (project.FileVersion, error)
	OnLog        func(context.Context, project.LogRequest) (project.CommitLog, error)
	OnCommit     func(context.Context, project.CompareCommitRequest) (project.CommitDetail, error)
	OnListRefs   func(ctx context.Context, projectID string) (project.Refs, error)

	bus *bus.Bus

	mu        sync.Mutex
	reads     int
	byID      map[string]project.GitStatus
	revisions map[project.CheckoutChanged]string
	files     map[project.CheckoutChanged][]project.FileChange
	refs      map[string]string
	followed  map[project.CheckoutChanged]int
	marks     map[project.CheckoutChanged]uint64
}

var _ project.CheckoutReader = (*GitStatuses)(nil)

// NewGitStatuses has no projects. Set and Remove are published on b.
func NewGitStatuses(b *bus.Bus) *GitStatuses {
	return &GitStatuses{bus: b, byID: map[string]project.GitStatus{}, revisions: map[project.CheckoutChanged]string{},
		files: map[project.CheckoutChanged][]project.FileChange{}, refs: map[string]string{}, followed: map[project.CheckoutChanged]int{},
		marks: map[project.CheckoutChanged]uint64{}}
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

// CheckoutRevision implements project.CheckoutReader: the one SetRevision gave, or "0".
func (g *GitStatuses) CheckoutRevision(_ context.Context, id, path string) (string, error) {
	g.mu.Lock()
	defer g.mu.Unlock()
	return cmp.Or(g.revisions[project.CheckoutChanged{ProjectID: id, Path: path}], "0"), nil
}

// SetRevision moves a checkout's revision.
func (g *GitStatuses) SetRevision(id, path, revision string) {
	e := project.CheckoutChanged{ProjectID: id, Path: path}
	g.mu.Lock()
	g.revisions[e] = revision
	g.mu.Unlock()
	bus.Publish(g.bus, e)
}

// TreeMark implements project.CheckoutReader: the one SetTreeMark gave, which says that a
// watcher covers the checkout. Without one none does.
func (g *GitStatuses) TreeMark(id, path string) (uint64, bool) {
	g.mu.Lock()
	defer g.mu.Unlock()
	mark, ok := g.marks[project.CheckoutChanged{ProjectID: id, Path: path}]
	return mark, ok
}

// SetTreeMark has a watcher cover a checkout, and tells with another mark of a change in its
// files. It publishes nothing: a watcher tells of a change before the status that tells
// everyone.
func (g *GitStatuses) SetTreeMark(id, path string, mark uint64) {
	g.mu.Lock()
	defer g.mu.Unlock()
	g.marks[project.CheckoutChanged{ProjectID: id, Path: path}] = mark
}

// Uncommitted implements project.CheckoutReader: what SetUncommitted gave.
func (g *GitStatuses) Uncommitted(id, path string) ([]project.FileChange, bool) {
	g.mu.Lock()
	defer g.mu.Unlock()
	files := g.files[project.CheckoutChanged{ProjectID: id, Path: path}]
	return files[:min(len(files), project.DetailFilesMax)], len(files) > project.DetailFilesMax
}

// SetUncommitted gives a checkout uncommitted files.
func (g *GitStatuses) SetUncommitted(id, path string, files ...project.FileChange) {
	e := project.CheckoutChanged{ProjectID: id, Path: path}
	g.mu.Lock()
	g.files[e] = files
	g.mu.Unlock()
	bus.Publish(g.bus, e)
}

// RefsRevision implements project.CheckoutReader: the one SetRefsRevision gave.
func (g *GitStatuses) RefsRevision(id string) string {
	g.mu.Lock()
	defer g.mu.Unlock()
	return g.refs[id]
}

// SetRefsRevision tells of a project's refs, which moved if revision is another one.
func (g *GitStatuses) SetRefsRevision(id, revision string) {
	g.mu.Lock()
	g.refs[id] = revision
	g.mu.Unlock()
	bus.Publish(g.bus, project.CheckoutChanged{ProjectID: id})
}

// Compare implements project.CheckoutReader.
func (g *GitStatuses) Compare(ctx context.Context, req project.CompareRequest) (project.WorktreeCompare, error) {
	if g.OnCompare == nil {
		return project.WorktreeCompare{}, project.ErrNotFound
	}
	return g.OnCompare(ctx, req)
}

// ReadSource implements project.CheckoutReader.
func (g *GitStatuses) ReadSource(ctx context.Context, req project.SourceFileRequest) (project.FileVersion, error) {
	if g.OnReadSource == nil {
		return project.FileVersion{}, project.ErrNotFound
	}
	return g.OnReadSource(ctx, req)
}

// Log implements project.CheckoutReader.
func (g *GitStatuses) Log(ctx context.Context, req project.LogRequest) (project.CommitLog, error) {
	if g.OnLog == nil {
		return project.CommitLog{}, project.ErrNotFound
	}
	return g.OnLog(ctx, req)
}

// Commit implements project.CheckoutReader.
func (g *GitStatuses) Commit(ctx context.Context, req project.CompareCommitRequest) (project.CommitDetail, error) {
	if g.OnCommit == nil {
		return project.CommitDetail{}, project.ErrNotFound
	}
	return g.OnCommit(ctx, req)
}

// ListRefs implements project.CheckoutReader.
func (g *GitStatuses) ListRefs(ctx context.Context, req string) (project.Refs, error) {
	if g.OnListRefs == nil {
		return project.Refs{}, project.ErrNotFound
	}
	return g.OnListRefs(ctx, req)
}

// FollowCheckout implements project.CheckoutReader.
func (g *GitStatuses) FollowCheckout(id, path string) (release func()) {
	add := func(n int) {
		g.mu.Lock()
		defer g.mu.Unlock()
		g.followed[project.CheckoutChanged{ProjectID: id, Path: path}] += n
	}
	add(1)
	return sync.OnceFunc(func() { add(-1) })
}

// Followed is how many follow the checkout at path.
func (g *GitStatuses) Followed(id, path string) int {
	g.mu.Lock()
	defer g.mu.Unlock()
	return g.followed[project.CheckoutChanged{ProjectID: id, Path: path}]
}
