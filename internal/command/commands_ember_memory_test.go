package command_test

import (
	"encoding/json"
	"errors"
	"strings"
	"testing"

	"connectrpc.com/connect"

	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/store/ember"
)

func TestEmberMemoryCommands(t *testing.T) {
	f := newEmberFixture(t)
	if got, err := f.invoke(t, "ember.memory.list", nil).EncodeJSON(); err != nil || got != `{"entries":[]}` {
		t.Fatalf("list before first use = %s, %v", got, err)
	}
	var added []ember.MemoryEntry
	for _, kind := range []string{"personal", "project", "working", "historical"} {
		res := f.invoke(t, "ember.memory.add", map[string]string{"text": "Fact", "kind": kind, "project": "Foundry", "source": "From the user"})
		entry := res.JSON.(ember.MemoryEntry)
		if entry.Kind != kind || entry.ID == "" || entry.Text != "Fact" || entry.Project != "Foundry" || entry.Source != "From the user" || entry.Date == "" {
			t.Fatalf("added %+v", entry)
		}
		added = append(added, entry)
	}
	raw, _ := json.Marshal(map[string][]ember.MemoryEntry{"entries": added})
	res := f.invoke(t, "ember.memory.list", nil)
	got, err := res.EncodeJSON()
	if err != nil || got != string(raw) || !strings.Contains(res.Message, added[0].ID+" [personal · Foundry · "+added[0].Date+" · From the user] Fact") {
		t.Fatalf("list = %s, %v: %s", got, err, res.Message)
	}
	edited := f.invoke(t, "ember.memory.edit", map[string]string{"id": added[0].ID, "text": "corrected", "kind": "historical"}).JSON.(ember.MemoryEntry)
	want := added[0]
	want.Kind, want.Text, want.Project = "historical", "corrected", ""
	if edited != want {
		t.Fatalf("edit = %+v, want %+v", edited, want)
	}
	if got := f.invoke(t, "ember.memory.forget", map[string]string{"id": edited.ID}).JSON; got != want {
		t.Fatalf("forget = %+v, want %+v", got, want)
	}
	for _, tc := range []struct {
		name    string
		args    map[string]string
		missing bool
	}{
		{"add", map[string]string{"kind": "project"}, false},
		{"add", map[string]string{"kind": "other", "text": "x"}, false},
		{"edit", map[string]string{"id": added[1].ID, "kind": "project", "text": "x", "source": "changed"}, false},
		{"edit", map[string]string{"id": edited.ID, "kind": "project", "text": "x"}, true},
		{"forget", map[string]string{"id": edited.ID}, true},
	} {
		_, err := f.reg.Invoke(t.Context(), command.Context{}, "ember.memory."+tc.name, tc.args)
		if tc.missing && connect.CodeOf(err) != connect.CodeNotFound || !tc.missing && !errors.Is(err, command.ErrInvalidArgs) {
			t.Errorf("%s %+v error = %v", tc.name, tc.args, err)
		}
	}
}

func TestEmberMemoryCaller(t *testing.T) {
	f := newEmberFixture(t)
	f.invoke(t, "ember.enable", nil)
	id := f.store.Snapshot().Status.ThreadID
	for _, tc := range []struct {
		name   string
		c      command.Context
		source string
	}{
		{"window", command.Context{ActiveView: "thread", ActiveThreadID: "s-other"}, "Added by you"},
		{"terminal", command.Context{Origin: command.OriginCLI}, "Added by you"},
		{"resident", command.Context{Origin: command.OriginCLI, ActiveThreadID: id}, "Saved by Ember"},
		{"other thread", command.Context{Origin: command.OriginCLI, ActiveThreadID: "s-worker"}, ""},
		{"page", command.Context{Origin: command.OriginPage, ActiveThreadID: id}, ""},
		{"plugin", command.Context{Origin: command.OriginPlugin, ActiveView: "thread"}, ""},
		{"unknown", command.Context{Origin: command.OriginUnknown}, ""},
	} {
		t.Run(tc.name, func(t *testing.T) {
			for _, action := range []struct {
				name string
				args map[string]string
			}{
				{"ember.memory.add", map[string]string{"kind": "working", "text": "a note"}},
				{"ember.memory.list", nil},
				{"ember.remember", map[string]string{"fact": "a note"}},
				{"ember.memory.edit", map[string]string{"id": "missing", "text": "changed", "kind": "personal"}},
				{"ember.memory.forget", map[string]string{"id": "missing"}},
			} {
				res, err := f.reg.Invoke(t.Context(), tc.c, action.name, action.args, command.Confirmed(tc.c.Unnamed()))
				if tc.source == "" {
					if connect.CodeOf(err) != connect.CodePermissionDenied {
						t.Errorf("%s: want refusal, got %v", action.name, err)
					}
					continue
				}
				if err != nil && connect.CodeOf(err) != connect.CodeNotFound {
					t.Fatalf("%s: %v", action.name, err)
				}
				if action.name == "ember.memory.add" && res.JSON.(ember.MemoryEntry).Source != tc.source {
					t.Errorf("unexpected source %+v", res.JSON)
				}
			}
		})
	}
}
