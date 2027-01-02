// Package project is the project store: the persisted set of registered projects (git
// repositories or plain directories), their worktrees, and per-worktree git status.
//
// The store shells out to git through a single Runner. One FSEvents stream (for every
// registered project and worktree) feeds debounced refresh jobs into a bounded worker
// pool. A job owns one slot: a project reconcile job owns that project's metadata and
// worktree set, a status job owns one worktree. No two workers run the same job at
// once, so each slot has exactly one writer. Every slot write is followed by
// rebuilding the immutable Snapshot (atomic.Pointer) and publishing ordered Events on
// the bus. What triggers a refresh is classify in watch.go.
package project

import (
	"context"
	"errors"
	"path/filepath"
	"strings"
	"time"

	"github.com/alexwaumann/code-foundry/internal/store/undo"
)

// Errors returned by the store's methods. They are wrapped with detail; test with errors.Is.
var (
	ErrNotFound           = errors.New("not found")
	ErrInvalidArgument    = errors.New("invalid argument")
	ErrFailedPrecondition = errors.New("failed precondition")
)

// Project is a registered project: a git repository, or (Git false) a plain directory.
type Project struct {
	ID            string
	Path          string // main worktree path, symlinks resolved
	Name          string
	RegisteredAt  time.Time
	DefaultBranch string
	GitHubSlug    string // "owner/name" when origin is on GitHub
	// OriginPath is origin's URL path without its host or credentials (originPath).
	OriginPath string
	// Remotes are the configured git remote names, sorted; empty for a local-only
	// repository (and until the first reconcile).
	Remotes []string
	// Git is false for a project that is not a git repository (no .git at Path). Such
	// a project has exactly one synthetic main Worktree at Path with empty Branch and
	// Head and a zero Status, no remotes and no DefaultBranch. No git command runs for
	// it; it becomes a git project when .git appears (InitGit, or `git init` outside
	// the app, seen on the next refresh or poll).
	Git   bool
	Error string // last reconcile error, if any
	// FolderGone: the last reconcile found no folder at Path (errFolderGone), which
	// project.locate repairs. Error says so too; a git failure leaves this false.
	FolderGone bool
	// Cached: DefaultBranch, GitHubSlug, OriginPath, Remotes and the worktrees (their
	// Branch, Head, Detached) are the last run's, hydrated from the snapshot cache at
	// Start (cache.go), not yet read from disk this run. Cleared by the project's first
	// successful reconcile, in the same snapshot that carries what it read; a failed one
	// (Error) leaves it set. Never set for a project registered this run. Whatever
	// decides and persists from these fields (a branch link, a settled link) waits
	// while it is set.
	Cached bool
	// IncludeIgnored are the project's own patterns of git-ignored files its file search
	// lists too, added to the files.include_ignored setting's (fsx.IncludedIgnored);
	// fsx.CleanIncludePatterns' form. Never mutate.
	IncludeIgnored []string
	Worktrees      []Worktree
}

// Worktree is one checkout of a repository. The main worktree comes first.
type Worktree struct {
	ProjectID string
	Path      string
	Branch    string // short name; empty when detached
	Head      string // commit sha; empty on an unborn branch
	IsMain    bool
	Detached  bool
	Status    Status
	// Managed: the app made this worktree (CreateWorktree recorded it; made.go), and
	// only managed worktrees can be cleaned up. Being under Options.WorktreeRoot is not
	// enough: an agent's own `git worktree add` there is not managed. Set when the
	// snapshot is built.
	Managed bool
	// CreatedAt and CreatedHead are when the app made the worktree and its HEAD right
	// after (managed worktrees only; CreatedHead is "" for one made before the app
	// recorded heads). Cleanup keeps a worktree made moments ago with no commits yet.
	CreatedAt   time.Time
	CreatedHead string
	// StartPoint is the ref CreateWorktree created the branch from, after
	// CreateWorktreeOptions.BaseFromOrigin ("origin/main" for a base typed as "main",
	// or "main" when the local main is ahead of origin's).
	// Set only on CreateWorktree's return value, never in a snapshot; "" when it
	// checked out an existing branch.
	StartPoint string

	// counts is where Status came from and countsAt when it was read there, which
	// RefreshedAt does not say after a failure. For GitStatus (gitstatus.go). Unexported:
	// whatever maps a Worktree for a client or a plugin cannot carry them.
	counts   statusSource
	countsAt time.Time
}

