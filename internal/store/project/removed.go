package project

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"time"

	"github.com/alexwaumann/code-foundry/internal/fsx"
	"github.com/alexwaumann/code-foundry/internal/refuse"
	"github.com/alexwaumann/code-foundry/internal/store/undo"
)

// Registration is a project as project.remove's undo records it: what its registration held
// (its name, when it was added, its include patterns), the worktrees the app made for it, which
// the removal holds back until the undo ends instead of removing them at once, and what tells its
// repository from another one at its folder since (folderStands). project.delete's undo records
// it too, with where its folder is held until the undo ends.
type Registration struct {
	ID             string   `json:"id"`
	Path           string   `json:"path"`
	Name           string   `json:"name"`
	RegisteredAt   int64    `json:"registeredAt"` // Unix milliseconds
	IncludeIgnored []string `json:"includeIgnored,omitempty"`
	// Worktrees are the paths of the worktrees the app made for it that are not the main one:
	// the ones today's removal would have cleaned up at once.
	Worktrees []string `json:"worktrees,omitempty"`
	// Git, OriginURL and Head are its Repository: whether it had git, its origin without a login
	// (withoutLogin: never a token in the record), and the commit its main checkout was at.
	Git       bool   `json:"git,omitempty"`
	OriginURL string `json:"originURL,omitempty"`
	Head      string `json:"head,omitempty"`
	// Held is where project.delete keeps the folder until its undo ends (internal/held), which
	// puts it back at Path first; "" for a removal, which leaves the folder where it is, and for
	// a delete whose record was written before the folder moved.
	Held string `json:"held,omitempty"`
}

// RegistrationOf is p as project.remove's undo records it, with repo, its Repository
// (Git.RepositoryOf).
func RegistrationOf(p Project, repo Repository) Registration {
	r := Registration{ID: p.ID, Path: p.Path, Name: p.Name, RegisteredAt: p.RegisteredAt.UnixMilli(), IncludeIgnored: slices.Clone(p.IncludeIgnored),
		Git: repo.Git, OriginURL: withoutLogin(repo.OriginURL), Head: repo.Head}
	if p.Git {
		for _, w := range p.Worktrees {
			if !w.IsMain && w.Managed {
				r.Worktrees = append(r.Worktrees, w.Path)
			}
		}
	}
	return r
}

// RegistrationPart is the part of project.remove's undo that records r.
func (r Registration) Part() undo.Part {
	data, _ := json.Marshal(r) // strings and a number: it cannot fail
	return undo.Part{ID: RegistrationPartID(r.ID), Data: data}
}

// HeldBy is where the part p of project.delete's undo holds the project's folder, "" when it
// holds none: what the start keeps of the held folders (held.Place.Sweep).
func HeldBy(p undo.Part) string {
	if !strings.HasPrefix(p.ID, RegistrationPartID("")) {
		return ""
	}
	r, err := ParseRegistration(p)
	if err != nil {
		return ""
	}
	return r.Held
}

// RegistrationPartID is the id of the part of project.remove's undo that records the project id.
func RegistrationPartID(id string) string { return "project:" + id }

// ParseRegistration is the Registration that p records. Its error does not quote the part.
func ParseRegistration(p undo.Part) (Registration, error) {
	var r Registration
	if err := json.Unmarshal(p.Data, &r); err != nil || r.ID == "" || r.Path == "" {
		return Registration{}, fmt.Errorf("project: the part %s of a removal that this version cannot read", p.ID)
	}
	return r, nil
}

