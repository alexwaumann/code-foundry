package workspace

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/alexwaumann/code-foundry/internal/db/dbtest"
	"github.com/alexwaumann/code-foundry/internal/store/undo"
)

// goneRules are workspace.remove's rules for the undo store's start, over m: how a removed
// workspace stands (GoneStands), and nothing held back to finish.
type goneRules struct{ m *Manager }

func (r goneRules) Stands(_ context.Context, _ undo.Undo, p undo.Part) (undo.Where, string) {
	g, err := ParseGone(p)
	if err != nil {
		return undo.Moved, err.Error()
	}
	return r.m.GoneStands(g)
}

func (goneRules) Finish(context.Context, undo.Undo, undo.Part) {}

// removeUndos is an undo store whose start knows removed workspaces, and the recorder of one
// remove's call.
func removeUndos(t *testing.T, m *Manager) (*undo.Manager, context.Context, *undo.Recorder) {
	t.Helper()
	u := undo.New(undo.Options{DB: dbtest.Open(t)})
	u.SetRules(goneRules{m})
	rec := u.Recorder(undo.Plan{Command: "workspace.remove", Principal: undo.User, Class: undo.Exact, Label: "Removed workspace “Shop”"})
	return u, undo.WithRecorder(context.Background(), rec), rec
}

// gone is the one part of rec's undo.
func gone(t *testing.T, rec *undo.Recorder) Gone {
	t.Helper()
	u, warning := rec.Made(context.Background())
	if u == nil || warning != "" || len(u.Parts) != 1 {
		t.Fatalf("undo %+v, warning %q: want one part", u, warning)
	}
	g, err := ParseGone(u.Parts[0])
	if err != nil {
		t.Fatal(err)
	}
	return g
}

// A workspace without a root: Remove puts its folder aside in the app's place and records it as
// it was; Restore brings it back, the folder with what it holds, until then it stands as left.
// Nothing goes to the Trash on the way.
func TestRemoveHoldsAndRestores(t *testing.T) {
	e := newStoreEnv(t)
	ctx := context.Background()
	w, err := e.m.Create(ctx, CreateOptions{Name: "Shop", Members: []string{"web", "api"}, DefaultPrimary: "api"})
	if err != nil {
		t.Fatal(err)
	}
	write(t, filepath.Join(w.ManagedDir, "CLAUDE.md"), "Ship on Fridays.\n")
	_, rctx, rec := removeUndos(t, e.m)
	if err := e.m.Remove(rctx, w.ID); err != nil {
		t.Fatal(err)
	}
	g := gone(t, rec)
	if g.ID != w.ID || g.Name != "Shop" || !slices.Equal(g.Members, w.Members) || g.DefaultPrimary != "r-api" ||
		filepath.Dir(filepath.Dir(g.Held)) != e.held || filepath.Base(g.Held) != w.ID {
		t.Fatalf("recorded %+v", g)
	}
	if _, err := os.Stat(w.ManagedDir); !errors.Is(err, os.ErrNotExist) {
		t.Errorf("its folder stayed: %v", err)
	}
	if where, why := e.m.GoneStands(g); where != undo.AsLeft {
		t.Fatalf("right after the remove it stands %v (%s)", where, why)
	}
	if entries, _ := os.ReadDir(e.trash); len(entries) != 0 {
		t.Errorf("the Trash has %d entries", len(entries))
	}

	back, err := e.m.Restore(ctx, g)
	if err != nil {
		t.Fatal(err)
	}
	if back.ID != w.ID || back.Name != "Shop" || !slices.Equal(back.Members, w.Members) || back.DefaultPrimary != "r-api" || !back.CreatedAt.Equal(w.CreatedAt) {
		t.Fatalf("restored %+v, want %+v", back, w)
	}
	if b, err := os.ReadFile(filepath.Join(w.ManagedDir, "CLAUDE.md")); err != nil || string(b) != "Ship on Fridays.\n" {
		t.Errorf("its instructions after the way back: %q, %v", b, err)
	}
	if where, _ := e.m.GoneStands(g); where != undo.AsBefore {
		t.Errorf("once back it stands %v", where)
	}
	if left, _ := os.ReadDir(e.held); len(left) != 0 {
		t.Errorf("the app's place keeps %d entries", len(left))
	}
	if again, err := e.m.Restore(ctx, g); err != nil || again.ID != w.ID {
		t.Errorf("a second way back: %+v, %v", again, err)
	}
	e.open()
	if got, ok := e.m.Snapshot().Workspace(w.ID); !ok || got.Name != "Shop" || !slices.Equal(got.Members, w.Members) {
		t.Errorf("after a reopen %+v, %v", got, ok)
	}
}

