package workspace

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"time"

	"github.com/alexwaumann/code-foundry/internal/held"
	"github.com/alexwaumann/code-foundry/internal/store/undo"
)

// Gone is a workspace that Remove forgot, as its undo records it (internal/store/undo): the record
// as it was, and where its folder is held until the undo ends (internal/held). Held is "" for a
// rooted workspace, whose folder held only links to its root, for a synthetic one whose folder
// was not there (NoFolder), and for one whose folder stayed where it was.
type Gone struct {
	ID             string   `json:"id"`
	Name           string   `json:"name"`
	RootPath       string   `json:"rootPath,omitempty"`
	Members        []string `json:"members,omitempty"`
	DefaultPrimary string   `json:"defaultPrimary"`
	CreatedAt      int64    `json:"createdAt"` // Unix milliseconds
	Held           string   `json:"held,omitempty"`
	NoFolder       bool     `json:"noFolder,omitempty"`
}

// goneOf is w as Remove's undo records it, before its folder moved.
func goneOf(w Workspace) Gone {
	return Gone{ID: w.ID, Name: w.Name, RootPath: w.RootPath, Members: slices.Clone(w.Members), DefaultPrimary: w.DefaultPrimary,
		CreatedAt: w.CreatedAt.UnixMilli()}
}

// Part is g as its undo records it, named by the workspace's id.
func (g Gone) Part() undo.Part {
	data, _ := json.Marshal(g) // strings and a number: it cannot fail
	return undo.Part{ID: g.ID, Data: data}
}

// ParseGone is the Gone that p records.
func ParseGone(p undo.Part) (Gone, error) {
	var g Gone
	if err := json.Unmarshal(p.Data, &g); err != nil || g.ID == "" || g.Name == "" {
		return Gone{}, fmt.Errorf("workspace: an undo part of a removed workspace that this version cannot read: %s", p.Data)
	}
	return g, nil
}

// GoneStands is how the workspace of g stands now, beside the Remove that forgot it: gone, as the
// remove left it, with its folder where the undo finds it; back; or in the way of coming back (a
// workspace of its name made since, its folder gone from where it went).
func (m *Manager) GoneStands(g Gone) (undo.Where, string) {
	return goneStands(m.Snapshot(), m.managedDir(g.ID), m.opts.Held, g)
}

// goneStands is GoneStands in snap, with dir the folder of g's workspace and hold the place that
// keeps its folder.
func goneStands(snap *Snapshot, dir string, hold held.Place, g Gone) (undo.Where, string) {
	if _, ok := snap.Workspace(g.ID); ok {
		return undo.AsBefore, ""
	}
	if w, ok := snap.Named(g.Name); ok {
		return undo.Moved, "a workspace named “" + w.Name + "” was made since"
	}
	if g.RootPath != "" || g.NoFolder {
		return undo.AsLeft, "" // its folder held nothing of its own: it comes back made anew
	}
	if g.Held == "" {
		if fi, err := os.Lstat(dir); err == nil && fi.IsDir() {
			return undo.AsLeft, "" // a crash before the folder was put aside: it is where it was
		}
		// A crash between putting the folder aside and the record of where: the next start
		// moves it on to the Trash, as no undo names it.
		return undo.Moved, "its folder went to the Trash, where the app did not hear"
	}
	if !hold.Holds(g.Held) {
		return undo.Moved, "its folder is no longer where the app kept it"
	}
	if _, err := os.Lstat(dir); !errors.Is(err, os.ErrNotExist) {
		return undo.Moved, "something is in its folder's place, " + dir
	}
	return undo.AsLeft, ""
}

// FinishGone does what Remove held back for g's undo, once it ended unused: the folder it put
// aside goes on to the Trash (held.Place.Release: never deleted, safe to run twice).
func (m *Manager) FinishGone(g Gone) {
	if g.Held != "" {
		m.opts.Held.Release(g.Held)
	}
}

// HeldBy is where the part p of a workspace's removal holds its folder, "" when it holds none:
// what the start keeps of the held folders (held.Place.Sweep).
func HeldBy(p undo.Part) string {
	g, err := ParseGone(p)
	if err != nil {
		return ""
	}
	return g.Held
}

// Restore puts back the workspace that Remove forgot (g): its record, its folder from where it is
// held, and its members that are still registered (one unregistered since would have left it too,
// the default moving as then). It is done only while the workspace stands as the remove left it
// (GoneStands), checked under the lock that Create and Remove save under, and refused with
// undo.ErrMoved otherwise. Where it is back already, Restore answers it as it is.
func (m *Manager) Restore(ctx context.Context, g Gone) (Workspace, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	dir := m.managedDir(g.ID)
	switch where, why := goneStands(m.Snapshot(), dir, m.opts.Held, g); where {
	case undo.AsBefore:
		return m.byID[g.ID], nil
	case undo.AsLeft:
	default:
		return Workspace{}, fmt.Errorf("%w: %w: workspace %s: %s", ErrFailedPrecondition, undo.ErrMoved, g.Name, why)
	}
	w := Workspace{ID: g.ID, Name: g.Name, RootPath: g.RootPath, Members: slices.Clone(g.Members), DefaultPrimary: g.DefaultPrimary,
		ManagedDir: dir, CreatedAt: time.UnixMilli(g.CreatedAt)}
	projects := m.opts.Projects.Snapshot()
	for _, pid := range g.Members {
		if _, ok := projects.Project(pid); !ok {
			DropMember(&w, pid)
		}
	}
	if g.Held != "" {
		if err := m.opts.Held.Back(g.Held, dir); err != nil {
			return Workspace{}, fmt.Errorf("workspace %s: its folder could not come back: %w", g.Name, err)
		}
	}
	if err := ensureDir(m.log, w); err != nil {
		m.log.Warn("restored workspace: its folder", "workspace", w.ID, "err", err)
	}
	saved, err := m.commit(ctx, w)
	if err != nil {
		switch {
		case g.Held == "":
			_ = removeDir(m.log, m.opts.Dir, w) // the links ensureDir made
		default:
			if backErr := os.Rename(dir, g.Held); backErr != nil {
				m.log.Warn("restored workspace not saved: its folder stays", "workspace", w.ID, "dir", dir, "err", backErr)
			}
		}
		return Workspace{}, err
	}
	if g.Held != "" {
		m.opts.Held.Release(g.Held) // the folder that held it, now empty
	}
	m.log.Info("workspace restored", "workspace", w.ID, "name", w.Name, "members", len(w.Members), "from", g.Held)
	return saved, nil
}

// holdDir is Remove's removeDir: a synthetic workspace's folder is put aside until the undo ends
// (Options.Held), and the answer is where it is held; a rooted one's links go, as removeDir takes
// them. Where the folder cannot be put aside, nothing has moved.
func (m *Manager) holdDir(w Workspace) (string, error) {
	if w.RootPath != "" || w.ManagedDir == "" || filepath.Dir(filepath.Clean(w.ManagedDir)) != filepath.Clean(m.opts.Dir) {
		return "", removeDir(m.log, m.opts.Dir, w)
	}
	if _, err := os.Lstat(w.ManagedDir); errors.Is(err, os.ErrNotExist) {
		return "", nil
	}
	aside, err := m.opts.Held.Take(w.ManagedDir)
	if err != nil {
		return "", fmt.Errorf("workspace %s: its folder could not be put aside for the undo: %w", w.Name, err)
	}
	m.log.Info("workspace folder put aside until its undo ends", "workspace", w.ID, "held", aside)
	return aside, nil
}
