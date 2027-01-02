package dictation_test

import (
	"bytes"
	"errors"
	"fmt"
	"log/slog"
	"reflect"
	"strings"
	"testing"

	"github.com/alexwaumann/code-foundry/internal/bus"
	"github.com/alexwaumann/code-foundry/internal/db/dbtest"
	"github.com/alexwaumann/code-foundry/internal/dictate"
	"github.com/alexwaumann/code-foundry/internal/store/dictation"
	"github.com/alexwaumann/code-foundry/internal/store/undo"
)

func learnHarness(t *testing.T, list terms, log *bytes.Buffer) *harness {
	t.Helper()
	file := writeVocabulary(t, list)
	return newHarness(t, setup{enabled: true, opts: func(o *dictation.Options) {
		o.Vocabulary, o.Prefs = file, func() dictation.Prefs { return dictation.Prefs{LearnCorrections: true} }
		if log != nil {
			o.Log = slog.New(slog.NewTextHandler(log, &slog.HandlerOptions{Level: slog.LevelDebug}))
		}
	}})
}

// Which edits teach something is dictate.Corrections' to say, and its tests'.
func TestLearn(t *testing.T) {
	type learned = dictation.Learned
	const written, edited = "Ask koval chick about it.", "Ask Kowalczyk about it."
	own := term{Spell: "Kowalczyk", Misheard: forms("koval check")}
	mistyped := term{Spell: "Kowalczik", Misheard: forms("koval chick"), Learned: true}
	for _, tt := range []struct {
		name            string
		had             terms
		written, edited string
		want            terms // nil: as it was
		learned         []learned
	}{
		{"a new term", terms{{Spell: "tmux"}}, written, edited,
			terms{{Spell: "tmux"}, {Spell: "Kowalczyk", Misheard: forms("koval chick"), Learned: true}}, []learned{{After: term{Spell: "Kowalczyk", Misheard: forms("koval chick"), Learned: true}}}},
		{"an ordinary edit", nil, "Ask her about it.", "Ask him about it.", nil, nil},
		{"a form of the user's own term", terms{own}, written, edited,
			terms{{Spell: "Kowalczyk", Misheard: forms("koval check", "koval chick")}}, []learned{{After: term{Spell: "Kowalczyk", Misheard: forms("koval check", "koval chick")}, Before: &own}}},
		{"what it knows", terms{{Spell: "Kowalczyk", Misheard: forms("koval-chick")}}, written, edited, nil, nil},
		{"a spelling that was learned wrong", terms{mistyped}, "Ask Kowalczik about it.", edited,
			terms{{Spell: "Kowalczyk", Misheard: forms("koval chick"), Learned: true}}, []learned{{After: term{Spell: "Kowalczyk", Misheard: forms("koval chick"), Learned: true}, Before: &mistyped}}},
		{"a sound that has the user's spelling", terms{{Spell: "Koval Chick"}}, written, edited, nil, nil},
		{"a full list", vocabularyOf(dictation.MaxTerms), written, edited, nil, nil},
	} {
		t.Run(tt.name, func(t *testing.T) {
			var log bytes.Buffer
			h := learnHarness(t, tt.had, &log)
			changes := bus.Subscribe[dictation.VocabularyChanged](h.bus, 16)
			if got := h.store.Learn(t.Context(), []dictation.Corrected{{Written: tt.written, Edited: tt.edited}}); !reflect.DeepEqual(got, tt.learned) {
				t.Errorf("learned %+v, want %+v", got, tt.learned)
			}
			want := tt.want
			if want == nil {
				want = tt.had
			}
			if got := h.store.Vocabulary(); len(got)+len(want) > 0 && !reflect.DeepEqual(got, want) {
				t.Errorf("the list is %+v, want %+v", got, want)
			}
			if n := len(changes.C()); (n == 1) != (tt.want != nil) {
				t.Errorf("%d events", n)
			}
			if said := strings.ToLower(log.String()); strings.Contains(said, "kowal") || strings.Contains(said, "koval") || strings.Contains(said, "ask") {
				t.Errorf("the log has the text: %s", said)
			}
		})
	}
}

func TestLearnIsOff(t *testing.T) {
	for _, tt := range []struct {
		name        string
		on, learnOn bool
	}{{"the setting", true, false}, {"dictation", false, true}} {
		t.Run(tt.name, func(t *testing.T) {
			h := newHarness(t, setup{enabled: tt.on, opts: func(o *dictation.Options) {
				o.Prefs = func() dictation.Prefs { return dictation.Prefs{LearnCorrections: tt.learnOn} }
			}})
			if got := h.store.Learn(t.Context(), []dictation.Corrected{{Written: "Ask koval chick.", Edited: "Ask Kowalczyk."}}); got != nil || len(h.store.Vocabulary()) > 0 {
				t.Errorf("learned %+v", got)
			}
		})
	}
}

