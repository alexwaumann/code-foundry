package workspace

import (
	"cmp"
	"context"
	"database/sql"
	"errors"
	"fmt"
	"log/slog"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/alexwaumann/code-foundry/internal/bus"
	"github.com/alexwaumann/code-foundry/internal/fsx"
	"github.com/alexwaumann/code-foundry/internal/held"
	"github.com/alexwaumann/code-foundry/internal/store/project"
	"github.com/alexwaumann/code-foundry/internal/store/undo"
	"github.com/alexwaumann/code-foundry/internal/trash"
)

// ProjectSource is the part of the project store workspaces need: resolving member
// refs. *project.Git implements it.
type ProjectSource interface {
	Snapshot() *project.Snapshot
}

// Options configures a Manager. DB, Projects, Dir and Held.Dir are required.
type Options struct {
	DB       *sql.DB
	Projects ProjectSource
	// Dir holds the managed dirs, one per workspace id (paths.Workspaces:
	// <config home>/workspaces).
	Dir string
	// Home, when set, is the folder every root path must be inside (the user's home),
	// and never a root itself.
	Home string
	// InUse, when set, refuses Remove of a synthetic workspace (whose managed dir goes)
	// while a thread runs there; the daemon wires it to the thread store, which this
	// store never looks at. The error names the threads.
	InUse func(Workspace) error
	// Held is where Remove puts a synthetic workspace's folder aside until its undo ends, when
	// it goes on to the Trash (paths.Held). Its Dir is required; its Trash is trash.Move and its
	// Log the store's when nil. A test gives a Trash of its own.
	Held held.Place
	Bus  *bus.Bus     // default: a private bus
	Log  *slog.Logger // default: slog.Default()
	Now  func() time.Time
}

// Manager is the Store backed by SQLite.
type Manager struct {
	opts Options
	log  *slog.Logger
	// mu serializes mutations. Reads use snap.
	mu   sync.Mutex
	byID map[string]Workspace
	snap atomic.Pointer[Snapshot]
}

var _ Store = (*Manager)(nil)

// New loads persisted workspaces and makes their managed dirs (EnsureDirs; a failure is
// logged, the store still opens).
func New(ctx context.Context, opts Options) (*Manager, error) {
	if opts.DB == nil || opts.Projects == nil || opts.Dir == "" || opts.Held.Dir == "" {
		return nil, errors.New("workspace: Options.DB, Options.Projects, Options.Dir and Options.Held.Dir are required")
	}
	if opts.Bus == nil {
		opts.Bus = bus.New()
	}
	if opts.Log == nil {
		opts.Log = slog.Default()
	}
	if opts.Held.Trash == nil {
		opts.Held.Trash = trash.Move
	}
	if opts.Held.Log == nil {
		opts.Held.Log = opts.Log
	}
	if opts.Now == nil {
		opts.Now = time.Now
	}
	rows, err := loadWorkspaces(ctx, opts.DB)
	if err != nil {
		return nil, err
	}
	m := &Manager{opts: opts, log: opts.Log, byID: make(map[string]Workspace, len(rows))}
	for _, w := range rows {
		w.ManagedDir = m.managedDir(w.ID)
		m.byID[w.ID] = w
	}
	m.rebuild()
	if err := m.EnsureDirs(ctx, ""); err != nil {
		m.log.Warn("workspace managed dirs", "err", err)
	}
	return m, nil
}

// Bus returns the bus events are published on.
func (m *Manager) Bus() *bus.Bus { return m.opts.Bus }

// Snapshot implements Store.
func (m *Manager) Snapshot() *Snapshot { return m.snap.Load() }

func (m *Manager) managedDir(id string) string { return filepath.Join(m.opts.Dir, id) }

// rebuild publishes a new snapshot and the events of what changed in it. Callers hold m.mu (or
// own m exclusively).
func (m *Manager) rebuild(events ...Event) {
	out := make([]Workspace, 0, len(m.byID))
	for _, w := range m.byID {
		out = append(out, w)
	}
	sortWorkspaces(out)
	bus.Commit(m.opts.Bus, func() { m.snap.Store(&Snapshot{Workspaces: out}) }, bus.Each(events)...)
}

// commit persists w, publishes the snapshot and emits Updated. Callers hold m.mu.
func (m *Manager) commit(ctx context.Context, w Workspace, parts ...undo.Part) (Workspace, error) {
	w = withContents(w)
	if err := saveWorkspace(context.WithoutCancel(ctx), m.opts.DB, w, parts); err != nil {
		return Workspace{}, err
	}
	m.byID[w.ID] = w
	m.rebuild(Updated{Workspace: w})
	return w, nil
}