// RegistrationStands is how the project of r stands now, beside the removal that forgot it:
// back (registered again at its folder, by the undo or by an add), its place taken (another
// project has its id, or its folder is registered as another project), or as the removal left
// it. A folder that is not there now leaves it as the removal left it: a folder moved aside for a
// moment, or on a disk that is not mounted, may come back while the undo lasts, and Restore
// refuses as something that may pass until then. It runs no git, and so does not see another
// repository at the folder (RegistrationChecked).
func (g *Git) RegistrationStands(r Registration) (undo.Where, string) {
	snap := g.Snapshot()
	if p, ok := snap.Project(r.ID); ok {
		if p.Path == r.Path {
			return undo.AsBefore, ""
		}
		return undo.Moved, "the project at " + p.Path + " was added since in its place"
	}
	for _, p := range snap.Projects {
		if p.Path == r.Path {
			return undo.Moved, "its folder was added again since, as another project"
		}
	}
	return undo.AsLeft, ""
}

// RegistrationChecked is RegistrationStands with the folder checked (folderStands): where
// another repository is at it, its place is taken. Where nothing is there, or git could not tell
// which repository it is, it stands as the removal left it, and Restore refuses as something that
// may pass.
func (g *Git) RegistrationChecked(ctx context.Context, r Registration) (undo.Where, string) {
	w, why := g.RegistrationStands(r)
	if w != undo.AsLeft {
		return w, why
	}
	if _, _, changed, _ := g.folderStands(ctx, r); changed != "" {
		return undo.Moved, changed
	}
	return undo.AsLeft, ""
}

// folderStands is how the folder at r.Path stands for r's project: its main folder and whether
// it has git where it is still the project's repository (SameRepository); changed, the reason,
// where git said another repository is there; and a refusal that may pass where nothing is there
// or git could not tell (it failed or timed out), which is no reason to call the project's own
// folder another one.
func (g *Git) folderStands(ctx context.Context, r Registration) (mainPath string, isGit bool, changed string, err error) {
	if fi, err := os.Stat(r.Path); err != nil || !fi.IsDir() {
		// Never a project at a folder that is not there, and never one located elsewhere by an
		// undo: the undo keeps the part for another try while it lasts.
		return "", false, "", refuse.Passing("%w: project %s: its folder is not at %s now", ErrFailedPrecondition, r.Name, r.Path)
	}
	dir, err := resolveDir(r.Path)
	if err != nil {
		return "", false, "", err
	}
	if !fsx.Within(g.root, dir) {
		return "", false, "", outsideRoot(r.Path)
	}
	mainPath, isGit, err = g.projectRoot(ctx, r.Path, dir)
	if err != nil {
		return "", false, "", couldNotCheck(r.Path, err)
	}
	if mainPath != r.Path {
		return "", false, r.Path + " is inside the repository at " + mainPath + " now", nil
	}
	was := Repository{Name: r.Name, Path: r.Path, Git: r.Git, OriginURL: r.OriginURL, Head: r.Head}
	if err := g.SameRepository(ctx, was, mainPath, isGit); err != nil {
		if errors.Is(err, refuse.ErrPassing) {
			return "", false, "", err
		}
		// In words of its own: SameRepository's are for one who locates a project.
		return "", false, "another repository is at " + r.Path + " now, not the project's", nil
	}
	return mainPath, isGit, "", nil
}

