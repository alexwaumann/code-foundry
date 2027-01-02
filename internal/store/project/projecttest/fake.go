// Package projecttest provides an in-memory project store for tests of code that consumes
// most of it. Code that needs a method or two is tested with a fake of just those.
package projecttest

import (
	"cmp"
	"context"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/alexwaumann/code-foundry/internal/bus"
	"github.com/alexwaumann/code-foundry/internal/fsx"
	"github.com/alexwaumann/code-foundry/internal/store/project"
	"github.com/alexwaumann/code-foundry/internal/store/undo"
)

// Fake is an in-memory project store. It never runs git: Register treats the path as the
// main worktree, CreateWorktree records a worktree, and every mutation publishes the
// same events the real store does on the bus it was given (if any).
type Fake struct {
	bus *bus.Bus

	mu       sync.Mutex
	projects map[string]project.Project
	snap     *project.Snapshot
	// details backs WorktreeDetail (detail.go); nil until SetDetail.
	details map[string]project.WorktreeDetail
	// compare and compareSides are what CompareWorktree and CompareFile return (SetCompare).
	compare      project.WorktreeCompare
	compareSides project.CompareSides
	// refs backs ListRefs; nil until SetRefs.
	refs map[string]project.Refs

	// LocatableErr is what Locatable says of every project: nil, the default, lets a folder be asked for.
	LocatableErr error

	// WorktreeRoot is where CreateWorktree puts worktrees without a path, like
	// project.Options.WorktreeRoot. New sets it to DefaultWorktreeRoot.
	WorktreeRoot string
	// Listed is the branch ListedBranch gives for a path: what git still lists for a worktree
	// whose folder was deleted by hand. This fake does not notice that by itself.
	Listed map[string]string
	// AllowedRoot, when set, makes Register refuse paths outside it (compared
	// lexically), like project.Options.AllowedRoot. Empty accepts any absolute path.
	AllowedRoot string
	// Remotes are given to projects created by Register (cloned). Nil, the default,
	// registers local-only projects; Put sets any remotes directly.
	Remotes []string
	// Abandons are AbandonWorktree's calls.
	Abandons []project.AbandonWorktreeOptions
	// MakeDirs makes CreateWorktree create the worktree's directory, for callers that
	// start processes in it.
	MakeDirs bool
	// NotGit makes Register create projects without git (Git false, one main worktree
	// with no branch), like the real store for a plain directory.
	NotGit bool
	// Folders answers Inspect for these paths (cleaned); others are read from disk.
	Folders map[string]project.Folder
	// Lost is what LostCommits answers for a branch; one not in it is ErrNotFound.
	Lost map[string]int
	// Stands is what BranchStands answers for a deleted branch, by its part's id ("work",
	// "origin/work"); one not in it is gone, as the delete left it.
	Stands map[string]undo.Where
	// Err, when set, is returned by every mutating method.
	Err error
	// Calls records method calls, e.g. "Register /x", "Refresh r1".
	Calls []string
	// OnAfterOperation answers AfterOperation, which without it has nothing to do. Set it
	// before the first operation.
	OnAfterOperation func(context.Context, project.Operated) error
	// Fetches records every fetch, in call order: FetchBase's and a CreateWorktree's
	// with Fetch and BaseFromOrigin, and a CreateWorktree's with Fetch of a branch only
	// origin has (whatever BaseFromOrigin says). OnFetch, when set, runs in each: it may
	// block (a slow remote), and an error is that fetch's failure; FetchRefAt is then
	// the age told of the ref on disk.
	Fetches    []project.CreateWorktreeOptions
	OnFetch    func(context.Context, project.CreateWorktreeOptions) error
	FetchRefAt time.Time
	// Creates records every CreateWorktree's options, in call order.
	Creates []project.CreateWorktreeOptions
}

var (
	_ project.Registry     = (*Fake)(nil)
	_ project.GitReader    = (*Fake)(nil)
	_ project.GitChanges   = (*Fake)(nil)
	_ project.CleanupStore = (*Fake)(nil)
)