// Status is the git status of a worktree.
type Status struct {
	Upstream string // e.g. "origin/main"; empty when the branch has none
	Ahead    int    // commits on HEAD not on Upstream
	Behind   int    // commits on Upstream not on HEAD
	// upstreamGone: Upstream is configured but its ref does not exist (deleted, usually),
	// so Ahead and Behind are 0 for want of anything to compare. Only GitStatus shows it;
	// unexported like Worktree.counts.
	upstreamGone bool
	Staged       int
	Modified     int
	// Untracked counts untracked, non-ignored files; an untracked directory counts
	// each file in it (git status --untracked-files=all).
	Untracked  int
	Conflicted int
	Dirty      bool
	// BaseRef is the remote-tracking default branch ("origin/main") that BaseAhead and
	// BaseBehind compare HEAD against. Empty when it does not exist.
	BaseRef    string
	BaseAhead  int
	BaseBehind int
	// BaseMerged: HEAD has commits not in BaseRef, yet merging HEAD into BaseRef would
	// change nothing, so its changes landed another way (a rebased or squash-merged
	// copy). Checked only when HEAD is both ahead of and behind BaseRef (base.go).
	BaseMerged bool
	// Operation is the git operation in progress (OpRebase, OpAm, OpMerge,
	// OpCherryPick, OpRevert, OpBisect) or "", read from marker files in the
	// worktree's admin dir (operation.go). OperationStep and OperationTotal are a
	// rebase's (or am's) current and last patch, 1-based; 0 when not recorded.
	Operation      string
	OperationStep  int
	OperationTotal int
	// OperationBranch is the branch a rebase in progress is rebasing (from its
	// head-name file): HEAD is detached meanwhile, so the worktree's Branch is "".
	// "" for any other operation and for a rebase of a detached HEAD.
	OperationBranch string
	Error           string // last refresh error; other fields are stale when set
	// RefreshedAt is zero until the first refresh. After that, in a Snapshot it is the
	// last refresh that changed something, or the last check once that is more than
	// republishAfter newer (other refreshes that change nothing do not rebuild the
	// snapshot).
	RefreshedAt time.Time
}

// equalPublished reports whether two statuses differ in nothing that warrants an Event:
// only in RefreshedAt, or in upstreamGone, which no Event's reader can see.
func (s Status) equalPublished(o Status) bool {
	s.RefreshedAt, o.RefreshedAt = time.Time{}, time.Time{}
	s.upstreamGone, o.upstreamGone = false, false
	return s == o
}

// Snapshot is an immutable view of every registered project, sorted by name then path.
// Never mutate a Snapshot or the slices it holds.
type Snapshot struct {
	Projects []Project
}

// Project returns the project with id.
func (s *Snapshot) Project(id string) (Project, bool) {
	if s == nil {
		return Project{}, false
	}
	for _, r := range s.Projects {
		if r.ID == id {
			return r, true
		}
	}
	return Project{}, false
}

// Worktree returns the worktree at path in project id.
func (s *Snapshot) Worktree(projectID, path string) (Worktree, bool) {
	r, ok := s.Project(projectID)
	if !ok {
		return Worktree{}, false
	}
	for _, w := range r.Worktrees {
		if w.Path == path {
			return w, true
		}
	}
	return Worktree{}, false
}

// Containing returns the worktree path is in and its project: an exact match, else the
// longest worktree path containing it. path must be absolute with its symlinks resolved.
func (s *Snapshot) Containing(path string) (Project, Worktree, bool) {
	if s == nil {
		return Project{}, Worktree{}, false
	}
	var in Project
	var best Worktree
	found := false
	for _, r := range s.Projects {
		for _, w := range r.Worktrees {
			if w.Path == path {
				return r, w, true
			}
			if strings.HasPrefix(path, w.Path+string(filepath.Separator)) && len(w.Path) > len(best.Path) {
				in, best, found = r, w, true
			}
		}
	}
	return in, best, found
}

// Owner returns the project with a worktree at worktreePath, else the project with id
// projectID. It is how commands find the project a UI context points at.
func (s *Snapshot) Owner(projectID, worktreePath string) (Project, bool) {
	if s == nil {
		return Project{}, false
	}
	if worktreePath != "" {
		for _, r := range s.Projects {
			for _, w := range r.Worktrees {
				if w.Path == worktreePath {
					return r, true
				}
			}
		}
	}
	if projectID == "" {
		return Project{}, false
	}
	return s.Project(projectID)
}

