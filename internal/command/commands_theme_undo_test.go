package command_test

import (
	"context"
	"strings"
	"testing"

	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/db/dbtest"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/internal/store/undo"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// themeUndoEnv is newCardEnv with a real undo store, as the daemon has them.
type themeUndoEnv struct {
	cardEnv
	undos *undo.Manager
}

func newThemeUndoEnv(t *testing.T) themeUndoEnv {
	t.Helper()
	e := themeUndoEnv{cardEnv: newCardEnv(t), undos: undo.New(undo.Options{DB: dbtest.Open(t)})}
	if err := command.RegisterUndo(e.reg, e.undos, plugin.CommandErrorCode); err != nil {
		t.Fatal(err)
	}
	e.undos.SetRules(e.reg.UndoRules())
	return e
}

// save is theme.save of data from the thread s-1, and the undo its card carries ("" for none).
func (e themeUndoEnv) save(t *testing.T, data string, apply bool) string {
	t.Helper()
	args := map[string]string{"data": data}
	if apply {
		args["apply"] = "true"
	}
	before := len(e.cardRequests())
	if _, err := e.invoke(t, byThread("s-1"), "theme.save", args); err != nil {
		t.Fatal(err)
	}
	reqs := e.cardRequests()[before:]
	if len(reqs) != 1 {
		t.Fatalf("%d cards, want 1", len(reqs))
	}
	return reqs[0].Theme.GetUndoId()
}

// listed is the undo id as undo.list has it for the user.
func (e themeUndoEnv) listed(t *testing.T, id string) (undo.Undo, bool) {
	t.Helper()
	list, err := e.undos.List(t.Context(), undo.User)
	if err != nil {
		t.Fatal(err)
	}
	for _, u := range list {
		if u.ID == id {
			return u, true
		}
	}
	return undo.Undo{}, false
}

func (e themeUndoEnv) slot(t *testing.T) string {
	t.Helper()
	return e.settings.Snapshot().Values["appearance.theme_dark"]
}

func (e themeUndoEnv) undo(t *testing.T, id string) pageapi.UndoRan {
	t.Helper()
	res, err := e.reg.Invoke(t.Context(), window, "undo.run", map[string]string{"undo": id}, command.Confirmed(true))
	if err != nil {
		t.Fatal(err)
	}
	return res.JSON.(pageapi.UndoRan)
}

// A thread's save that moves the slot has an undo on its card, with no expiry, that the user's
// undo.run takes back while the slot still shows the save's colours.
func TestThemeCardUndoPutsTheSlotBack(t *testing.T) {
	e := newThemeUndoEnv(t)
	id := e.save(t, string(oceanDusk(t)), true)
	if id == "" || e.slot(t) != "ocean-dusk" {
		t.Fatalf("undo %q, slot %s", id, e.slot(t))
	}
	u, ok := e.listed(t, id)
	switch {
	case !ok:
		t.Fatal("not listed")
	case !u.ExpiresAt.IsZero():
		t.Errorf("expires at %v, want never", u.ExpiresAt)
	case u.Stands == nil || u.Stands.Where != undo.AsLeft:
		t.Errorf("stands %+v, want as left", u.Stands)
	case u.Label != "Ocean Dusk applied to dark" || u.Principal != undo.ThreadPrincipal("s-1"):
		t.Errorf("undo %+v", u)
	}
	ran := e.undo(t, id)
	if len(ran.Done) != 1 || len(ran.Refused) != 0 || e.slot(t) != "github-dark" {
		t.Fatalf("ran %+v, slot %s", ran, e.slot(t))
	}
	if _, ok := e.listed(t, id); ok {
		t.Error("still listed once used")
	}
}

// A save that recolours the theme in use has an undo that puts the colours before back.
func TestThemeCardUndoPutsTheColoursBack(t *testing.T) {
	e := newThemeUndoEnv(t)
	data := string(oceanDusk(t))
	e.save(t, data, true)
	first, _ := e.themes.Snapshot().Get("ocean-dusk")
	id := e.save(t, strings.Replace(data, `"#5fb3b3"`, `"#6fc3c3"`, 1), false)
	if id == "" {
		t.Fatal("no undo")
	}
	if u, _ := e.listed(t, id); u.Label != "New colors for Ocean Dusk" {
		t.Errorf("label %q", u.Label)
	}
	if ran := e.undo(t, id); len(ran.Done) != 1 {
		t.Fatalf("ran %+v", ran)
	}
	if f, _ := e.themes.Snapshot().Get("ocean-dusk"); f.Version() != first.Version() {
		t.Errorf("version %s, want %s", f.Version(), first.Version())
	}
}

// Once the slot moved on, the list says so and why, and undo.run leaves the slot alone.
func TestThemeCardUndoAfterTheSlotMoved(t *testing.T) {
	e := newThemeUndoEnv(t)
	id := e.save(t, string(oceanDusk(t)), true)
	if _, err := e.invoke(t, command.Context{}, "theme.set", map[string]string{"theme": "nord"}); err != nil {
		t.Fatal(err)
	}
	u, ok := e.listed(t, id)
	if !ok || u.Stands == nil || u.Stands.Where != undo.Moved || u.Stands.Why != "the dark theme is Nord now" {
		t.Fatalf("listed %v %+v", ok, u.Stands)
	}
	ran := e.undo(t, id)
	if len(ran.Done) != 0 || len(ran.Refused) != 1 || ran.Refused[0].Code != pageapi.Changed || e.slot(t) != "nord" {
		t.Errorf("ran %+v, slot %s", ran, e.slot(t))
	}
	// It lasts: once the slot shows the save's colours again, it takes the slot back.
	if len(ran.Kept) != 1 {
		t.Fatalf("kept %v, want the part that moved on", ran.Kept)
	}
	if _, err := e.invoke(t, command.Context{}, "theme.set", map[string]string{"theme": "ocean-dusk"}); err != nil {
		t.Fatal(err)
	}
	if u, ok := e.listed(t, id); !ok || u.Stands.Where != undo.AsLeft {
		t.Fatalf("listed %v %+v", ok, u.Stands)
	}
	if ran := e.undo(t, id); len(ran.Done) != 1 || e.slot(t) != "github-dark" {
		t.Errorf("ran %+v, slot %s", ran, e.slot(t))
	}
}

// Only a card with something to put back has an undo: a save that leaves the slot as it was has
// none, and neither do the window's and the user's own saves, which show no card.
func TestThemeSaveRecordsOnlyForACardWithSomethingToPutBack(t *testing.T) {
	e := newThemeUndoEnv(t)
	data := string(oceanDusk(t))
	if id := e.save(t, data, false); id != "" {
		t.Errorf("saved, not applied: undo %s", id)
	}
	e.save(t, data, true)
	paired := strings.Replace(data, `"scheme": "dark",`, "\"scheme\": \"dark\",\n  \"pair\": \"ocean-dawn\",", 1)
	if id := e.save(t, paired, true); id != "" {
		t.Errorf("no colour changed: undo %s", id)
	}
	for _, by := range []command.Context{window, {}} {
		if _, err := e.invoke(t, by, "theme.save", map[string]string{"data": strings.Replace(data, `"#5fb3b3"`, `"#7fd3d3"`, 1)}); err != nil {
			t.Fatal(err)
		}
	}
	list, err := e.undos.List(context.Background(), undo.User)
	if err != nil || len(list) != 1 {
		t.Errorf("undos %+v %v, want the first card's alone", list, err)
	}
}