// What is in the way of coming back leaves it removed: a workspace of its name made since, its
// folder gone from where the app kept it, something in its folder's place.
func TestRestoreRefusesWhatChangedSince(t *testing.T) {
	e := newStoreEnv(t)
	ctx := context.Background()
	w, err := e.m.Create(ctx, CreateOptions{Name: "Shop", Members: []string{"web"}})
	if err != nil {
		t.Fatal(err)
	}
	_, rctx, rec := removeUndos(t, e.m)
	if err := e.m.Remove(rctx, w.ID); err != nil {
		t.Fatal(err)
	}
	g := gone(t, rec)

	other, err := e.m.Create(ctx, CreateOptions{Name: "shop", Members: []string{"api"}})
	if err != nil {
		t.Fatal(err)
	}
	if where, why := e.m.GoneStands(g); where != undo.Moved || !strings.Contains(why, "was made since") {
		t.Errorf("with another of its name it stands %v (%s)", where, why)
	}
	if _, err := e.m.Restore(ctx, g); !errors.Is(err, undo.ErrMoved) {
		t.Errorf("restore over another of its name: %v", err)
	}
	if _, err := os.Stat(g.Held); err != nil {
		t.Errorf("a refused way back moved its folder: %v", err)
	}
	if err := e.m.Remove(ctx, other.ID); err != nil {
		t.Fatal(err)
	}

	if err := os.Mkdir(w.ManagedDir, 0o700); err != nil {
		t.Fatal(err)
	}
	if where, why := e.m.GoneStands(g); where != undo.Moved || !strings.Contains(why, "in its folder's place") {
		t.Errorf("with a folder in its place it stands %v (%s)", where, why)
	}
	if err := os.Remove(w.ManagedDir); err != nil {
		t.Fatal(err)
	}

	if err := os.RemoveAll(g.Held); err != nil {
		t.Fatal(err)
	}
	if where, why := e.m.GoneStands(g); where != undo.Moved || !strings.Contains(why, "no longer where the app kept it") {
		t.Errorf("with its folder gone it stands %v (%s)", where, why)
	}
	if _, err := e.m.Restore(ctx, g); !errors.Is(err, undo.ErrMoved) {
		t.Errorf("restore with its folder gone: %v", err)
	}
	if _, ok := e.m.Snapshot().Workspace(w.ID); ok {
		t.Error("a refused way back listed the workspace")
	}
}

// Where its folder cannot be put aside, nothing changes, and there is nothing to take back.
func TestRemoveWhereItsFolderCannotBePutAside(t *testing.T) {
	e := newStoreEnv(t)
	ctx := context.Background()
	w, err := e.m.Create(ctx, CreateOptions{Name: "Shop", Members: []string{"web"}})
	if err != nil {
		t.Fatal(err)
	}
	write(t, e.held, "a file where the app's place would be")
	_, rctx, rec := removeUndos(t, e.m)
	if err := e.m.Remove(rctx, w.ID); !errors.Is(err, ErrFailedPrecondition) || !strings.Contains(err.Error(), "nothing changed") {
		t.Fatalf("remove = %v", err)
	}
	if u, _ := rec.Made(ctx); u != nil {
		t.Errorf("a refused remove left the undo %+v", u)
	}
	if _, err := os.Stat(w.ManagedDir); err != nil {
		t.Errorf("its folder: %v", err)
	}
	e.open()
	if _, ok := e.m.Snapshot().Workspace(w.ID); !ok {
		t.Error("the workspace went though its folder stayed")
	}
}