// DefaultWorktreeRoot is the fake's initial WorktreeRoot.
const DefaultWorktreeRoot = "/worktrees"

// New returns an empty fake publishing to b (which may be nil).
func New(b *bus.Bus) *Fake {
	return &Fake{bus: b, projects: map[string]project.Project{}, snap: &project.Snapshot{}, WorktreeRoot: DefaultWorktreeRoot}
}

// ID returns the id the fake assigns to path.
func ID(path string) string {
	return "id-" + strings.ReplaceAll(strings.Trim(filepath.Clean(path), "/"), "/", "-")
}

// Put inserts or replaces a project and publishes ProjectUpdated.
func (f *Fake) Put(r project.Project) {
	f.mu.Lock()
	f.projects[r.ID] = r
	f.rebuild()
	f.mu.Unlock()
	f.publish(project.ProjectUpdated{Project: r})
}

// UpdateWorktree replaces a worktree's state and publishes WorktreeUpdated.
func (f *Fake) UpdateWorktree(w project.Worktree) {
	f.mu.Lock()
	r := f.projects[w.ProjectID]
	r.Worktrees = slices.Clone(r.Worktrees)
	for i := range r.Worktrees {
		if r.Worktrees[i].Path == w.Path {
			r.Worktrees[i] = w
		}
	}
	f.projects[w.ProjectID] = r
	f.rebuild()
	f.mu.Unlock()
	f.publish(project.WorktreeUpdated{Worktree: w})
}

// Snapshot implements project.Registry.
func (f *Fake) Snapshot() *project.Snapshot {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.snap
}

// Register implements project.Registry.
func (f *Fake) Register(_ context.Context, path string) (project.Project, error) {
	f.mu.Lock()
	f.Calls = append(f.Calls, "Register "+path)
	if f.Err != nil {
		defer f.mu.Unlock()
		return project.Project{}, f.Err
	}
	if path == "" || !filepath.IsAbs(path) {
		f.mu.Unlock()
		return project.Project{}, fmt.Errorf("%w: path must be absolute", project.ErrInvalidArgument)
	}
	if f.AllowedRoot != "" && !fsx.Within(f.AllowedRoot, filepath.Clean(path)) {
		f.mu.Unlock()
		return project.Project{}, fmt.Errorf("%w: %s is outside your home directory", project.ErrInvalidArgument, path)
	}
	id := ID(path)
	if r, ok := f.projects[id]; ok {
		f.mu.Unlock()
		return r, nil
	}
	remotes, notGit := slices.Clone(f.Remotes), f.NotGit
	f.mu.Unlock()
	r := project.Project{
		ID: id, Path: path, Name: filepath.Base(path), RegisteredAt: time.Now(), DefaultBranch: "main", Remotes: remotes,
		Git:       true,
		Worktrees: []project.Worktree{{ProjectID: id, Path: path, Branch: "main", IsMain: true}},
	}
	if notGit {
		r.DefaultBranch, r.Remotes, r.Git = "", nil, false
		r.Worktrees = []project.Worktree{{ProjectID: id, Path: path, IsMain: true}}
	}
	f.Put(r)
	return r, nil
}

// notGit returns the real store's error for a git operation on a project without
// git, or nil. f.mu must be held.
func notGit(r project.Project) error {
	if r.Git {
		return nil
	}
	return fmt.Errorf("%w: %s is %w", project.ErrFailedPrecondition, r.Name, project.ErrNotGit)
}

// InitGit implements project.GitChanges: the project becomes a git project on main with the
// main worktree on main.
func (f *Fake) InitGit(_ context.Context, id string) (project.Project, error) {
	f.mu.Lock()
	f.Calls = append(f.Calls, "InitGit "+id)
	if f.Err != nil {
		defer f.mu.Unlock()
		return project.Project{}, f.Err
	}
	r, ok := f.projects[id]
	if !ok {
		f.mu.Unlock()
		return project.Project{}, fmt.Errorf("%w: no project %q", project.ErrNotFound, id)
	}
	if r.Git {
		f.mu.Unlock()
		return project.Project{}, fmt.Errorf("%w: %s is already a git repository", project.ErrFailedPrecondition, r.Name)
	}
	f.mu.Unlock()
	r.Git, r.DefaultBranch = true, "main"
	r.Worktrees = []project.Worktree{{ProjectID: id, Path: r.Path, Branch: "main", Head: strings.Repeat("0", 40), IsMain: true}}
	f.Put(r)
	return r, nil
}

