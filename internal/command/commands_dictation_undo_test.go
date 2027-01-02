package command_test

import (
	"context"
	"slices"
	"strings"
	"testing"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/command/commandtest"
	"github.com/alexwaumann/code-foundry/internal/db/dbtest"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/internal/store/undo"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// newDictationUndoRegistry is newDictationRegistry with an undo store, as the daemon has it.
func newDictationUndoRegistry(t *testing.T, b *commandtest.Dictation) *command.Registry {
	t.Helper()
	reg := newDictationRegistry(t, b, dictationSnapshot(v1.DictationState_DICTATION_STATE_READY, nil), &commandtest.Emitter{})
	m := undo.New(undo.Options{DB: dbtest.Open(t)})
	if err := command.RegisterUndo(reg, m, plugin.CommandErrorCode); err != nil {
		t.Fatal(err)
	}
	m.SetRules(reg.UndoRules())
	return reg
}

// dictation.learn's undo takes back each term with dictation.vocabulary.remove, which hands the part
// to the store; dictation.vocabulary.remove's puts the term back with dictation.vocabulary.add.
// Neither label has a word.
func TestDictationUndos(t *testing.T) {
	for _, tt := range []struct {
		name, command string
		args          map[string]string
		label         string
		back          []commandtest.UndoDictation
	}{
		{"learn", "dictation.learn", map[string]string{"corrections": `[{"written":"a","edited":"b"}]`}, "Learned from your corrections",
			[]commandtest.UndoDictation{{Method: "Unlearn", Part: "1"}, {Method: "Unlearn", Part: "2"}}},
		{"remove", "dictation.vocabulary.remove", map[string]string{"term": "Kowalczyk"}, "Removed a word from the vocabulary",
			[]commandtest.UndoDictation{{Method: "RestoreTerm", Part: "1"}}},
	} {
		t.Run(tt.name, func(t *testing.T) {
			b := &commandtest.Dictation{Learned: []command.LearnedDictationTerm{
				{After: pageapi.DictationTerm{Term: "Kowalczyk", Misheard: []string{"koval chick"}, Learned: true}},
				{After: pageapi.DictationTerm{Term: "Wails", Learned: true}},
			}}
			reg := newDictationUndoRegistry(t, b)
			res, err := reg.Invoke(context.Background(), inWindow, tt.command, tt.args)
			if err != nil {
				t.Fatal(err)
			}
			if res.Undo == nil || res.Undo.Label != tt.label || res.Undo.Class != pageapi.UndoExact || strings.Contains(res.Undo.Label, "Kowal") {
				t.Fatalf("undo %+v", res.Undo)
			}
			before := len(b.Requests())
			ran, err := reg.Invoke(context.Background(), inWindow, "undo.run", map[string]string{"undo": res.Undo.UndoID})
			if err != nil {
				t.Fatal(err)
			}
			if r := ran.JSON.(pageapi.UndoRan); len(r.Done) != len(tt.back) || len(r.Refused) != 0 {
				t.Errorf("ran %+v", r)
			}
			var got []commandtest.UndoDictation
			for _, c := range b.Requests()[before:] {
				if u, ok := c.(commandtest.UndoDictation); ok && !strings.HasSuffix(u.Method, "Stands") { // the way back's calls
					got = append(got, u)
				}
			}
			if !slices.Equal(got, tt.back) {
				t.Errorf("calls %+v, want %+v", got, tt.back)
			}
		})
	}
}