// resolveMembers resolves project refs to ids, refusing duplicates.
func (m *Manager) resolveMembers(refs []string) ([]string, error) {
	snap := m.opts.Projects.Snapshot()
	var ids []string
	for _, ref := range refs {
		r, err := ResolveProject(snap, ref)
		if err != nil {
			return nil, err
		}
		if slices.Contains(ids, r.ID) {
			return nil, fmt.Errorf("%w: project %s is listed twice", ErrInvalidArgument, r.Name)
		}
		ids = append(ids, r.ID)
	}
	return ids, nil
}

// cleanRoot validates a root path: absolute, an existing folder, inside Options.Home
// when set but not Home itself, and neither a registered project's checkout or worktree
// nor inside one (a thread whose primary is the workspace would run in that project's
// checkout without being one of its threads); returned cleaned with symlinks resolved.
func (m *Manager) cleanRoot(root string) (string, error) {
	root = strings.TrimSpace(root)
	if root == "" {
		return "", nil
	}
	root, err := m.rootFolder(root)
	if err != nil {
		return "", err
	}
	for _, r := range m.opts.Projects.Snapshot().Projects {
		paths := []string{r.Path}
		for _, w := range r.Worktrees {
			paths = append(paths, w.Path)
		}
		for _, p := range paths {
			if p != "" && Within(root, p) {
				return "", fmt.Errorf("%w: root %s is inside project %s (%s); add the project with projects instead",
					ErrInvalidArgument, root, r.Name, p)
			}
		}
	}
	return root, nil
}

// rootFolder is cleanRoot's check of the folder itself.
func (m *Manager) rootFolder(root string) (string, error) {
	if !filepath.IsAbs(root) {
		return "", fmt.Errorf("%w: root %q must be an absolute path", ErrInvalidArgument, root)
	}
	fi, err := os.Stat(root)
	if err != nil || !fi.IsDir() {
		return "", fmt.Errorf("%w: root %s is not a folder", ErrInvalidArgument, root)
	}
	root = realPath(root)
	if m.opts.Home != "" {
		home := realPath(m.opts.Home)
		switch {
		case !fsx.Within(home, root):
			return "", fmt.Errorf("%w: root %s is outside your home directory", ErrInvalidArgument, root)
		case root == home:
			return "", fmt.Errorf("%w: your home directory cannot be a workspace's root (its .claude is your own Claude config); pick a folder inside it", ErrInvalidArgument)
		}
	}
	return root, nil
}

// primaryOf resolves a default primary ref for w: a member, or PrimaryWorkspace. A
// registered project whose id or name is "workspace" wins over the keyword (IsKeyword).
func (m *Manager) primaryOf(w Workspace, ref string) (string, error) {
	snap := m.opts.Projects.Snapshot()
	if IsKeyword(snap, ref) {
		return PrimaryWorkspace, nil
	}
	return memberRef(w, snap, ref)
}

// FallbackPrimary is where new threads of w start once its default primary is gone:
// the first member left of a synthetic workspace (its managed dir holds no code), else
// PrimaryWorkspace.
func FallbackPrimary(w Workspace) string {
	if w.Synthetic() && len(w.Members) > 0 {
		return w.Members[0]
	}
	return PrimaryWorkspace
}

