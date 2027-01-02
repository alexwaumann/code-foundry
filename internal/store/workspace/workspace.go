// Package workspace is the workspace store. A workspace is a saved set of projects (its
// members, project ids) plus a place for the instructions and skills that span them: its
// managed dir, <config home>/workspaces/<id>/. A synthetic workspace's managed dir holds
// the files themselves (a thread writes CLAUDE.md, AGENTS.md and .claude/skills there);
// a rooted one came from a real folder (root_path) and its managed dir holds symlinks
// CLAUDE.md, AGENTS.md and .claude to the same names under the root. A workspace has no
// branch and no worktrees: those are a thread's (its project set and the checkouts it
// records).
//
// The store persists workspaces in SQLite, publishes an immutable Snapshot behind an
// atomic pointer and emits Updated/Removed events on the bus. It never looks at threads.
package workspace

import (
	"context"
	"errors"
	"slices"
	"strings"
	"time"

	"golang.org/x/text/unicode/norm"

	"github.com/alexwaumann/code-foundry/internal/store/undo"
)

// Errors returned by Store methods. They are wrapped with detail; test with errors.Is.
var (
	ErrNotFound           = errors.New("not found")
	ErrInvalidArgument    = errors.New("invalid argument")
	ErrFailedPrecondition = errors.New("failed precondition")
)

// PrimaryWorkspace is the DefaultPrimary (and a thread's primary choice) that runs a
// thread in the workspace itself: its root when it has one, else its managed dir.
const PrimaryWorkspace = "workspace"

// Workspace is an immutable snapshot of one workspace.
type Workspace struct {
	ID   string // "w-" + 12 hex digits
	Name string // unique, case-insensitively
	// RootPath is the real folder a rooted workspace came from; "" for a synthetic one.
	RootPath string
	// Members are project ids, sorted. Copy on write.
	Members []string
	// DefaultPrimary is where new threads start: a member, or PrimaryWorkspace.
	DefaultPrimary string
	// ManagedDir is <Options.Dir>/<ID>.
	ManagedDir string
	CreatedAt  time.Time
	// Instructions and Skills are what the workspace's folder holds (contents.go: Dir,
	// so a rooted workspace's root), read from disk, never persisted: refreshed when the
	// workspace is saved and at every EnsureDirs. Skills is copy on write. RootMissing:
	// a rooted workspace's root is not a folder now (moved or renamed: an Edit of RootPath points it there again).
	Instructions string
	Skills       []string
	RootMissing  bool
}

// Member reports whether projectID is a member.
func (w Workspace) Member(projectID string) bool { return slices.Contains(w.Members, projectID) }

// Dir is where a thread whose primary is the workspace runs: RootPath when set, else
// ManagedDir.
func (w Workspace) Dir() string {
	if w.RootPath != "" {
		return w.RootPath
	}
	return w.ManagedDir
}

// Synthetic: no root; the managed dir holds the instructions and skills themselves.
func (w Workspace) Synthetic() bool { return w.RootPath == "" }

// Snapshot is every workspace, sorted by name (case-insensitively), then id. Never
// mutate it.
type Snapshot struct {
	Workspaces []Workspace
}

// Workspace returns the workspace with id.
func (s *Snapshot) Workspace(id string) (Workspace, bool) {
	if s == nil {
		return Workspace{}, false
	}
	i := slices.IndexFunc(s.Workspaces, func(w Workspace) bool { return w.ID == id })
	if i < 0 {
		return Workspace{}, false
	}
	return s.Workspaces[i], true
}

// Named returns the workspace named name, compared case-insensitively and NFC-normalised.
func (s *Snapshot) Named(name string) (Workspace, bool) {
	if s == nil {
		return Workspace{}, false
	}
	name = norm.NFC.String(strings.TrimSpace(name))
	i := slices.IndexFunc(s.Workspaces, func(w Workspace) bool { return strings.EqualFold(norm.NFC.String(w.Name), name) })
	if i < 0 {
		return Workspace{}, false
	}
	return s.Workspaces[i], true
}

// Event is published on the bus as bus.Publish[workspace.Event]. The store publishes
// Updated and Removed; *Snapshot also implements Event so a consumer can merge a
// resync into the same stream (the API's Watch does on drops).
type Event interface{ isWorkspaceEvent() }

// Updated carries a workspace's full state after a change.
type Updated struct{ Workspace Workspace }

// Removed is sent when a workspace is forgotten.
type Removed struct{ ID string }

