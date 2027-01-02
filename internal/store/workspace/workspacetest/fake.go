// Package workspacetest provides an in-memory workspace.Store for tests of code that
// consumes workspaces (API handlers, commands, the thread store). Managed dirs are
// <Dir>/<id>; EnsureDirs makes them only with MakeDirs. Every mutation publishes the
// same events as the real store.
package workspacetest

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/alexwaumann/code-foundry/internal/bus"
	"github.com/alexwaumann/code-foundry/internal/store/undo"
	"github.com/alexwaumann/code-foundry/internal/store/workspace"
)

// Fake implements workspace.Store.
type Fake struct {
	bus *bus.Bus
	// Dir holds the managed dirs. Default /workspaces.
	Dir string
	// MakeDirs makes Create and EnsureDirs create the managed dirs on disk.
	MakeDirs bool
	// Err, when set, is returned by every mutating method.
	Err error
	// Now is the clock for CreatedAt.
	Now func() time.Time

	mu    sync.Mutex
	next  int
	byID  map[string]workspace.Workspace
	snap  *workspace.Snapshot
	calls []string
}

var _ workspace.Store = (*Fake)(nil)

// New returns an empty fake publishing on b (a private bus if nil).
func New(b *bus.Bus) *Fake {
	if b == nil {
		b = bus.New()
	}
	return &Fake{bus: b, Dir: "/workspaces", Now: time.Now, byID: map[string]workspace.Workspace{}, snap: &workspace.Snapshot{}}
}

// Bus returns the bus the fake publishes on.
func (f *Fake) Bus() *bus.Bus { return f.bus }

// Calls returns the recorded calls ("Create login", "EnsureDirs w-1", ...).
func (f *Fake) Calls() []string {
	f.mu.Lock()
	defer f.mu.Unlock()
	return slices.Clone(f.calls)
}

// Put inserts or replaces a workspace (members sorted, ManagedDir filled when empty) and
// publishes Updated.
func (f *Fake) Put(w workspace.Workspace) workspace.Workspace {
	f.mu.Lock()
	w = f.normalize(w)
	f.byID[w.ID] = w
	f.rebuild()
	f.mu.Unlock()
	bus.Publish[workspace.Event](f.bus, workspace.Updated{Workspace: w})
	return w
}

func (f *Fake) normalize(w workspace.Workspace) workspace.Workspace {
	w.Members = slices.Sorted(slices.Values(w.Members))
	w.Members = slices.Compact(w.Members)
	if w.ManagedDir == "" {
		w.ManagedDir = filepath.Join(f.Dir, w.ID)
	}
	return w
}

// Snapshot implements workspace.Store.
func (f *Fake) Snapshot() *workspace.Snapshot {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.snap
}

func (f *Fake) rebuild() {
	out := make([]workspace.Workspace, 0, len(f.byID))
	for _, w := range f.byID {
		out = append(out, w)
	}
	slices.SortFunc(out, func(a, b workspace.Workspace) int {
		if c := strings.Compare(strings.ToLower(a.Name), strings.ToLower(b.Name)); c != 0 {
			return c
		}
		return strings.Compare(a.ID, b.ID)
	})
	f.snap = &workspace.Snapshot{Workspaces: out}
}

func (f *Fake) record(call string) error {
	f.calls = append(f.calls, call)
	return f.Err
}

// Create implements workspace.Store: members are taken as ids as given.
func (f *Fake) Create(_ context.Context, o workspace.CreateOptions) (workspace.Workspace, error) {
	f.mu.Lock()
	if err := f.record("Create " + o.Name); err != nil {
		f.mu.Unlock()
		return workspace.Workspace{}, err
	}
	if _, ok := f.snap.Named(o.Name); ok {
		f.mu.Unlock()
		return workspace.Workspace{}, fmt.Errorf("%w: a workspace named %q exists", workspace.ErrFailedPrecondition, o.Name)
	}
	f.next++
	w := workspace.Workspace{ID: "w-" + strconv.Itoa(f.next), Name: o.Name, RootPath: o.RootPath, Members: o.Members,
		DefaultPrimary: o.DefaultPrimary, CreatedAt: f.Now()}
	if w.DefaultPrimary == "" {
		w.DefaultPrimary = workspace.PrimaryWorkspace
		if o.RootPath == "" && len(o.Members) > 0 {
			w.DefaultPrimary = o.Members[0]
		}
	}
	w = f.normalize(w)
	makeDirs := f.MakeDirs
	f.mu.Unlock()
	if makeDirs {
		if err := os.MkdirAll(w.ManagedDir, 0o755); err != nil {
			return workspace.Workspace{}, err
		}
	}
	return f.Put(w), nil
}

