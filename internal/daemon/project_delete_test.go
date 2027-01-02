package daemon

import (
	"context"
	"errors"
	"io"
	"log/slog"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/alexwaumann/code-foundry/internal/db/dbtest"
	"github.com/alexwaumann/code-foundry/internal/held"
	refusal "github.com/alexwaumann/code-foundry/internal/refuse" // auth.go has a refuse of its own
	"github.com/alexwaumann/code-foundry/internal/store/newproject"
	"github.com/alexwaumann/code-foundry/internal/store/project"
	"github.com/alexwaumann/code-foundry/internal/store/undo"
)

// deleteFakes is the new-project store as a delete uses it: every registered project may be
// deleted, and its claim is counted.
type deleteFakes struct {
	f        *removalFakes
	claimed  int
	released int
}

func (d *deleteFakes) Deleting(_ context.Context, id string, _ newproject.DeleteOptions) (project.Project, func(), error) {
	p, ok := d.f.Snapshot().Project(id)
	if !ok {
		return project.Project{}, nil, newproject.ErrNotFound
	}
	d.claimed++
	return p, func() { d.released++ }, nil
}

// deleteEnv is a delete of project p1, whose folder is a real one in a temporary projects
// directory, with the app's place for held folders beside it and a Trash of the test's own.
type deleteEnv struct {
	f      *removalFakes
	r      *projectRemoval
	d      *deleteFakes
	folder string
	trash  string
	// trashErr is the Trash's refusal; nil: it takes the folder.
	trashErr error
}