// Event is published on the bus as bus.Publish[project.Event]. Subscribe with
// bus.Subscribe[project.Event] and type-switch on the concrete types below. All project
// events share one topic so subscribers see them in publish order.
type Event interface{ isProjectEvent() }

// ProjectUpdated carries a project's full state, including its worktree list. It is sent on
// register and whenever project metadata or the set of worktrees changes.
type ProjectUpdated struct{ Project Project }

// ProjectRemoved is sent when a project is unregistered.
type ProjectRemoved struct{ ID string }

// WorktreeUpdated is sent when one worktree's branch, head, or status changes.
type WorktreeUpdated struct{ Worktree Worktree }

// WorktreeRemoved is sent when a worktree disappears from its project.
type WorktreeRemoved struct{ ProjectID, Path string }

func (ProjectUpdated) isProjectEvent()  {}
func (ProjectRemoved) isProjectEvent()  {}
func (WorktreeUpdated) isProjectEvent() {}
func (WorktreeRemoved) isProjectEvent() {}

// CreateWorktreeOptions configures GitChanges.CreateWorktree. The path is always the app's:
// <Options.WorktreeRoot>/<owner>/<repo>/<branch, "/" -> "-">, with _local/<repo name>
// in place of owner/repo when origin is not on GitHub, and "-<id prefix>" after it when
// a project registered earlier has the same directory (worktree_path.go).
type CreateWorktreeOptions struct {
	ProjectID string
	// Branch to check out. If neither a local branch nor origin/<Branch> exists (or
	// BaseRef is set and the local branch does not exist), it is created from BaseRef.
	Branch string
	// Path is where the worktree goes; empty is the default path for the project and
	// Branch (DefaultWorktreePath). It must be inside the worktrees root: the thread
	// store passes a removed checkout's own path to make it again on another branch than
	// the one its path was made for.
	Path string
	// BaseRef to branch from. Empty is the default branch; BaseFromOrigin says which
	// copy of it, and of a base typed as a bare branch name, per repository.
	BaseRef string
	// BaseFromOrigin is projects.base_from_origin (startpoint.go), decided per
	// repository at creation. On: no BaseRef, or a bare branch name ("main",
	// "release/2.3"), starts from origin's copy of that branch (fetched first with
	// Fetch) unless the local branch is ahead of it (rev-list --count
	// origin/<b>..<b> > 0; a diverged branch counts as ahead), in which case from the
	// local branch; without origin, or when origin has no such branch, from the local
	// branch. A remote-tracking ref ("origin/x", "upstream/x"), a tag, a sha or an
	// expression ("HEAD~2") is used as typed. Off (the kill switch): no BaseRef is the
	// local default branch, a BaseRef is used as typed, and new branches are not
	// fetched from origin; checking out a branch only origin has (git's DWIM, see
	// Fetch) still fetches it.
	BaseFromOrigin bool
	// Fetch refreshes the start point before branching from it: when the new branch
	// may start at a remote branch (origin's copy of a bare name with BaseFromOrigin,
	// fetched before comparing it with the local branch; a remote-tracking BaseRef
	// with it; or origin/<Branch> for git's DWIM), that one remote branch is fetched
	// first. The fetch is bounded; on failure it is logged and the existing (possibly
	// stale) ref is used. Ignored when Branch already exists locally.
	Fetch bool
	// ProbeOrigin says Branch is the caller's own choice and nothing asked origin for
	// it: when no ref here has it and no BaseRef is given, origin is asked for it (one
	// bounded fetch, with Fetch only) before it is made new, so a branch only origin has,
	// not fetched yet, is checked out rather than made anew from the base. A branch
	// origin lacks is made new as before; an unreachable origin is logged, and the base
	// is then not fetched either. The command worktree.new sets it; the thread store
	// asks origin itself, and its generated names must not cost a fetch each.
	ProbeOrigin bool
	// Progress, when set, is told what CreateWorktree (or FetchBase) does as it does it,
	// on the caller's goroutine. It must not block.
	Progress func(WorktreeEvent)
}

// report tells o.Progress about ev, if anyone listens.
func (o CreateWorktreeOptions) report(ev WorktreeEvent) {
	if o.Progress != nil {
		o.Progress(ev)
	}
}

// WorktreeEventKind says what a WorktreeEvent tells.
type WorktreeEventKind int