// change applies fn to the workspace ref names and publishes it.
func (f *Fake) change(call, ref string, fn func(*workspace.Workspace) error) (workspace.Workspace, error) {
	f.mu.Lock()
	if err := f.record(call); err != nil {
		f.mu.Unlock()
		return workspace.Workspace{}, err
	}
	w, err := workspace.ResolveWorkspace(f.snap, ref)
	if err != nil {
		f.mu.Unlock()
		return workspace.Workspace{}, err
	}
	w.Members = slices.Clone(w.Members)
	if err := fn(&w); err != nil {
		f.mu.Unlock()
		return workspace.Workspace{}, err
	}
	f.mu.Unlock()
	return f.Put(w), nil
}

// Stands implements workspace.Store, taking every project for registered.
func (f *Fake) Stands(c workspace.Change) (undo.Where, string) {
	f.mu.Lock()
	w, ok := f.byID[c.Workspace]
	f.mu.Unlock()
	return workspace.StandsIn(w, ok, c, nil)
}

// Edit implements workspace.Store, with project refs taken as ids and the root as given,
// checking every part before it changes anything, as the real store does. It records
// "Edit <ref> <part> ..." with the parts that are set: name=, -<removed>, +<added>,
// primary= and root=.
func (f *Fake) Edit(_ context.Context, ref string, e workspace.Edit) (workspace.Workspace, error) {
	return f.change(editCall(ref, e), ref, func(w *workspace.Workspace) error {
		if e.Empty() {
			return fmt.Errorf("%w: nothing to change", workspace.ErrInvalidArgument)
		}
		if e.Undoing != nil {
			if where, why := workspace.StandsIn(*w, true, *e.Undoing, nil); where != undo.AsLeft {
				return fmt.Errorf("%w: %s", undo.ErrMoved, why)
			}
		}
		for i, p := range e.Remove {
			switch {
			case !w.Member(p):
				return fmt.Errorf("%w: %q is not a member of workspace %s", workspace.ErrNotFound, p, w.Name)
			case slices.Contains(e.Remove[:i], p) || slices.Contains(e.Add, p):
				return fmt.Errorf("%w: project %s is listed twice", workspace.ErrInvalidArgument, p)
			}
		}
		for i, p := range e.Add {
			switch {
			case slices.Contains(e.Add[:i], p):
				return fmt.Errorf("%w: project %s is listed twice", workspace.ErrInvalidArgument, p)
			case w.Member(p):
				return fmt.Errorf("%w: %s is already in workspace %s", workspace.ErrFailedPrecondition, p, w.Name)
			}
		}
		if e.Name != "" {
			if o, ok := f.snap.Named(e.Name); ok && o.ID != w.ID {
				return fmt.Errorf("%w: a workspace named %q exists", workspace.ErrFailedPrecondition, e.Name)
			}
		}
		if e.RootPath != "" && w.Synthetic() {
			return fmt.Errorf("%w: workspace %s has no root", workspace.ErrFailedPrecondition, w.Name)
		}
		primary := w.DefaultPrimary
		w.Members = slices.DeleteFunc(w.Members, func(id string) bool { return slices.Contains(e.Remove, id) })
		w.Members = append(w.Members, e.Add...)
		slices.Sort(w.Members)
		switch {
		case e.DefaultPrimary != "":
			if e.DefaultPrimary != workspace.PrimaryWorkspace && !w.Member(e.DefaultPrimary) {
				return fmt.Errorf("%w: %q is not a member of workspace %s", workspace.ErrNotFound, e.DefaultPrimary, w.Name)
			}
			w.DefaultPrimary = e.DefaultPrimary
		case slices.Contains(e.Remove, primary):
			w.DefaultPrimary = workspace.FallbackPrimary(*w)
		}
		if e.Name != "" {
			w.Name = e.Name
		}
		if e.RootPath != "" {
			w.RootPath = e.RootPath
		}
		return nil
	})
}

// editCall is what Edit records.
func editCall(ref string, e workspace.Edit) string {
	parts := []string{"Edit", ref}
	if e.Name != "" {
		parts = append(parts, "name="+e.Name)
	}
	for _, p := range e.Remove {
		parts = append(parts, "-"+p)
	}
	for _, p := range e.Add {
		parts = append(parts, "+"+p)
	}
	if e.DefaultPrimary != "" {
		parts = append(parts, "primary="+e.DefaultPrimary)
	}
	if e.RootPath != "" {
		parts = append(parts, "root="+e.RootPath)
	}
	return strings.Join(parts, " ")
}