// learnUndoable learns from texts (written, edited, ...) as a call with an undo does, and returns
// what it learned and the undo's parts.
func learnUndoable(t *testing.T, h *harness, texts ...string) ([]dictation.Learned, []undo.Part) {
	t.Helper()
	var in []dictation.Corrected
	for i := 0; i < len(texts); i += 2 {
		in = append(in, dictation.Corrected{Written: texts[i], Edited: texts[i+1]})
	}
	m := undo.New(undo.Options{DB: dbtest.Open(t)})
	r := m.Recorder(undo.Plan{Command: "dictation.learn", Principal: undo.User, Class: undo.Exact, Label: "Learned from your corrections"})
	ctx := undo.WithRecorder(t.Context(), r)
	learned := h.store.Learn(ctx, in)
	u, _ := r.Made(ctx)
	if u == nil {
		return learned, nil
	}
	return learned, u.Parts
}

// A correction seen before teaches nothing again: what the user took off by hand, or took back with
// the undo, comes back only with a new correction.
func TestLearnNotFromTheSameCorrectionAgain(t *testing.T) {
	const written, edited = "Ask koval chick about it.", "Ask Kowalczyk about it."
	for _, tt := range []struct {
		name string
		do   func(*testing.T, *dictation.Store, []undo.Part) error
		want terms
	}{
		{"removed", func(t *testing.T, s *dictation.Store, _ []undo.Part) error {
			return s.RemoveTerm(t.Context(), "kowalczyk")
		}, nil},
		{"renamed", func(_ *testing.T, s *dictation.Store, _ []undo.Part) error {
			return s.EditTerm("Kowalczyk", term{Spell: "Kowalska"}, false)
		}, terms{{Spell: "Kowalska"}}},
		{"without its form", func(_ *testing.T, s *dictation.Store, _ []undo.Part) error {
			return s.EditTerm("Kowalczyk", term{}, false)
		}, terms{{Spell: "Kowalczyk"}}},
		{"taken back", func(_ *testing.T, s *dictation.Store, parts []undo.Part) error { return s.Unlearn(parts[0]) }, nil},
	} {
		t.Run(tt.name, func(t *testing.T) {
			h := learnHarness(t, nil, nil)
			learned, parts := learnUndoable(t, h, written, edited)
			if len(learned) != 1 || len(parts) != 1 {
				t.Fatalf("learned %+v, parts %+v", learned, parts)
			}
			if err := tt.do(t, h.store, parts); err != nil {
				t.Fatal(err)
			}
			if got, _ := learnUndoable(t, h, written, edited); got != nil {
				t.Errorf("the same correction taught again: %+v", got)
			}
			if got := h.store.Vocabulary(); len(got)+len(tt.want) > 0 && !reflect.DeepEqual(got, tt.want) {
				t.Errorf("the list is %+v, want %+v", got, tt.want)
			}
			// A new correction teaches it again.
			if got, _ := learnUndoable(t, h, "Ask koval chick today.", "Ask Kowalczyk today."); len(got) != 1 {
				t.Errorf("a new correction taught %+v", got)
			}
		})
	}
}

// One call is one undo, with a part for each term, whatever number of corrections taught it. The
// parts' ids are ordinals, with no word.
func TestLearnIsOneUndo(t *testing.T) {
	h := learnHarness(t, terms{{Spell: "tmux"}}, nil)
	learned, parts := learnUndoable(t, h, "Ask koval chick.", "Ask Kowalczyk.", "Run whales now.", "Run Wails now.", "Ask koval check.", "Ask Kowalczyk.")
	if len(learned) != 2 || len(parts) != 2 || parts[0].ID != "1" || parts[1].ID != "2" {
		t.Fatalf("learned %+v, parts %+v", learned, parts)
	}
	if learned[0].Forms() != 2 || learned[1].Forms() != len(learned[1].After.Misheard) {
		t.Errorf("forms %d, %d", learned[0].Forms(), learned[1].Forms())
	}
	for _, p := range parts {
		if err := h.store.Unlearn(p); err != nil {
			t.Fatal(err)
		}
	}
	if got := h.store.Vocabulary(); !reflect.DeepEqual(got, []dictate.Term{{Spell: "tmux"}}) {
		t.Errorf("the list is %+v after the undo", got)
	}
}