// A synthetic workspace whose folder was not there: nothing is put aside, and the way back makes
// the folder anew.
func TestRemoveWithoutItsFolder(t *testing.T) {
	e := newStoreEnv(t)
	ctx := context.Background()
	w, err := e.m.Create(ctx, CreateOptions{Name: "Shop", Members: []string{"web"}})
	if err != nil {
		t.Fatal(err)
	}
	if err := os.RemoveAll(w.ManagedDir); err != nil {
		t.Fatal(err)
	}
	_, rctx, rec := removeUndos(t, e.m)
	if err := e.m.Remove(rctx, w.ID); err != nil {
		t.Fatal(err)
	}
	g := gone(t, rec)
	if !g.NoFolder || g.Held != "" {
		t.Fatalf("recorded %+v", g)
	}
	if entries, _ := os.ReadDir(e.held); len(entries) != 0 {
		t.Errorf("the app's place has %d entries", len(entries))
	}
	if where, why := e.m.GoneStands(g); where != undo.AsLeft {
		t.Fatalf("it stands %v (%s)", where, why)
	}
	if _, err := e.m.Restore(ctx, g); err != nil {
		t.Fatal(err)
	}
	if fi, err := os.Stat(w.ManagedDir); err != nil || !fi.IsDir() {
		t.Errorf("its folder after the way back: %v", err)
	}
}

// A rooted workspace's folder held the links alone: they go with it and come back with it, and
// the root is not touched. A member unregistered since stays out, the default moving as then.
func TestRestoreRootedWithoutAnUnregisteredMember(t *testing.T) {
	e := newStoreEnv(t)
	ctx := context.Background()
	root := filepath.Join(e.home, "mono")
	write(t, filepath.Join(root, "CLAUDE.md"), "Root rules.\n")
	w, err := e.m.Create(ctx, CreateOptions{Name: "Mono", RootPath: root, Members: []string{"web", "api"}, DefaultPrimary: "api"})
	if err != nil {
		t.Fatal(err)
	}
	link := filepath.Join(w.ManagedDir, "CLAUDE.md")
	if linkTarget(link) == "" {
		t.Fatalf("no link at %s", link)
	}
	_, rctx, rec := removeUndos(t, e.m)
	if err := e.m.Remove(rctx, w.ID); err != nil {
		t.Fatal(err)
	}
	g := gone(t, rec)
	if g.Held != "" || g.RootPath != w.RootPath {
		t.Fatalf("recorded %+v", g)
	}
	if _, err := os.Lstat(link); !errors.Is(err, os.ErrNotExist) {
		t.Errorf("its link stayed: %v", err)
	}
	if err := e.pf.Unregister(ctx, "r-api"); err != nil {
		t.Fatal(err)
	}
	back, err := e.m.Restore(ctx, g)
	if err != nil {
		t.Fatal(err)
	}
	if !slices.Equal(back.Members, []string{"r-web"}) || back.DefaultPrimary != PrimaryWorkspace || back.RootPath != w.RootPath {
		t.Errorf("restored %+v", back)
	}
	if linkTarget(link) != filepath.Join(w.RootPath, "CLAUDE.md") {
		t.Errorf("its link after the way back: %q", linkTarget(link))
	}
	if b, err := os.ReadFile(filepath.Join(root, "CLAUDE.md")); err != nil || string(b) != "Root rules.\n" {
		t.Errorf("the root's file: %q, %v", b, err)
	}
}