// Remove implements workspace.Store, recording its undo as the real store does: a synthetic
// workspace's folder is held at <Dir>/.held/<id>/<id>, on disk only with MakeDirs.
func (f *Fake) Remove(ctx context.Context, ref string) error {
	f.mu.Lock()
	if err := f.record("Remove " + ref); err != nil {
		f.mu.Unlock()
		return err
	}
	w, err := workspace.ResolveWorkspace(f.snap, ref)
	if err != nil {
		f.mu.Unlock()
		return err
	}
	g := workspace.Gone{ID: w.ID, Name: w.Name, RootPath: w.RootPath, Members: slices.Clone(w.Members), DefaultPrimary: w.DefaultPrimary,
		CreatedAt: w.CreatedAt.UnixMilli()}
	if w.RootPath == "" {
		g.Held = filepath.Join(f.Dir, ".held", w.ID, w.ID)
	}
	if err := undo.RecordPending(ctx, g.Part()); err != nil {
		f.mu.Unlock()
		return err
	}
	if f.MakeDirs && g.Held != "" {
		if err := os.MkdirAll(filepath.Dir(g.Held), 0o755); err == nil {
			_ = os.Rename(w.ManagedDir, g.Held)
		}
	}
	delete(f.byID, w.ID)
	f.rebuild()
	f.mu.Unlock()
	undo.Happened(ctx, g.Part())
	bus.Publish[workspace.Event](f.bus, workspace.Removed{ID: w.ID})
	return nil
}

// GoneStands implements workspace.Store: as the real store, but for the folder, which it takes
// for where the remove left it.
func (f *Fake) GoneStands(g workspace.Gone) (undo.Where, string) {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.goneStands(g)
}

func (f *Fake) goneStands(g workspace.Gone) (undo.Where, string) {
	if _, ok := f.byID[g.ID]; ok {
		return undo.AsBefore, ""
	}
	if w, ok := f.snap.Named(g.Name); ok {
		return undo.Moved, "a workspace named “" + w.Name + "” was made since"
	}
	return undo.AsLeft, ""
}

// Restore implements workspace.Store: the workspace of g comes back as it was.
func (f *Fake) Restore(_ context.Context, g workspace.Gone) (workspace.Workspace, error) {
	f.mu.Lock()
	if err := f.record("Restore " + g.ID); err != nil {
		f.mu.Unlock()
		return workspace.Workspace{}, err
	}
	switch where, why := f.goneStands(g); where {
	case undo.AsBefore:
		w := f.byID[g.ID]
		f.mu.Unlock()
		return w, nil
	case undo.AsLeft:
	default:
		f.mu.Unlock()
		return workspace.Workspace{}, fmt.Errorf("%w: %w: workspace %s: %s", workspace.ErrFailedPrecondition, undo.ErrMoved, g.Name, why)
	}
	w := workspace.Workspace{ID: g.ID, Name: g.Name, RootPath: g.RootPath, Members: slices.Clone(g.Members), DefaultPrimary: g.DefaultPrimary,
		CreatedAt: time.UnixMilli(g.CreatedAt)}
	w = f.normalize(w)
	if f.MakeDirs && g.Held != "" {
		_ = os.Rename(g.Held, w.ManagedDir)
	}
	f.mu.Unlock()
	return f.Put(w), nil
}

// FinishGone implements workspace.Store: it records the call, and with MakeDirs the held folder
// goes to <Dir>/.Trash/<id>.
func (f *Fake) FinishGone(g workspace.Gone) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.calls = append(f.calls, "FinishGone "+g.ID)
	if f.MakeDirs && g.Held != "" {
		to := filepath.Join(f.Dir, ".Trash", g.ID)
		if err := os.MkdirAll(filepath.Dir(to), 0o755); err == nil {
			_ = os.Rename(g.Held, to)
		}
	}
}

// ProjectRemoved implements workspace.Store: the project leaves every workspace, a
// default primary that was it moving as in the real store (workspace.DropMember).
func (f *Fake) ProjectRemoved(_ context.Context, project string) error {
	f.mu.Lock()
	f.calls = append(f.calls, "ProjectRemoved "+project)
	var changed []workspace.Workspace
	for _, w := range f.byID {
		if !w.Member(project) {
			continue
		}
		w.Members = slices.Clone(w.Members)
		workspace.DropMember(&w, project)
		changed = append(changed, w)
	}
	f.mu.Unlock()
	for _, w := range changed {
		f.Put(w)
	}
	return nil
}

// EnsureDirs records "EnsureDirs <id>" and, with MakeDirs, makes the managed dirs.
func (f *Fake) EnsureDirs(_ context.Context, id string) error {
	f.mu.Lock()
	f.calls = append(f.calls, strings.TrimSpace("EnsureDirs "+id))
	snap, makeDirs := f.snap, f.MakeDirs
	f.mu.Unlock()
	if !makeDirs {
		return nil
	}
	for _, w := range snap.Workspaces {
		if id == "" || w.ID == id {
			if err := os.MkdirAll(w.ManagedDir, 0o755); err != nil {
				return err
			}
		}
	}
	return nil
}