// Restore registers the project of r again as the project it was: under its id (which need
// not be the one an add of the folder would give it), with its name, the time it was first
// added and its include patterns. It writes the row itself rather than going through Register,
// so that how Register picks an id for a folder does not decide which project comes back.
// Where its folder was added again since as this project, the registration is that add's: only
// include patterns that the add left empty are put back. A name another project took since
// stays the other's, and the project keeps its folder's name.
func (g *Git) Restore(ctx context.Context, r Registration) (Project, error) {
	w, why := g.RegistrationStands(r)
	switch w {
	case undo.AsBefore:
		p, _ := g.Snapshot().Project(r.ID)
		if len(r.IncludeIgnored) > 0 && len(p.IncludeIgnored) == 0 {
			return g.SetIncludeIgnored(ctx, r.ID, r.IncludeIgnored)
		}
		return p, nil
	case undo.AsLeft:
	default:
		return Project{}, fmt.Errorf("%w: %w: project %s: %s", ErrFailedPrecondition, undo.ErrMoved, r.Name, why)
	}
	_, isGit, changed, err := g.folderStands(ctx, r)
	switch {
	case err != nil:
		return Project{}, err
	case changed != "":
		return Project{}, fmt.Errorf("%w: %w: project %s: %s", ErrFailedPrecondition, undo.ErrMoved, r.Name, changed)
	}
	if err := g.insertRestored(ctx, r, isGit); err != nil {
		return Project{}, err
	}
	if err := g.refresh(ctx, r.ID); err != nil {
		return Project{}, err
	}
	p, ok := g.Snapshot().Project(r.ID)
	if !ok {
		return Project{}, fmt.Errorf("%w: project %s was unregistered concurrently", ErrNotFound, r.ID)
	}
	if len(r.IncludeIgnored) > 0 {
		if q, err := g.SetIncludeIgnored(ctx, r.ID, r.IncludeIgnored); err == nil {
			p = q
		} else {
			g.log.Warn("restored project: its include patterns", "id", r.ID, "err", err)
		}
	}
	g.log.Info("project restored", "id", r.ID, "path", r.Path)
	return p, nil
}

// insertRestored writes the projects row of r and its state, refusing where another project
// took its id or its folder meanwhile. Its name is checked as Rename checks one, under the same
// lock; one that no longer passes falls back to the folder's.
func (g *Git) insertRestored(ctx context.Context, r Registration, isGit bool) error {
	g.renameMu.Lock()
	defer g.renameMu.Unlock()
	name := filepath.Base(r.Path)
	if r.Name != "" && r.Name != name {
		if n, err := CheckName(g.Snapshot(), r.ID, r.Name); err == nil {
			name = n
		} else {
			g.log.Info("restored project keeps its folder's name", "id", r.ID, "err", err)
		}
	}
	m := &projectMeta{ID: r.ID, Path: r.Path, Name: name, RegisteredAt: time.UnixMilli(r.RegisteredAt), Git: isGit}
	st := &projectState{wts: map[string]*wtSlot{}}
	st.meta.Store(m)
	g.mu.Lock()
	taken := g.projects[r.ID] != nil
	for _, o := range g.projects {
		taken = taken || o.meta.Load().Path == r.Path
	}
	if !taken {
		g.projects[r.ID] = st
	}
	g.mu.Unlock()
	if taken {
		return fmt.Errorf("%w: %w: project %s: its place was taken meanwhile", ErrFailedPrecondition, undo.ErrMoved, r.Name)
	}
	if _, err := g.db.ExecContext(ctx,
		`INSERT INTO projects (id, path, name, registered_at) VALUES (?, ?, ?, ?)`,
		m.ID, m.Path, m.Name, m.RegisteredAt.UnixMilli()); err != nil {
		g.mu.Lock()
		if g.projects[r.ID] == st {
			delete(g.projects, r.ID)
		}
		g.mu.Unlock()
		return fmt.Errorf("project: restore %s: %w", r.Path, err)
	}
	// As Register: the first reconcile publishes ProjectUpdated.
	return nil
}

// RemovedWorktree is what FinishRemoved did with one worktree that a removal held back.
type RemovedWorktree struct {
	Path    string
	Removed bool
	// Reason is why it stays, "" for one removed.
	Reason string
}