// Unregister implements project.Registry.
func (f *Fake) Unregister(_ context.Context, id string) error {
	f.mu.Lock()
	f.Calls = append(f.Calls, "Unregister "+id)
	if f.Err != nil {
		defer f.mu.Unlock()
		return f.Err
	}
	if _, ok := f.projects[id]; !ok {
		f.mu.Unlock()
		return fmt.Errorf("%w: no project %q", project.ErrNotFound, id)
	}
	delete(f.projects, id)
	f.rebuild()
	f.mu.Unlock()
	f.publish(project.ProjectRemoved{ID: id})
	return nil
}

// CreateWorktree implements project.GitChanges.
func (f *Fake) CreateWorktree(ctx context.Context, o project.CreateWorktreeOptions) (project.Worktree, error) {
	switch {
	case o.Fetch && f.originOnly(o):
		f.fetch(ctx, o, "origin/"+o.Branch)
	case o.Fetch && o.BaseFromOrigin:
		f.fetch(ctx, o, baseRef(o))
	}
	if err := ctx.Err(); err != nil {
		return project.Worktree{}, err // as git, which never starts on a dead context
	}
	if o.Progress != nil {
		o.Progress(project.WorktreeEvent{Kind: project.WorktreeAdding, Path: f.DefaultWorktreePath(o.ProjectID, o.Branch), Branch: o.Branch})
	}
	f.mu.Lock()
	f.Calls = append(f.Calls, "CreateWorktree "+o.ProjectID+" "+o.Branch)
	f.Creates = append(f.Creates, o)
	if f.Err != nil {
		defer f.mu.Unlock()
		return project.Worktree{}, f.Err
	}
	r, ok := f.projects[o.ProjectID]
	if !ok {
		f.mu.Unlock()
		return project.Worktree{}, fmt.Errorf("%w: no project %q", project.ErrNotFound, o.ProjectID)
	}
	if err := notGit(r); err != nil {
		f.mu.Unlock()
		return project.Worktree{}, err
	}
	if o.Branch == "" {
		f.mu.Unlock()
		return project.Worktree{}, fmt.Errorf("%w: branch is required", project.ErrInvalidArgument)
	}
	slug := cmp.Or(r.GitHubSlug, "_local/"+filepath.Base(r.Path))
	path := filepath.Join(f.WorktreeRoot, filepath.FromSlash(slug), strings.ReplaceAll(o.Branch, "/", "-"))
	if o.Path != "" {
		path = filepath.Clean(o.Path)
	}
	w := project.Worktree{ProjectID: r.ID, Path: path, Branch: o.Branch}
	r.Worktrees = append(slices.Clone(r.Worktrees), w)
	w.StartPoint = o.BaseRef // the real store's resolution is not modelled
	makeDirs := f.MakeDirs
	f.mu.Unlock()
	if makeDirs {
		if err := os.MkdirAll(path, 0o755); err != nil {
			return project.Worktree{}, err
		}
	}
	f.Put(r)
	return w, nil
}

// FetchBase records the call and runs OnFetch, as a fetch of the base's origin branch.
// With o.BaseFromOrigin off it fetches nothing, as the real store does.
func (f *Fake) FetchBase(ctx context.Context, o project.CreateWorktreeOptions) {
	if o.BaseFromOrigin {
		f.fetch(ctx, o, baseRef(o))
	}
}

// FetchBranch finds what SetRefs lists under Remote for the project at dir.
func (f *Fake) FetchBranch(_ context.Context, dir, remote, branch string) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	for id, p := range f.projects {
		if p.Path == dir && slices.Contains(f.refs[id].Remote, remote+"/"+branch) {
			return nil
		}
	}
	return fmt.Errorf("%w: %s has no branch %s", project.ErrNotFound, remote, branch)
}