func (Updated) isWorkspaceEvent()   {}
func (Removed) isWorkspaceEvent()   {}
func (*Snapshot) isWorkspaceEvent() {}

// CreateOptions configures Store.Create.
type CreateOptions struct {
	Name string
	// Members are project refs: an id, a name when unique, or an absolute path inside
	// one. At least one unless RootPath is set.
	Members []string
	// RootPath is an absolute folder (under Options.Home when that is set); "" for a
	// synthetic workspace.
	RootPath string
	// DefaultPrimary is a member ref or PrimaryWorkspace. "": PrimaryWorkspace for a
	// rooted workspace, else the first member given.
	DefaultPrimary string
}

// Edit is what Store.Edit changes; a field left empty stays as it is.
type Edit struct {
	// Name is a new name, free case-insensitively.
	Name string
	// Remove are members to take out (project refs, as CreateOptions.Members; an id names an
	// unregistered member too) and Add projects to add. Taking out comes first, so one call can
	// swap members; a project in both, or twice in one, is refused.
	Remove, Add []string
	// DefaultPrimary is a member after the edit (a ref) or PrimaryWorkspace. Empty: it stays,
	// and when it was a member taken out it moves (FallbackPrimary): to the first member left
	// of a synthetic workspace, else PrimaryWorkspace.
	DefaultPrimary string
	// RootPath is the folder a rooted workspace's root moved to (checked as Create's root).
	// A synthetic workspace has none to move.
	RootPath string
	// Undoing, when set, is the part of an earlier edit that this one takes back (Changes): it
	// is done only while the workspace still stands as that edit left it, checked under the
	// lock that the edit saves under, and refused with undo.ErrMoved otherwise. Only an undo's
	// way back sets it, and it only ever refuses more.
	Undoing *Change
}

// Empty reports whether e changes nothing.
func (e Edit) Empty() bool {
	return strings.TrimSpace(e.Name) == "" && len(e.Remove) == 0 && len(e.Add) == 0 &&
		strings.TrimSpace(e.DefaultPrimary) == "" && strings.TrimSpace(e.RootPath) == ""
}

// Store is the workspace store API. *Manager implements it; workspacetest.Fake is an
// in-memory fake.
type Store interface {
	// Snapshot returns the current immutable snapshot. It never returns nil.
	Snapshot() *Snapshot
	// Create saves a workspace and makes its managed dir (EnsureDirs).
	Create(ctx context.Context, opts CreateOptions) (Workspace, error)
	// Edit changes a workspace in one step: it checks every part, then saves all of them or
	// none (Edit's fields say what each part is). Nothing on disk changes but a rooted
	// workspace's links, which follow a new root.
	Edit(ctx context.Context, workspace string, e Edit) (Workspace, error)
	// Stands is how the part c of an earlier edit stands now (Changes): as that edit left it,
	// as before, changed since, or gone.
	Stands(c Change) (undo.Where, string)
	// ProjectRemoved drops an unregistered project from every workspace it is a member
	// of, the default primary moving as a removal in Edit moves it. The daemon calls it on
	// the project store's ProjectRemoved event (and at start for members already gone).
	ProjectRemoved(ctx context.Context, projectID string) error
	// Remove forgets a workspace: a synthetic one's managed dir is put aside until its undo ends
	// and then goes to the Trash (FinishGone), a rooted one's symlinks go. A synthetic one is
	// refused while Options.InUse says a thread runs in its managed dir. Its undo records the
	// workspace as it was (Gone).
	Remove(ctx context.Context, workspace string) error
	// GoneStands is how the workspace that a Remove forgot (g) stands now: as the remove left
	// it, back, or in the way of coming back.
	GoneStands(g Gone) (undo.Where, string)
	// Restore puts back the workspace that a Remove forgot, with its folder, while it stands as
	// the remove left it; refused with undo.ErrMoved otherwise.
	Restore(ctx context.Context, g Gone) (Workspace, error)
	// FinishGone does what the Remove of g held back, once its undo ended unused: its folder
	// goes on to the Trash.
	FinishGone(g Gone)
	// EnsureDirs makes the managed dir of workspace id (every workspace when id is "")
	// and, for a rooted one, re-checks its symlinks: missing ones added, dangling ones
	// removed. The thread store calls it at every spawn of a thread that references the
	// workspace; the daemon at start and when such a thread ends a turn. It also reads
	// the managed dir's instructions file and skills again and publishes Updated when
	// they changed.
	EnsureDirs(ctx context.Context, id string) error
}