// Worktree events.
const (
	// WorktreeFetchStarted: the fetch of a start point began.
	WorktreeFetchStarted WorktreeEventKind = iota + 1
	// WorktreeFetchEnded: it ended; Err says how.
	WorktreeFetchEnded
	// WorktreeAdding: git worktree add is about to run, at Path on Branch. What
	// AbandonWorktree takes, should it never end.
	WorktreeAdding
)

// WorktreeEvent is one step of CreateWorktree or FetchBase
// (CreateWorktreeOptions.Progress).
type WorktreeEvent struct {
	Kind WorktreeEventKind
	// Remote and Ref are what is fetched: "origin", "origin/main".
	Remote, Ref string
	// Err is why the fetch failed; the existing ref is used, so it fails nothing else.
	Err error
	// Missing: the remote has no such branch, so there was nothing to fetch.
	Missing bool
	// RefAt, with Err, is the commit time of the tip of Ref as it is on disk: how old
	// the start point used instead is. Zero when there is no such ref.
	RefAt time.Time
	// Path, Branch and Head go with WorktreeAdding. Head is where the add starts the
	// branch when it makes it; "" when the branch exists.
	Path, Branch, Head string
}

// Refs lists the refs a new branch can start from (GitReader.ListRefs).
type Refs struct {
	// Local holds local branch names, sorted.
	Local []string
	// Remote holds remote-tracking refs as "<remote>/<branch>", sorted, without the
	// symbolic "<remote>/HEAD".
	Remote []string
	// LocalAt and RemoteAt are when the commits of Local and Remote were made, by the same
	// index. Zero for a ref whose commit has no date.
	LocalAt, RemoteAt []time.Time
	// Branches holds branch short names, local and origin's remote-tracking branches
	// merged by name (origin/HEAD skipped), the most recent commit first (a name's
	// newer date of the two; ties by name).
	Branches []string
	// DefaultRef names the default branch as a base: "<default branch>" when it is a
	// local branch, else "origin/<default branch>" when only origin's copy exists,
	// else "<default branch>". Which copy a new worktree starts from is decided per
	// repository at creation (CreateWorktreeOptions.BaseFromOrigin), so sending it as
	// the base is the same as sending none.
	DefaultRef string
	// DefaultBranch is the default branch's short name ("main").
	DefaultBranch string
}

// RemoveWorktreeOptions configures GitChanges.RemoveWorktree.
type RemoveWorktreeOptions struct {
	ProjectID string
	Path      string
	// DeleteBranch also deletes the worktree's branch after removing it: only when it
	// is merged into the default branch (as DeleteBranch decides) unless Force. A
	// branch kept is an ErrFailedPrecondition returned after the worktree is gone.
	DeleteBranch bool
	// Force passes --force to `git worktree remove` (discarding local changes) and
	// deletes the branch (DeleteBranch) whatever it holds. Without it, a worktree git
	// refuses for its uncommitted changes fails with *UncommittedError (its status
	// read again).
	Force bool
	// DeleteMadeBranch names a branch to delete once the worktree is gone, only while
	// its tip is where the worktree was made (Worktree.CreatedHead): a branch made for it
	// that nobody has committed to. Otherwise it stays, and that is no error.
	DeleteMadeBranch string
	// Removed is told of the worktree, as it was, once it is gone and before its branch is:
	// what else knows of it (a thread that worked there) can record the branch. Nil is nothing.
	Removed func(Worktree)
}

// AbandonWorktreeOptions is Git.AbandonWorktree's: what a WorktreeAdding event said.
type AbandonWorktreeOptions struct {
	ProjectID string
	Path      string
	// Branch is deleted while its tip is still Head; a Head of "" leaves it.
	Branch, Head string
}