// FinishRemoved does what the removal of r's project held back, once its undo ended unused:
// each worktree that the app made for it is removed, never forced and never its branch, only
// where that is clearly right at this moment. It stays when the folder was added again, as
// this project or another (that project's own cleanup decides then), when it is gone already,
// when hold says something keeps it (a thread that works in it, a terminal), and when git says
// it has work of its own: uncommitted files, a detached HEAD, an operation in progress. All stay
// where the project's folder is not its repository now, or it cannot tell (folderStands).
// removing, when not nil, hears of each one right before it goes, as a cleanup's Removing
// does. Safe to run twice.
func (g *Git) FinishRemoved(ctx context.Context, r Registration, hold func(path string) string, removing func(context.Context, Worktree)) []RemovedWorktree {
	if len(r.Worktrees) == 0 {
		return nil
	}
	var out []RemovedWorktree
	if _, _, changed, err := g.folderStands(ctx, r); changed != "" || err != nil {
		reason := changed
		if err != nil {
			reason = err.Error()
		}
		for _, path := range r.Worktrees {
			out = append(out, RemovedWorktree{Path: path, Reason: reason})
		}
		return out
	}
	for _, path := range r.Worktrees {
		removed, reason := g.finishWorktree(ctx, r, path, hold, removing)
		out = append(out, RemovedWorktree{Path: path, Removed: removed, Reason: reason})
	}
	return out
}

func (g *Git) finishWorktree(ctx context.Context, r Registration, path string, hold func(string) string, removing func(context.Context, Worktree)) (bool, string) {
	for _, p := range g.Snapshot().Projects {
		if p.ID == r.ID || p.Path == r.Path {
			return false, "its project was added again"
		}
	}
	if _, err := os.Lstat(path); errors.Is(err, os.ErrNotExist) {
		return false, "already gone"
	}
	if hold != nil {
		if why := hold(path); why != "" {
			return false, why
		}
	}
	out, err := g.runner.Run(ctx, path, statusArgs...)
	if err != nil {
		return false, "git status failed: " + err.Error()
	}
	st, err := parseStatusV2(out)
	switch {
	case err != nil:
		return false, "git status failed: " + err.Error()
	case readOperation(worktreeAdminDir(path)).Op != "":
		return false, "an operation is in progress"
	case st.Detached || st.Branch == "":
		return false, "detached HEAD"
	case st.Staged+st.Modified+st.Untracked+st.Conflicted > 0:
		return false, UncommittedReason
	}
	if removing != nil {
		removing(ctx, Worktree{ProjectID: r.ID, Path: path, Branch: st.Branch, Managed: true})
	}
	// Never forced: git itself refuses one that changed since it was read.
	if _, err := g.runner.Run(ctx, r.Path, "worktree", "remove", filepath.Clean(path)); err != nil {
		return false, "git refused: " + err.Error()
	}
	g.forgetMade(ctx, g.now(), path)
	g.log.Info("held worktree of a removed project removed (its branch stays)", "project", r.ID, "path", path)
	return true, ""
}

// FinishUnregistered is FinishRemoved for one worktree of project id, which is not registered,
// for a cleanup that held it past the project's removal, such as an archive's undo: no cleanup
// of a project reaches it then (Cleanup and RemoveWorktree find no project). It goes by the same
// rules, only where the app made it for that project, and in the repository it belongs to, read
// from the worktree itself. Safe to run twice.
func (g *Git) FinishUnregistered(ctx context.Context, id, path string, hold func(path string) string, removing func(context.Context, Worktree)) RemovedWorktree {
	path = filepath.Clean(path)
	out := RemovedWorktree{Path: path}
	g.mu.Lock()
	w, made := g.made[path]
	g.mu.Unlock()
	if !made || w.projectID != id {
		out.Reason = "not made by Code Foundry for this project"
		return out
	}
	if _, err := os.Lstat(path); errors.Is(err, os.ErrNotExist) {
		out.Reason = "already gone"
		return out
	}
	common, err := g.runner.Run(ctx, path, "rev-parse", "--path-format=absolute", "--git-common-dir")
	if err != nil {
		out.Reason = "git could not read its repository: " + err.Error()
		return out
	}
	main, err := mainWorktreeFromCommonDir(string(common))
	if err != nil {
		out.Reason = err.Error()
		return out
	}
	if real, err := filepath.EvalSymlinks(main); err == nil {
		main = real
	}
	out.Removed, out.Reason = g.finishWorktree(ctx, Registration{ID: id, Path: main}, path, hold, removing)
	return out
}