// Create implements Store.
func (m *Manager) Create(ctx context.Context, o CreateOptions) (Workspace, error) {
	name, err := cleanName(o.Name)
	if err != nil {
		return Workspace{}, err
	}
	root, err := m.cleanRoot(o.RootPath)
	if err != nil {
		return Workspace{}, err
	}
	given, err := m.resolveMembers(o.Members)
	if err != nil {
		return Workspace{}, err
	}
	if len(given) == 0 && root == "" {
		return Workspace{}, fmt.Errorf("%w: a workspace needs at least one project or a root folder", ErrInvalidArgument)
	}
	id, err := newID()
	if err != nil {
		return Workspace{}, err
	}
	w := Workspace{ID: id, Name: name, RootPath: root, Members: sortedMembers(given), ManagedDir: m.managedDir(id),
		CreatedAt: m.opts.Now().Truncate(time.Millisecond)}
	switch {
	case strings.TrimSpace(o.DefaultPrimary) != "":
		if w.DefaultPrimary, err = m.primaryOf(w, o.DefaultPrimary); err != nil {
			return Workspace{}, err
		}
	case root != "" || len(given) == 0:
		w.DefaultPrimary = PrimaryWorkspace
	default:
		w.DefaultPrimary = given[0]
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	if err := nameFree(m.Snapshot(), name, ""); err != nil {
		return Workspace{}, err
	}
	if err := ensureDir(m.log, w); err != nil {
		return Workspace{}, err
	}
	saved, err := m.commit(ctx, w)
	if err != nil {
		_ = removeDir(m.log, m.opts.Dir, w)
		return Workspace{}, err
	}
	w = saved
	m.log.Info("workspace created", "workspace", w.ID, "name", w.Name, "members", len(w.Members), "root", w.RootPath, "dir", w.ManagedDir)
	return w, nil
}

// update applies fn to the workspace ref names and commits it. Callers do not hold m.mu.
func (m *Manager) update(ctx context.Context, ref string, fn func(*Workspace) error) (Workspace, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	w, err := ResolveWorkspace(m.Snapshot(), ref)
	if err != nil {
		return Workspace{}, err
	}
	w.Members = slices.Clone(w.Members)
	if err := fn(&w); err != nil {
		return Workspace{}, err
	}
	return m.commit(ctx, w)
}

// Edit implements Store. What needs no workspace (the name's form, the root folder, the
// projects added) is checked before the lock; the rest against the workspace under it. Then
// one transaction saves the record (commit). A new root's links are made before it is saved,
// from the edited record, and made again from the old one when the links or the save fail:
// links are derived from the record (ensureDir, which every spawn and start runs again), so
// what a crash between the two leaves is mended by the next spawn.
func (m *Manager) Edit(ctx context.Context, ref string, e Edit) (Workspace, error) {
	if e.Empty() {
		return Workspace{}, fmt.Errorf("%w: nothing to change", ErrInvalidArgument)
	}
	var name, root string
	var err error
	if strings.TrimSpace(e.Name) != "" {
		if name, err = cleanName(e.Name); err != nil {
			return Workspace{}, err
		}
	}
	if strings.TrimSpace(e.RootPath) != "" {
		if root, err = m.cleanRoot(e.RootPath); err != nil {
			return Workspace{}, err
		}
	}
	add, err := m.resolveMembers(e.Add)
	if err != nil {
		return Workspace{}, err
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	before, err := ResolveWorkspace(m.Snapshot(), ref)
	if err != nil {
		return Workspace{}, err
	}
	if e.Undoing != nil {
		if where, why := StandsIn(before, true, *e.Undoing, m.opts.Projects.Snapshot()); where != undo.AsLeft {
			return Workspace{}, fmt.Errorf("%w: %s", undo.ErrMoved, cmp.Or(why, "it is as it was before already"))
		}
	}
	w := before
	w.Members = slices.Clone(w.Members)
	remove, err := m.takenOut(w, e.Remove, add)
	if err != nil {
		return Workspace{}, err
	}
	for _, pid := range add {
		if w.Member(pid) {
			r, _ := m.opts.Projects.Snapshot().Project(pid)
			return Workspace{}, fmt.Errorf("%w: %s is already in workspace %s", ErrFailedPrecondition, cmp.Or(r.Name, pid), w.Name)
		}
	}
	w.Members = slices.DeleteFunc(w.Members, func(id string) bool { return slices.Contains(remove, id) })
	w.Members = sortedMembers(append(w.Members, add...))
	switch {
	case strings.TrimSpace(e.DefaultPrimary) != "":
		if w.DefaultPrimary, err = m.primaryOf(w, e.DefaultPrimary); err != nil {
			return Workspace{}, err
		}
	case slices.Contains(remove, w.DefaultPrimary):
		w.DefaultPrimary = FallbackPrimary(w)
	}
	if name != "" {
		if err := nameFree(m.Snapshot(), name, w.ID); err != nil {
			return Workspace{}, err
		}
		w.Name = name
	}
	if root != "" {
		if w.Synthetic() {
			return Workspace{}, fmt.Errorf("%w: workspace %s has no root (its folder is %s); a root is set when it is created", ErrFailedPrecondition, w.Name, w.ManagedDir)
		}
		w.RootPath = root
		if err := ensureDir(m.log, w); err != nil {
			m.relink(before)
			return Workspace{}, err
		}
	}
	saved, err := m.commit(ctx, w, Changes(before, w)...)
	if err != nil {
		if root != "" {
			m.relink(before)
		}
		return Workspace{}, err
	}
	m.log.Info("workspace edited", "workspace", w.ID, "name", saved.Name, "added", add, "removed", remove,
		"default_primary", saved.DefaultPrimary, "root", saved.RootPath)
	return saved, nil
}

// takenOut resolves Edit's Remove refs against w's members, refusing one listed twice or
// also added (add, resolved).
func (m *Manager) takenOut(w Workspace, refs, add []string) ([]string, error) {
	snap := m.opts.Projects.Snapshot()
	var out []string
	for _, ref := range refs {
		pid, err := memberRef(w, snap, ref)
		if err != nil {
			return nil, err
		}
		name := pid
		if r, ok := snap.Project(pid); ok {
			name = r.Name
		}
		switch {
		case slices.Contains(out, pid):
			return nil, fmt.Errorf("%w: project %s is listed twice", ErrInvalidArgument, name)
		case slices.Contains(add, pid):
			return nil, fmt.Errorf("%w: project %s is both added and taken out", ErrInvalidArgument, name)
		}
		out = append(out, pid)
	}
	return out, nil
}

// relink makes w's links again after an Edit that did not save: they follow the record that
// stays. A failure is logged; the next spawn tries again.
func (m *Manager) relink(w Workspace) {
	if err := ensureDir(m.log, w); err != nil {
		m.log.Warn("workspace links not put back after a failed edit; the next spawn makes them", "workspace", w.ID, "err", err)
	}
}

// DropMember removes pid from w's members (in place); a default primary that was pid
// moves (FallbackPrimary). The workspacetest fake uses it too.
func DropMember(w *Workspace, pid string) {
	w.Members = slices.DeleteFunc(w.Members, func(id string) bool { return id == pid })
	if w.DefaultPrimary == pid {
		w.DefaultPrimary = FallbackPrimary(*w)
	}
}

// ProjectRemoved implements Store.
func (m *Manager) ProjectRemoved(ctx context.Context, projectID string) error {
	var errs []error
	for _, w := range m.Snapshot().Workspaces {
		if !w.Member(projectID) {
			continue
		}
		_, err := m.update(ctx, w.ID, func(w *Workspace) error {
			// Registered again since (an undo of its removal), its place comes back rather than goes.
			if _, back := m.opts.Projects.Snapshot().Project(projectID); back || !w.Member(projectID) {
				return nil
			}
			DropMember(w, projectID)
			m.log.Info("unregistered project dropped from workspace", "workspace", w.ID, "project", projectID, "default_primary", w.DefaultPrimary)
			return nil
		})
		errs = append(errs, err)
	}
	return errors.Join(errs...)
}

// Remove implements Store.
func (m *Manager) Remove(ctx context.Context, ref string) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	w, err := ResolveWorkspace(m.Snapshot(), ref)
	if err != nil {
		return err
	}
	if w.Synthetic() && m.opts.InUse != nil {
		if err := m.opts.InUse(w); err != nil {
			return fmt.Errorf("%w: workspace %s: %w", ErrFailedPrecondition, w.Name, err)
		}
	}
	// Its undo is written before anything goes and made live with what went (Gone, with where its
	// folder is held): a crash in between leaves a record that the next start settles by what
	// stands (GoneStands), and a held folder that no undo names then goes to the Trash.
	g := goneOf(w)
	if _, err := os.Lstat(w.ManagedDir); w.Synthetic() && errors.Is(err, os.ErrNotExist) {
		g.NoFolder = true // nothing is held, and the undo makes it anew
	}
	if err := undo.RecordPending(ctx, g.Part()); err != nil {
		return err
	}
	var went []undo.Part
	defer func() { undo.Happened(ctx, went...) }()
	// The rows go first, so that a crash before the folder moves leaves it where the undo finds
	// it. Where the folder cannot be put aside, they come back, and nothing has changed.
	bg := context.WithoutCancel(ctx)
	if err := deleteWorkspace(bg, m.opts.DB, w.ID); err != nil {
		return err
	}
	aside, err := m.holdDir(w)
	if err != nil {
		saveErr := saveWorkspace(bg, m.opts.DB, w, nil)
		if saveErr == nil {
			return fmt.Errorf("%w: %w; nothing changed", ErrFailedPrecondition, err)
		}
		err = fmt.Errorf("%w; the workspace is removed, and its folder stays: %w", err, saveErr)
	}
	g.Held = aside
	went = append(went, g.Part())
	delete(m.byID, w.ID)
	m.rebuild(Removed{ID: w.ID})
	m.log.Info("workspace removed", "workspace", w.ID, "name", w.Name, "synthetic", w.Synthetic(), "held", aside)
	return err
}

// EnsureDirs implements Store.
func (m *Manager) EnsureDirs(_ context.Context, id string) error {
	var errs []error
	for _, w := range m.Snapshot().Workspaces {
		if id == "" || w.ID == id {
			errs = append(errs, m.ensureDir(w.ID))
			m.refreshContents(w.ID)
		}
	}
	return errors.Join(errs...)
}

// ensureDir makes workspace id's managed dir and links while it still exists: a Remove
// since the snapshot has deleted them.
func (m *Manager) ensureDir(id string) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	w, ok := m.byID[id]
	if !ok {
		return nil
	}
	return ensureDir(m.log, w)
}

// refreshContents reads workspace id's instructions file and skills again; when they
// changed it publishes the snapshot and Updated (nothing is persisted: they live on disk).
func (m *Manager) refreshContents(id string) {
	m.mu.Lock()
	defer m.mu.Unlock()
	w, ok := m.byID[id]
	if !ok {
		return
	}
	next := withContents(w)
	if sameContents(w, next) {
		return
	}
	m.byID[id] = next
	m.rebuild(Updated{Workspace: next})
}