// baseRef is the origin branch a fetch of o's base fetches.
func baseRef(o project.CreateWorktreeOptions) string {
	return "origin/" + strings.TrimPrefix(cmp.Or(o.BaseRef, "main"), "origin/")
}

// originOnly reports whether o checks out a branch that only origin has (SetRefs lists
// it under Remote, and no worktree or local ref has it), which the real store fetches
// whatever BaseFromOrigin says: git's DWIM.
func (f *Fake) originOnly(o project.CreateWorktreeOptions) bool {
	if o.BaseRef != "" {
		return false
	}
	f.mu.Lock()
	defer f.mu.Unlock()
	refs := f.refs[o.ProjectID]
	if !slices.Contains(refs.Remote, "origin/"+o.Branch) || slices.Contains(refs.Local, o.Branch) {
		return false
	}
	for _, w := range f.projects[o.ProjectID].Worktrees {
		if w.Branch == o.Branch {
			return false
		}
	}
	return true
}

// fetch is one fetch of ref for o, told through o.Progress.
func (f *Fake) fetch(ctx context.Context, o project.CreateWorktreeOptions, ref string) {
	f.mu.Lock()
	f.Fetches = append(f.Fetches, o)
	hook := f.OnFetch
	f.mu.Unlock()
	report := func(ev project.WorktreeEvent) {
		if o.Progress != nil {
			o.Progress(ev)
		}
	}
	report(project.WorktreeEvent{Kind: project.WorktreeFetchStarted, Remote: "origin", Ref: ref})
	end := project.WorktreeEvent{Kind: project.WorktreeFetchEnded, Remote: "origin", Ref: ref}
	if hook != nil {
		if end.Err = hook(ctx, o); end.Err != nil {
			end.RefAt = f.FetchRefAt
		}
	}
	report(end)
}

// DefaultWorktreePath is where CreateWorktree puts project id's worktree for branch
// (project.Git.DefaultWorktreePath); "" for an unknown project or one without git.
func (f *Fake) DefaultWorktreePath(projectID, branch string) string {
	f.mu.Lock()
	defer f.mu.Unlock()
	r, ok := f.projects[projectID]
	if !ok || !r.Git || branch == "" {
		return ""
	}
	slug := cmp.Or(r.GitHubSlug, "_local/"+filepath.Base(r.Path))
	return filepath.Join(f.WorktreeRoot, filepath.FromSlash(slug), strings.ReplaceAll(branch, "/", "-"))
}

// ListedBranch is what Listed has for path.
func (f *Fake) ListedBranch(_ context.Context, _, path string) string {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.Listed[path]
}

// RemoveWorktree implements project.GitChanges.
func (f *Fake) RemoveWorktree(_ context.Context, o project.RemoveWorktreeOptions) error {
	f.mu.Lock()
	f.Calls = append(f.Calls, "RemoveWorktree "+o.ProjectID+" "+o.Path)
	if f.Err != nil {
		defer f.mu.Unlock()
		return f.Err
	}
	r, ok := f.projects[o.ProjectID]
	if !ok {
		f.mu.Unlock()
		return fmt.Errorf("%w: no project %q", project.ErrNotFound, o.ProjectID)
	}
	i := slices.IndexFunc(r.Worktrees, func(w project.Worktree) bool { return w.Path == o.Path })
	if i < 0 {
		f.mu.Unlock()
		return fmt.Errorf("%w: no worktree %q", project.ErrNotFound, o.Path)
	}
	if r.Worktrees[i].IsMain {
		f.mu.Unlock()
		return fmt.Errorf("%w: cannot remove the main worktree", project.ErrInvalidArgument)
	}
	if !o.Force && r.Worktrees[i].Status.HasUncommitted() {
		// As git refuses a worktree with modified or untracked files without --force.
		defer f.mu.Unlock()
		return &project.UncommittedError{Worktrees: []project.Worktree{r.Worktrees[i]}}
	}
	wt := r.Worktrees[i]
	r.Worktrees = slices.Delete(slices.Clone(r.Worktrees), i, i+1)
	f.projects[r.ID] = r
	f.rebuild()
	if o.DeleteMadeBranch != "" {
		f.Calls = append(f.Calls, "DeleteMadeBranch "+o.ProjectID+" "+o.DeleteMadeBranch)
	}
	makeDirs := f.MakeDirs
	f.mu.Unlock()
	if makeDirs {
		if err := os.RemoveAll(o.Path); err != nil {
			return err
		}
	}
	if o.Removed != nil {
		o.Removed(wt)
	}
	f.publish(project.WorktreeRemoved{ProjectID: r.ID, Path: o.Path})
	f.publish(project.ProjectUpdated{Project: r})
	return nil
}