// The undo puts back everything an entry was, and leaves alone what the user has changed since.
func TestUnlearn(t *testing.T) {
	const edited = "Ask Kowalczyk about it."
	mistyped := term{Spell: "Kowalczik", Misheard: forms("koval chick"), Learned: true}
	own := term{Spell: "Kowalczyk", Misheard: forms("koval check")}
	tmux, wails := term{Spell: "tmux"}, term{Spell: "Wails", Misheard: forms("whales"), Learned: true}
	for _, tt := range []struct {
		name    string
		had     terms
		written string
		since   func(*testing.T, *dictation.Store) error
		where   undo.Where
		want    terms
	}{
		{name: "a new term", had: terms{tmux}, written: "Ask koval chick about it.", where: undo.AsLeft, want: terms{tmux}},
		{name: "a learned spelling, in its place and still learned", had: terms{tmux, mistyped, wails}, written: "Ask Kowalczik about it.", where: undo.AsLeft, want: terms{tmux, mistyped, wails}},
		{name: "a form of the user's own term", had: terms{own}, written: "Ask koval chick about it.", where: undo.AsLeft, want: terms{own}},
		{name: "taken back already", had: terms{tmux}, written: "Ask koval chick about it.", since: func(t *testing.T, s *dictation.Store) error {
			return s.RemoveTerm(t.Context(), "Kowalczyk")
		}, where: undo.AsBefore, want: terms{tmux}},
		{name: "a form was added since", written: "Ask koval chick about it.", since: func(_ *testing.T, s *dictation.Store) error {
			return s.AddTerm(term{Spell: "Kowalczyk", Misheard: forms("cobalt chick")})
		}, where: undo.Moved, want: terms{{Spell: "Kowalczyk", Misheard: forms("koval chick", "cobalt chick")}}},
		{name: "made the user's own since", had: terms{mistyped}, written: "Ask Kowalczik about it.", since: func(_ *testing.T, s *dictation.Store) error {
			return s.EditTerm("Kowalczyk", term{}, true)
		}, where: undo.Moved, want: terms{{Spell: "Kowalczyk", Misheard: forms("koval chick")}}},
		{name: "renamed since", had: terms{mistyped}, written: "Ask Kowalczik about it.", since: func(_ *testing.T, s *dictation.Store) error {
			return s.EditTerm("Kowalczyk", term{Spell: "Kowalska"}, true)
		}, where: undo.Moved, want: terms{{Spell: "Kowalska", Misheard: forms("koval chick")}}},
		{name: "removed since", had: terms{mistyped, tmux}, written: "Ask Kowalczik about it.", since: func(t *testing.T, s *dictation.Store) error {
			return s.RemoveTerm(t.Context(), "Kowalczyk")
		}, where: undo.Moved, want: terms{tmux}},
	} {
		t.Run(tt.name, func(t *testing.T) {
			var log bytes.Buffer
			h := learnHarness(t, tt.had, &log)
			learned, parts := learnUndoable(t, h, tt.written, edited)
			if len(learned) != 1 || len(parts) != 1 {
				t.Fatalf("learned %+v", learned)
			}
			if tt.since != nil {
				if err := tt.since(t, h.store); err != nil {
					t.Fatal(err)
				}
			}
			w, why := h.store.LearnStands(parts[0])
			if w != tt.where {
				t.Errorf("stands %v %q, want %v", w, why, tt.where)
			}
			err := h.store.Unlearn(parts[0])
			if (err == nil) != (tt.where == undo.AsLeft) || err != nil && !errors.Is(err, undo.ErrMoved) {
				t.Errorf("unlearn: %v", err)
			}
			if got := h.store.Vocabulary(); len(got)+len(tt.want) > 0 && !reflect.DeepEqual(terms(got), tt.want) {
				t.Errorf("the list is %+v, want %+v", got, tt.want)
			}
			if said := strings.ToLower(log.String() + why + fmt.Sprint(err) + parts[0].ID); strings.Contains(said, "kowal") || strings.Contains(said, "koval") {
				t.Errorf("a log, reason or id has a term: %s", said)
			}
		})
	}
	// Its old spelling is another entry's since: what it was is not free.
	h := learnHarness(t, terms{mistyped}, nil)
	_, parts := learnUndoable(t, h, "Ask Kowalczik about it.", edited)
	if err := h.store.AddTerm(term{Spell: "Kowalczik"}); err != nil {
		t.Fatal(err)
	}
	if err := h.store.Unlearn(parts[0]); !errors.Is(err, undo.ErrMoved) {
		t.Errorf("unlearn: %v", err)
	}
}