// A crash during the remove leaves its undo pending: the next start makes it live where the
// workspace went with its folder where the undo finds it, and drops it where the workspace is
// still there, or where its folder was put aside unheard (the start's sweep moves that one on to
// the Trash).
func TestRemoveUndoAfterACrash(t *testing.T) {
	e := newStoreEnv(t)
	ctx := context.Background()
	w, err := e.m.Create(ctx, CreateOptions{Name: "Shop", Members: []string{"web"}})
	if err != nil {
		t.Fatal(err)
	}
	g := goneOf(w)

	// It died before anything went.
	u, rctx, _ := removeUndos(t, e.m)
	if err := undo.RecordPending(rctx, g.Part()); err != nil {
		t.Fatal(err)
	}
	u.Settle(ctx)
	if list, _ := u.List(ctx, undo.User); len(list) != 0 {
		t.Errorf("after the start %+v, want none", list)
	}

	// Its rows went and its folder had not moved yet: the undo finds it where it was.
	u, rctx, _ = removeUndos(t, e.m)
	if err := undo.RecordPending(rctx, g.Part()); err != nil {
		t.Fatal(err)
	}
	if err := deleteWorkspace(ctx, e.db, w.ID); err != nil {
		t.Fatal(err)
	}
	e.open()
	u.SetRules(goneRules{e.m})
	u.Settle(ctx)
	list, err := u.List(ctx, undo.User)
	if err != nil || len(list) != 1 || len(list[0].Parts) != 1 {
		t.Fatalf("after the start %+v, %v: want the workspace, live", list, err)
	}
	if _, err := e.m.Restore(ctx, g); err != nil {
		t.Fatal(err)
	}

	// Its folder was put aside too, and nobody heard where.
	u, rctx, _ = removeUndos(t, e.m)
	if err := undo.RecordPending(rctx, g.Part()); err != nil {
		t.Fatal(err)
	}
	if err := deleteWorkspace(ctx, e.db, w.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := e.place().Take(w.ManagedDir); err != nil {
		t.Fatal(err)
	}
	e.open()
	u.SetRules(goneRules{e.m})
	u.Settle(ctx)
	if list, _ := u.List(ctx, undo.User); len(list) != 0 {
		t.Errorf("after the start %+v, want none: nobody heard where its folder was put", list)
	}
}

// A part of an undo that this version cannot read is refused, not guessed at.
func TestParseGoneRefusesWhatItCannotRead(t *testing.T) {
	for _, data := range []string{`{`, `{"id":"w-1"}`, `{"name":"Shop"}`} {
		if _, err := ParseGone(undo.Part{ID: "w-1", Data: []byte(data)}); err == nil {
			t.Errorf("%s parsed", data)
		}
	}
	g := Gone{ID: "w-1", Name: "Shop", Members: []string{"r-web"}, DefaultPrimary: "r-web", CreatedAt: 1, Held: "/h/x/w-1"}
	if back, err := ParseGone(g.Part()); err != nil || !slices.Equal(back.Members, g.Members) || back.Held != g.Held || HeldBy(g.Part()) != g.Held {
		t.Errorf("round trip %+v, %v", back, err)
	}
}

// The end of an unused undo moves the folder it kept on to the Trash, once; where the Trash says
// no, the folder stays where the app kept it.
func TestFinishGoneMovesTheFolderToTheTrash(t *testing.T) {
	e := newStoreEnv(t)
	ctx := context.Background()
	w, err := e.m.Create(ctx, CreateOptions{Name: "Shop", Members: []string{"web"}})
	if err != nil {
		t.Fatal(err)
	}
	write(t, filepath.Join(w.ManagedDir, "CLAUDE.md"), "Ship on Fridays.\n")
	_, rctx, rec := removeUndos(t, e.m)
	if err := e.m.Remove(rctx, w.ID); err != nil {
		t.Fatal(err)
	}
	g := gone(t, rec)
	e.refuse = errors.New("the Trash said no")
	e.m.FinishGone(g)
	if where, why := e.m.GoneStands(g); where != undo.AsLeft {
		t.Fatalf("with the Trash refusing, the folder went: %v (%s)", where, why)
	}
	e.refuse = nil
	e.m.FinishGone(g)
	if b, err := os.ReadFile(filepath.Join(e.trash, w.ID, "CLAUDE.md")); err != nil || string(b) != "Ship on Fridays.\n" {
		t.Errorf("in the Trash: %q, %v", b, err)
	}
	e.m.FinishGone(g) // twice: nothing
	if left, _ := os.ReadDir(e.held); len(left) != 0 {
		t.Errorf("the app's place keeps %d entries", len(left))
	}
	if where, _ := e.m.GoneStands(g); where != undo.Moved {
		t.Errorf("after its end it stands %v", where)
	}
}
