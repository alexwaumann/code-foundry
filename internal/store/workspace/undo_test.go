package workspace

import (
	"context"
	"errors"
	"strings"
	"testing"

	"github.com/alexwaumann/code-foundry/internal/store/project"
	"github.com/alexwaumann/code-foundry/internal/store/undo"
)

// An edit's undo is written in the transaction that saves it: the parts in the order an undo
// puts them back, and nothing for a refused edit.
func TestEditRecordsItsUndo(t *testing.T) {
	ctx := context.Background()
	e := newStoreEnv(t)
	if _, err := e.m.Create(ctx, CreateOptions{Name: "Shop", Members: []string{"web", "api"}, DefaultPrimary: "web"}); err != nil {
		t.Fatal(err)
	}
	undos := undo.New(undo.Options{DB: e.db})
	edit := func(ed Edit) (*undo.Undo, error) {
		r := undos.Recorder(undo.Plan{Command: "workspace.edit", Principal: undo.User, Class: undo.Exact, Label: "edit"})
		_, err := e.m.Edit(undo.WithRecorder(ctx, r), "shop", ed)
		u, _ := r.Made(ctx)
		return u, err
	}

	u, err := edit(Edit{Name: "Store", Remove: []string{"web"}, Add: []string{"docs"}})
	if err != nil || u == nil {
		t.Fatalf("edit: %+v %v", u, err)
	}
	var got []string
	for _, p := range u.Parts {
		c, err := ParseChange(p)
		if err != nil {
			t.Fatal(err)
		}
		got = append(got, p.ID+":"+c.Before+">"+c.After)
	}
	// web comes back before the default moves back to it; docs goes after.
	if want := "r-web:in>out primary:r-web>r-api r-docs:out>in name:Shop>Store"; strings.Join(got, " ") != want {
		t.Errorf("parts %s\nwant  %s", strings.Join(got, " "), want)
	}

	if u, err := edit(Edit{Add: []string{"nope"}, Name: "Again"}); err == nil || u != nil {
		t.Errorf("a refused edit: %+v %v", u, err)
	}
	if list, _ := undos.List(ctx, undo.User); len(list) != 1 {
		t.Errorf("%d undos, want the one edit that saved", len(list))
	}
}

// Stands is the moved-on rule: each part is put back only where the workspace still stands as
// the edit left it.
func TestEditUndoStands(t *testing.T) {
	ctx := context.Background()
	e := newStoreEnv(t)
	w, err := e.m.Create(ctx, CreateOptions{Name: "Shop", Members: []string{"web", "api"}, DefaultPrimary: "web"})
	if err != nil {
		t.Fatal(err)
	}
	after, err := e.m.Edit(ctx, "shop", Edit{Remove: []string{"web"}, Add: []string{"docs"}, Name: "Store"})
	if err != nil {
		t.Fatal(err)
	}
	parts := map[string]Change{}
	for _, p := range Changes(w, after) {
		c, _ := ParseChange(p)
		parts[p.ID] = c
	}
	where := func(id string) undo.Where {
		t.Helper()
		got, _ := e.m.Stands(parts[id])
		return got
	}
	for id := range parts {
		if got := where(id); got != undo.AsLeft {
			t.Errorf("%s right after the edit: %v, want AsLeft", id, got)
		}
	}

	// The user made docs the default by hand since: that part is left as it is, the others go on.
	if _, err := e.m.Edit(ctx, "store", Edit{DefaultPrimary: "docs"}); err != nil {
		t.Fatal(err)
	}
	if got, why := e.m.Stands(parts["primary"]); got != undo.Moved || why != "new threads start in docs since" {
		t.Errorf("primary moved on: %v %q", got, why)
	}
	// web was added back by hand: nothing is left to do for it.
	if _, err := e.m.Edit(ctx, "store", Edit{Add: []string{"web"}}); err != nil {
		t.Fatal(err)
	}
	if got := where("r-web"); got != undo.AsBefore {
		t.Errorf("web back by hand: %v, want AsBefore", got)
	}
	// Taken out again, and then removed from the app: gone.
	if _, err := e.m.Edit(ctx, "store", Edit{Remove: []string{"web"}}); err != nil {
		t.Fatal(err)
	}
	if err := e.pf.Unregister(ctx, "r-web"); err != nil {
		t.Fatal(err)
	}
	if got := where("r-web"); got != undo.Gone {
		t.Errorf("web removed from the app: %v, want Gone", got)
	}
	e.pf.Put(project.Project{ID: "r-web", Name: "web", Path: "/src/web", Git: true})

	// A way back is refused under the lock when the workspace moved on since it was looked at.
	c := parts["primary"]
	_, err = e.m.Edit(ctx, "store", Edit{DefaultPrimary: c.Before, Undoing: &c})
	if !errors.Is(err, undo.ErrMoved) || !strings.Contains(err.Error(), "docs") {
		t.Errorf("a way back over a newer default: %v, want ErrMoved naming docs", err)
	}
	if ws, _ := e.m.Snapshot().Workspace(w.ID); ws.DefaultPrimary != "r-docs" {
		t.Errorf("the newer default was overwritten: %s", ws.DefaultPrimary)
	}
	// And goes through while it still stands as left.
	n := parts["name"]
	if _, err := e.m.Edit(ctx, "store", Edit{Name: n.Before, Undoing: &n}); err != nil {
		t.Errorf("the name back: %v", err)
	}
	if got := where("name"); got != undo.AsBefore {
		t.Errorf("the name after its way back: %v, want AsBefore", got)
	}

	// The workspace removed: every part is gone.
	if err := e.m.Remove(ctx, w.ID); err != nil {
		t.Fatal(err)
	}
	if got := where("r-docs"); got != undo.Gone {
		t.Errorf("after the workspace went: %v, want Gone", got)
	}
}