// AbandonWorktree records the call and takes the worktree out of the listing, if it got
// there.
func (f *Fake) AbandonWorktree(_ context.Context, o project.AbandonWorktreeOptions) error {
	f.mu.Lock()
	f.Calls = append(f.Calls, "AbandonWorktree "+o.ProjectID+" "+o.Path+" "+o.Branch)
	f.Abandons = append(f.Abandons, o)
	if f.Err != nil {
		defer f.mu.Unlock()
		return f.Err
	}
	r, ok := f.projects[o.ProjectID]
	if !ok {
		f.mu.Unlock()
		return fmt.Errorf("%w: no project %q", project.ErrNotFound, o.ProjectID)
	}
	i := slices.IndexFunc(r.Worktrees, func(w project.Worktree) bool { return w.Path == o.Path })
	if i >= 0 {
		r.Worktrees = slices.Delete(slices.Clone(r.Worktrees), i, i+1)
		f.projects[r.ID] = r
		f.rebuild()
	}
	f.mu.Unlock()
	err := os.RemoveAll(o.Path)
	if i >= 0 {
		f.publish(project.WorktreeRemoved{ProjectID: r.ID, Path: o.Path})
		f.publish(project.ProjectUpdated{Project: r})
	}
	return err
}

// Refresh implements project.Registry.
func (f *Fake) Refresh(_ context.Context, id string) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.Calls = append(f.Calls, "Refresh "+id)
	if f.Err != nil {
		return f.Err
	}
	if _, ok := f.projects[id]; id != "" && !ok {
		return fmt.Errorf("%w: no project %q", project.ErrNotFound, id)
	}
	return nil
}

// SetRefs sets what ListRefs returns for projectID.
func (f *Fake) SetRefs(projectID string, refs project.Refs) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.refs == nil {
		f.refs = map[string]project.Refs{}
	}
	f.refs[projectID] = refs
}

// ListRefs implements project.GitReader. Without SetRefs, a known project lists its worktrees'
// branches as local refs and Branches (sorted by name, not date) and its default
// branch as DefaultRef.
func (f *Fake) ListRefs(_ context.Context, projectID string) (project.Refs, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.Calls = append(f.Calls, "ListRefs "+projectID)
	r, ok := f.projects[projectID]
	if !ok {
		return project.Refs{}, fmt.Errorf("%w: no project %q", project.ErrNotFound, projectID)
	}
	if err := notGit(r); err != nil {
		return project.Refs{}, err
	}
	if refs, ok := f.refs[projectID]; ok {
		return refs, nil
	}
	var local []string
	for _, w := range r.Worktrees {
		if w.Branch != "" {
			local = append(local, w.Branch)
		}
	}
	slices.Sort(local)
	local = slices.Compact(local)
	return project.Refs{Local: local, Branches: slices.Clone(local), DefaultRef: r.DefaultBranch, DefaultBranch: r.DefaultBranch}, nil
}

func (f *Fake) rebuild() {
	s := &project.Snapshot{Projects: make([]project.Project, 0, len(f.projects))}
	for _, r := range f.projects {
		s.Projects = append(s.Projects, r)
	}
	slices.SortFunc(s.Projects, func(a, b project.Project) int { return strings.Compare(a.Name+a.Path, b.Name+b.Path) })
	f.snap = s
}

func (f *Fake) publish(ev project.Event) {
	if f.bus != nil {
		bus.Publish(f.bus, ev)
	}
}
