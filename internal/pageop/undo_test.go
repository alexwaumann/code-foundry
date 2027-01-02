package pageop_test

import (
	"context"
	"encoding/json"
	"testing"
	"testing/synctest"
	"time"

	"github.com/alexwaumann/code-foundry/internal/bus"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/pageop/pageoptest"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/internal/store/undo"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// undos are these live undos, by principal.
type undos struct{ all []undo.Undo }

func (u *undos) List(_ context.Context, by string) (out []undo.Undo, _ error) {
	for _, x := range u.all {
		if undo.May(by, x.Principal) {
			out = append(out, x)
		}
	}
	return out, nil
}

// undo.list is every live undo for the user and an HTML page, whose act after the user's click is
// the user's; a thread's own for a thread, and none for an agent of no thread; a plugin's page or
// program has the user's and its own, and no other plugin's or thread's.
func TestUndoList(t *testing.T) {
	d := pageoptest.Deps()
	at := time.Date(2027, 1, 2, 14, 0, 0, 0, time.UTC)
	d.Undos = &undos{all: []undo.Undo{
		{ID: "u-000000000004", Command: "workspace.rename", Principal: undo.PluginPrincipal("other"), Class: undo.Exact, Action: "Undo", Label: "Renamed “a” to “b”",
			CreatedAt: at.Add(3 * time.Minute), ExpiresAt: at.Add(13 * time.Minute)},
		{ID: "u-000000000003", Command: "workspace.rename", Principal: undo.PluginPrincipal("tidy"), Class: undo.Exact, Action: "Undo", Label: "Renamed “b” to “c”",
			CreatedAt: at.Add(2 * time.Minute), ExpiresAt: at.Add(12 * time.Minute)},
		{ID: "u-000000000002", Command: "workspace.edit", Principal: undo.ThreadPrincipal("s-1"), Class: undo.Exact, Action: "Undo", Label: "Added gamma to “login”",
			CreatedAt: at.Add(time.Minute), ExpiresAt: at.Add(11 * time.Minute)},
		{ID: "u-000000000001", Command: "workspace.edit", Principal: undo.User, Class: undo.Exact, Action: "Undo", Label: "Removed beta from “login”",
			CreatedAt: at, ExpiresAt: at.Add(10 * time.Minute)},
	}}
	m := manager(t, d)
	items := func(by command.Asker) []pageapi.UndoItem {
		t.Helper()
		v := m.ReadData(t.Context(), plugin.DataCall{Resource: "undo.list", Args: `{}`, By: by})
		var got pageapi.UndoListResult
		if err := json.Unmarshal(v.Data, &got); err != nil {
			t.Fatal(err, v.Err)
		}
		return got.Items
	}
	thread := pageapi.UndoItem{UndoID: "u-000000000002", Class: pageapi.UndoExact, Action: "Undo", Label: "Added gamma to “login”", ExpiresAt: at.Add(11 * time.Minute),
		Command: "workspace.edit", CreatedAt: at.Add(time.Minute)}
	user := pageapi.UndoItem{UndoID: "u-000000000001", Class: pageapi.UndoExact, Action: "Undo", Label: "Removed beta from “login”", ExpiresAt: at.Add(10 * time.Minute),
		Command: "workspace.edit", CreatedAt: at}
	other := pageapi.UndoItem{UndoID: "u-000000000004", Class: pageapi.UndoExact, Action: "Undo", Label: "Renamed “a” to “b”", ExpiresAt: at.Add(13 * time.Minute),
		Command: "workspace.rename", CreatedAt: at.Add(3 * time.Minute)}
	tidy := pageapi.UndoItem{UndoID: "u-000000000003", Class: pageapi.UndoExact, Action: "Undo", Label: "Renamed “b” to “c”", ExpiresAt: at.Add(12 * time.Minute),
		Command: "workspace.rename", CreatedAt: at.Add(2 * time.Minute)}
	equal(t, "the user's", items(command.Asker{}), []pageapi.UndoItem{other, tidy, thread, user})
	equal(t, "a plugin's", items(command.Asker{Outside: true, Plugin: "tidy"}), []pageapi.UndoItem{tidy, user})
	equal(t, "another plugin's", items(command.Asker{Outside: true, Plugin: "other"}), []pageapi.UndoItem{other, user})
	equal(t, "the thread's", items(command.Asker{Agent: true, Thread: "s-1"}), []pageapi.UndoItem{thread})
	equal(t, "another thread's", items(command.Asker{Agent: true, Thread: "s-2"}), []pageapi.UndoItem{})
	equal(t, "an HTML page's", items(command.Asker{Outside: true}), []pageapi.UndoItem{other, tidy, thread, user})
	equal(t, "an agent search's", items(command.Asker{Agent: true}), []pageapi.UndoItem{})
}

func TestUndoListIsFollowed(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		d, u := pageoptest.Deps(), &undos{}
		d.Undos = u
		m := manager(t, d)
		values, err := m.WatchData(t.Context(), plugin.DataCall{Resource: "undo.list", Args: `{}`})
		if err != nil {
			t.Fatal(err)
		}
		count := func() int {
			t.Helper()
			synctest.Wait()
			var got pageapi.UndoListResult
			v := <-values
			if err := json.Unmarshal(v.Data, &got); err != nil {
				t.Fatal(err, v.Err)
			}
			return len(got.Items)
		}
		if n := count(); n != 0 {
			t.Fatalf("%d at first", n)
		}
		u.all = []undo.Undo{{ID: "u-000000000001", Command: "workspace.edit", Principal: undo.User, Class: undo.Exact, Label: "L", CreatedAt: time.Now()}}
		bus.Publish(d.Bus, undo.Changed{ID: "u-000000000001", Principal: undo.User})
		if n := count(); n != 1 {
			t.Errorf("%d once made, want 1", n)
		}
		u.all = nil
		bus.Publish(d.Bus, undo.Changed{ID: "u-000000000001", Principal: undo.User})
		if n := count(); n != 0 {
			t.Errorf("%d once used, want 0", n)
		}
	})
}