func newDeleteEnv(t *testing.T) *deleteEnv {
	t.Helper()
	home := t.TempDir()
	e := &deleteEnv{folder: filepath.Join(home, "projects", "app"), trash: filepath.Join(home, "Trash")}
	for _, dir := range []string{e.folder, e.trash} {
		if err := os.MkdirAll(dir, 0o700); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.WriteFile(filepath.Join(e.folder, "notes.md"), []byte("mine\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	e.f, e.r = newRemovalFakes("TOKEN=hunter2 ./deploy")
	e.f.projects[0].Path = e.folder
	e.f.projects[0].Worktrees = []project.Worktree{{Path: filepath.Join(home, "worktrees", "app", "a"), Managed: true}}
	e.f.projects[0].Git = true
	e.d = &deleteFakes{f: e.f}
	e.r.deletes = e.d
	e.r.held = held.Place{Dir: filepath.Join(home, "held"), Log: slog.New(slog.NewTextHandler(io.Discard, nil)), Trash: func(path string) (string, error) {
		if e.trashErr != nil {
			return "", e.trashErr
		}
		to := filepath.Join(e.trash, filepath.Base(path))
		return to, os.Rename(path, to)
	}}
	return e
}

// deleting is ctx for a call of project.delete that records its undo.
func deleting(t *testing.T) (context.Context, *undo.Recorder) {
	t.Helper()
	m := undo.New(undo.Options{DB: dbtest.Open(t)})
	rec := m.Recorder(undo.Plan{Command: "project.delete", Principal: undo.User, Class: undo.Exact, Label: "Deleted project “app”"})
	return undo.WithRecorder(context.Background(), rec), rec
}

func (e *deleteEnv) inTrash() bool {
	_, err := os.Stat(filepath.Join(e.trash, "app", "notes.md"))
	return err == nil
}

func (e *deleteEnv) atItsPlace() bool {
	_, err := os.Stat(filepath.Join(e.folder, "notes.md"))
	return err == nil
}

// A delete keeps the folder in the app's place for held folders, not the Trash, and records a
// removal's parts with where it is held and without the worktrees, which it leaves where they
// are. Its undo brings the folder back first, then the project; unused, its end moves the folder
// on to the Trash.
func TestProjectDeleteHoldsItsFolder(t *testing.T) {
	e := newDeleteEnv(t)
	ctx, rec := deleting(t)
	if err := e.r.Delete(ctx, "p1", false); err != nil {
		t.Fatal(err)
	}
	u, warning := rec.Made(context.Background())
	if u == nil || warning != "" {
		t.Fatalf("undo %+v, warning %q", u, warning)
	}
	var ids []string
	for _, p := range u.Parts {
		ids = append(ids, p.ID)
	}
	if !slices.Equal(ids, []string{"project:p1", "action:a1", "member:w1"}) {
		t.Errorf("parts %v", ids)
	}
	g, err := project.ParseRegistration(u.Parts[0])
	if err != nil || g.Path != e.folder || len(g.Worktrees) != 0 || !e.r.held.Holds(g.Held) || project.HeldBy(u.Parts[0]) != g.Held {
		t.Fatalf("recorded %+v, %v", g, err)
	}
	if e.atItsPlace() || e.inTrash() {
		t.Errorf("the folder is at its place (%v) or in the Trash (%v), want it held", e.atItsPlace(), e.inTrash())
	}
	if !slices.Equal(e.f.log, []string{"unregister", "actions", "workspaces"}) || e.d.claimed != 1 || e.d.released != 1 {
		t.Errorf("did %v, claimed %d, released %d", e.f.log, e.d.claimed, e.d.released)
	}
	for _, p := range u.Parts {
		if got, why := e.r.Stands(context.Background(), p); got != undo.AsLeft {
			t.Errorf("%s stands %v (%s)", p.ID, got, why)
		}
	}

	// The undo: the folder, then the project, its action and its place.
	for _, p := range u.Parts {
		if err := e.r.Restore(context.Background(), p); err != nil {
			t.Fatalf("restore %s: %v", p.ID, err)
		}
	}
	if !e.atItsPlace() || e.r.held.Holds(g.Held) {
		t.Errorf("the folder is not back (at its place %v, held %v)", e.atItsPlace(), e.r.held.Holds(g.Held))
	}
	if _, err := os.Stat(filepath.Dir(g.Held)); !errors.Is(err, os.ErrNotExist) {
		t.Errorf("the folder that held it stays: %v", err)
	}
	if _, ok := e.f.Snapshot().Project("p1"); !ok || len(e.f.actions) != 1 || !e.f.workspaces[0].Member("p1") {
		t.Errorf("not all back: projects %v, actions %v, workspace %+v", e.f.projects, e.f.actions, e.f.workspaces[0])
	}
	if got, _ := e.r.Stands(context.Background(), u.Parts[0]); got != undo.AsBefore {
		t.Errorf("a restored project stands %v", got)
	}

	// Deleted again and its undo left to run out: the folder goes on to the Trash, and no worktree
	// is looked at.
	ctx, rec = deleting(t)
	if err := e.r.Delete(ctx, "p1", false); err != nil {
		t.Fatal(err)
	}
	u, _ = rec.Made(context.Background())
	e.f.finish = func(path string, _ func(string) string) (bool, string) {
		t.Errorf("the end of a delete's undo looked at the worktree %s", path)
		return false, ""
	}
	e.r.Finish(context.Background(), u.Parts[0])
	if !e.inTrash() || e.atItsPlace() {
		t.Errorf("at the end: in the Trash %v, at its place %v", e.inTrash(), e.atItsPlace())
	}
}

// Where the app cannot keep the folder, it goes to the Trash at once as a delete always did, and
// the delete has no undo, which its answer says. Where the Trash refuses it too, nothing is
// deleted.
func TestProjectDeleteThatCannotHoldItsFolder(t *testing.T) {
	cannotHold := func(t *testing.T, e *deleteEnv) {
		t.Helper()
		notADir := filepath.Join(t.TempDir(), "file")
		if err := os.WriteFile(notADir, nil, 0o600); err != nil {
			t.Fatal(err)
		}
		e.r.held.Dir = filepath.Join(notADir, "held") // the place cannot be made: as another volume or no permission
	}
	t.Run("to the Trash at once", func(t *testing.T) {
		e := newDeleteEnv(t)
		cannotHold(t, e)
		ctx, rec := deleting(t)
		if err := e.r.Delete(ctx, "p1", false); err != nil {
			t.Fatal(err)
		}
		u, warning := rec.Made(context.Background())
		if u != nil || !strings.Contains(warning, "cannot be undone") || !strings.Contains(warning, "went to the Trash") {
			t.Errorf("undo %+v, warning %q", u, warning)
		}
		if !e.inTrash() || len(e.f.projects) != 0 || len(e.f.actions) != 0 {
			t.Errorf("in the Trash %v, projects %v, actions %v", e.inTrash(), e.f.projects, e.f.actions)
		}
	})
	t.Run("the Trash refuses it too", func(t *testing.T) {
		e := newDeleteEnv(t)
		cannotHold(t, e)
		e.trashErr = errors.New("the volume has no Trash")
		ctx, rec := deleting(t)
		err := e.r.Delete(ctx, "p1", false)
		if !errors.Is(err, newproject.ErrFailed) || !strings.Contains(err.Error(), "nothing was deleted") {
			t.Fatalf("Delete = %v", err)
		}
		if u, _ := rec.Made(context.Background()); u != nil || !e.atItsPlace() || len(e.f.projects) != 1 || len(e.f.log) != 0 {
			t.Errorf("undo %+v, at its place %v, projects %v, did %v", u, e.atItsPlace(), e.f.projects, e.f.log)
		}
	})
}

// A delete that cannot unregister puts the folder back and leaves no undo; the Add Project
// dialog's cleanup (untouched) records none, and its folder goes to the Trash at once.
func TestProjectDeleteThatFails(t *testing.T) {
	e := newDeleteEnv(t)
	e.f.unregErr = errors.New("disk full")
	ctx, rec := deleting(t)
	if err := e.r.Delete(ctx, "p1", false); err == nil || !strings.Contains(err.Error(), "its folder is back") {
		t.Fatalf("Delete = %v", err)
	}
	if u, _ := rec.Made(context.Background()); u != nil || !e.atItsPlace() || len(e.f.actions) != 1 {
		t.Errorf("undo %+v, at its place %v, actions %v", u, e.atItsPlace(), e.f.actions)
	}
	entries, _ := os.ReadDir(e.r.held.Dir)
	if len(entries) != 0 {
		t.Errorf("the app's place keeps %d folders", len(entries))
	}

	e = newDeleteEnv(t)
	ctx, rec = deleting(t)
	if err := e.r.Delete(ctx, "p1", true); err != nil {
		t.Fatal(err)
	}
	if u, warning := rec.Made(context.Background()); u != nil || warning != "" || !e.inTrash() {
		t.Errorf("untouched: undo %+v, warning %q, in the Trash %v", u, warning, e.inTrash())
	}
}

// A locate that finished between the delete's read and its unregister: the project is not
// forgotten, and the folder that the delete moved, kept or in the Trash, is back at its place
// before the refusal answers. No undo names the place the project left.
func TestProjectDeleteAfterALocate(t *testing.T) {
	for _, untouched := range []bool{false, true} {
		e := newDeleteEnv(t)
		e.f.locatedAt = filepath.Join(filepath.Dir(e.folder), "elsewhere")
		ctx, rec := deleting(t)
		err := e.r.Delete(ctx, "p1", untouched)
		if !errors.Is(err, refusal.ErrChanged) || !strings.Contains(err.Error(), "its folder is back") {
			t.Fatalf("untouched %v: Delete = %v", untouched, err)
		}
		if u, _ := rec.Made(context.Background()); u != nil {
			t.Errorf("untouched %v: an undo %+v", untouched, u)
		}
		if !e.atItsPlace() || e.inTrash() {
			t.Errorf("untouched %v: at its place %v, in the Trash %v", untouched, e.atItsPlace(), e.inTrash())
		}
		if entries, _ := os.ReadDir(e.r.held.Dir); len(entries) != 0 {
			t.Errorf("untouched %v: the app's place keeps %d folders", untouched, len(entries))
		}
		if _, ok := e.f.Snapshot().Project("p1"); !ok || len(e.f.actions) != 1 || slices.Contains(e.f.log, "actions") {
			t.Errorf("untouched %v: projects %v, actions %v, did %v", untouched, e.f.projects, e.f.actions, e.f.log)
		}
		if e.d.claimed != 1 || e.d.released != 1 {
			t.Errorf("untouched %v: claimed %d, released %d", untouched, e.d.claimed, e.d.released)
		}
	}
}

// What stands in the way of the undo: something at the folder's place, the folder gone from
// where the app kept it. A refused registration puts the folder back where it was kept, for
// another try; a folder back at its place and not registered (a crash during the undo) comes
// back as a removed project's does.
func TestProjectDeleteStands(t *testing.T) {
	deleted := func(t *testing.T) (*deleteEnv, undo.Part, project.Registration) {
		t.Helper()
		e := newDeleteEnv(t)
		ctx, rec := deleting(t)
		if err := e.r.Delete(ctx, "p1", false); err != nil {
			t.Fatal(err)
		}
		u, _ := rec.Made(context.Background())
		g, _ := project.ParseRegistration(u.Parts[0])
		return e, u.Parts[0], g
	}
	t.Run("something at its place", func(t *testing.T) {
		e, part, g := deleted(t)
		if err := os.Mkdir(e.folder, 0o700); err != nil {
			t.Fatal(err)
		}
		got, why := e.r.Stands(context.Background(), part)
		err := e.r.Restore(context.Background(), part)
		if got != undo.Moved || !strings.Contains(why, "something is in its folder's place") || !errorsIsMoved(err) || !e.r.held.Holds(g.Held) {
			t.Errorf("stands %v (%s); restore %v; held %v", got, why, err, e.r.held.Holds(g.Held))
		}
	})
	t.Run("its folder gone from where it was kept", func(t *testing.T) {
		e, part, g := deleted(t)
		if err := os.RemoveAll(filepath.Dir(g.Held)); err != nil {
			t.Fatal(err)
		}
		if got, why := e.r.Stands(context.Background(), part); got != undo.Moved || !strings.Contains(why, "no longer where the app kept it") {
			t.Errorf("stands %v (%s)", got, why)
		}
	})
	t.Run("the registration refused", func(t *testing.T) {
		e, part, g := deleted(t)
		e.f.restoreErr = refusal.Passing("%w: could not check the folder at %s: timed out; try again", project.ErrFailedPrecondition, g.Path)
		if err := e.r.Restore(context.Background(), part); !errors.Is(err, refusal.ErrPassing) {
			t.Fatalf("Restore = %v, want a refusal that may pass", err)
		}
		if !e.r.held.Holds(g.Held) || e.atItsPlace() {
			t.Fatalf("the folder is not kept for another try: held %v, at its place %v", e.r.held.Holds(g.Held), e.atItsPlace())
		}
		e.f.restoreErr = nil
		if err := e.r.Restore(context.Background(), part); err != nil || !e.atItsPlace() {
			t.Errorf("another try: %v, at its place %v", err, e.atItsPlace())
		}
	})
	t.Run("a crash during the undo", func(t *testing.T) {
		e, part, g := deleted(t)
		if err := os.Rename(g.Held, e.folder); err != nil { // the folder came back; the registration did not
			t.Fatal(err)
		}
		if got, why := e.r.Stands(context.Background(), part); got != undo.AsLeft {
			t.Fatalf("stands %v (%s)", got, why)
		}
		if err := e.r.Restore(context.Background(), part); err != nil {
			t.Fatal(err)
		}
		if _, ok := e.f.Snapshot().Project("p1"); !ok || !e.atItsPlace() {
			t.Errorf("not back: projects %v, at its place %v", e.f.projects, e.atItsPlace())
		}
	})
}

func errorsIsMoved(err error) bool { return errors.Is(err, undo.ErrMoved) }