// Registry is the registered projects: which folders the user added and what the app keeps
// about each. The current state is in Snapshot, worktrees and their status included, so a
// caller that only reads it declares the one method it needs.
//
// The project store has no interface for all of it. *Git implements Registry, GitReader,
// GitChanges, CleanupStore, GitStatusReader and CheckoutReader over one snapshot; a fake of the first four is
// in project/projecttest. A caller that needs another mix declares it where it uses it.
type Registry interface {
	// Snapshot returns the current immutable snapshot. It never returns nil.
	Snapshot() *Snapshot
	// Register adds the repository containing path, or, when path is a directory
	// outside any git repository, that directory as a project without git. It is
	// idempotent: registering a path inside an already registered project returns that
	// project.
	Register(ctx context.Context, path string) (Project, error)
	// Inspect says what Register would make of path without registering anything:
	// whether it is (inside) a git repository, else the git repositories directly inside
	// it (inspect.go). The same path rules and errors as Register.
	Inspect(ctx context.Context, path string) (Folder, error)
	// Unregister forgets a project. Nothing on disk is touched (the daemon cleans up the
	// clean worktrees the app made for it that nothing uses before it calls this).
	Unregister(ctx context.Context, id string) error
	// Rename sets a project's display name (CheckName's rules) and publishes it. Nothing
	// on disk changes. Renaming to the current name is a no-op.
	Rename(ctx context.Context, id, name string) (Project, error)
	// SetIncludeIgnored replaces a project's include patterns (include.go): trimmed,
	// repeats dropped, ErrInvalidArgument for an invalid one (fsx.CleanIncludePatterns);
	// none clears them. Publishes ProjectUpdated when they change.
	SetIncludeIgnored(ctx context.Context, id string, patterns []string) (Project, error)
	// Refresh reconciles one project (or all when id is empty) and waits for its status.
	Refresh(ctx context.Context, id string) error
	// Locate points a project at the folder it moved to (moved.go's rules), keeping its id,
	// and waits for the reconcile there.
	Locate(ctx context.Context, id, path string) (Located, error)
	// Locatable is why Locate would refuse project id whatever folder it is given: its folder is
	// still where it was added. nil when a folder may be asked for; an unknown id is Locate's to say.
	Locatable(id string) error
}

// GitReader reads a project's refs and the contents of its worktrees from git. Nothing in
// it changes a repository. ErrFailedPrecondition for a project without git. Counts and
// branches need no read: GitStatusReader and the Snapshot have them.
type GitReader interface {
	// ListRefs lists the project's local branches and remote-tracking refs, read from git
	// on each call (not from the snapshot).
	ListRefs(ctx context.Context, projectID string) (Refs, error)
	// WorktreeDetail returns the files changed on a worktree against its base
	// (detail.go), computing them if needed.
	WorktreeDetail(ctx context.Context, projectID, path string) (WorktreeDetail, error)
	// CompareWorktree lists what differs between two sources of a worktree (compare.go):
	// the list and its counts, no contents. ErrInvalidArgument for a ref that cannot be
	// one or a path that leaves the worktree or enters .git; a ref that names no commit is
	// WorktreeCompare.Error.
	CompareWorktree(ctx context.Context, req CompareRequest) (WorktreeCompare, error)
	// CompareFile returns both sides of one file of a comparison, read now, with
	// CompareWorktree's refusals.
	CompareFile(ctx context.Context, req CompareFileRequest) (CompareSides, error)
	// LostCommits counts the commits that deleting a branch would lose (branch_restore.go).
	LostCommits(ctx context.Context, projectID, branch string, remote bool) (int, error)
	// BranchStands is how a branch that a delete took stands now, beside that delete
	// (branch_undo.go).
	BranchStands(ctx context.Context, b BranchGone) (undo.Where, string)
}

// GitChanges changes a project's repository at a user's request. It knows what git refuses,
// not what the app uses a worktree for: CheckHold and Cleanup decide that first. All but
// InitGit fail with ErrFailedPrecondition for a project without git.
type GitChanges interface {
	CreateWorktree(ctx context.Context, opts CreateWorktreeOptions) (Worktree, error)
	RemoveWorktree(ctx context.Context, opts RemoveWorktreeOptions) error
	// DeleteBranch deletes a branch no worktree has checked out (branch_delete.go).
	DeleteBranch(ctx context.Context, opts DeleteBranchOptions) (DeleteBranchResult, error)
	// RestoreBranch makes a deleted branch again at the commits DeleteBranch gave
	// (branch_restore.go).
	RestoreBranch(ctx context.Context, opts RestoreBranchOptions) (RestoreBranchResult, error)
	// InitGit makes a project without git a git repository (`git init -b <default>`
	// and an empty "chore: initial commit") and refreshes it, returning the git project.
	// ErrFailedPrecondition when it already is one.
	InitGit(ctx context.Context, id string) (Project, error)
}

// ErrNotGit is wrapped (with ErrFailedPrecondition) by operations that need git on a
// project without it.
var ErrNotGit = errors.New("not a git repository")
