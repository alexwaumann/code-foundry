package dictation_test

import (
	"bytes"
	"log/slog"
	"reflect"
	"strings"
	"testing"

	"github.com/alexwaumann/code-foundry/internal/bus"
	"github.com/alexwaumann/code-foundry/internal/store/dictation"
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
			if got := h.store.Learn(tt.written, tt.edited); !reflect.DeepEqual(got, tt.learned) {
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
			if got := h.store.Learn("Ask koval chick.", "Ask Kowalczyk."); got != nil || len(h.store.Vocabulary()) > 0 {
				t.Errorf("learned %+v", got)
			}
		})
	}
}

// What the user takes off by hand does not come back by itself.
func TestLearnNotAgain(t *testing.T) {
	const written, edited = "Ask koval chick about it.", "Ask Kowalczyk about it."
	for _, tt := range []struct {
		name string
		do   func(*dictation.Store) error
		want terms
	}{
		{"removed", func(s *dictation.Store) error { return s.RemoveTerm("kowalczyk") }, nil},
		{"renamed", func(s *dictation.Store) error { return s.EditTerm("Kowalczyk", term{Spell: "Kowalska"}, false) }, terms{{Spell: "Kowalska"}}},
		{"without its form", func(s *dictation.Store) error { return s.EditTerm("Kowalczyk", term{}, false) }, terms{{Spell: "Kowalczyk"}}},
	} {
		t.Run(tt.name, func(t *testing.T) {
			h := learnHarness(t, nil, nil)
			if got := h.store.Learn(written, edited); len(got) != 1 {
				t.Fatalf("learned %+v", got)
			}
			if err := tt.do(h.store); err != nil {
				t.Fatal(err)
			}
			if got := h.store.Learn(written, edited); got != nil {
				t.Errorf("learned again: %+v", got)
			}
			if got := h.store.Vocabulary(); len(got)+len(tt.want) > 0 && !reflect.DeepEqual(got, tt.want) {
				t.Errorf("the list is %+v, want %+v", got, tt.want)
			}
		})
	}
	h := learnHarness(t, nil, nil)
	h.store.Learn(written, edited)
	if err := h.store.RemoveTerm("Kowalczyk"); err != nil {
		t.Fatal(err)
	}
	if err := h.store.AddTerm(term{Spell: "Kowalczyk"}); err != nil {
		t.Fatal(err)
	}
	if got := h.store.Learn("Ask koval check about it.", edited); len(got) != 1 {
		t.Errorf("a form of the term the user added again was not learned: %+v", got)
	}
}

// Undo puts back everything an entry was, and leaves alone what the user has changed since.
func TestUnlearn(t *testing.T) {
	const first, second, edited = "Ask koval chick about it.", "Ask koval check about it.", "Ask Kowalczyk about it."
	mistyped := term{Spell: "Kowalczik", Misheard: forms("koval chick"), Learned: true}
	own := term{Spell: "Kowalczyk", Misheard: forms("koval check")}
	tmux, wails := term{Spell: "tmux"}, term{Spell: "Wails", Misheard: forms("whales"), Learned: true}
	for _, tt := range []struct {
		name  string
		had   terms
		texts []string // what was written, before it was edited
		since func(*dictation.Store) error
		want  terms
		n     int
	}{
		{name: "a new term", had: terms{tmux}, texts: []string{first}, want: terms{tmux}, n: 1},
		{name: "a learned spelling, in its place and still learned", had: terms{tmux, mistyped, wails}, texts: []string{"Ask Kowalczik about it."}, want: terms{tmux, mistyped, wails}, n: 1},
		{name: "a form of the user's own term", had: terms{own}, texts: []string{first}, want: terms{own}, n: 1},
		{name: "two forms, the newest first", texts: []string{first, second}, want: terms{}, n: 2},
		{name: "another term was added since", texts: []string{first}, since: func(s *dictation.Store) error { return s.AddTerm(tmux) }, want: terms{tmux}, n: 1},
		{name: "a form was added since", texts: []string{first}, since: func(s *dictation.Store) error {
			return s.AddTerm(term{Spell: "Kowalczyk", Misheard: forms("cobalt chick")})
		}, want: terms{{Spell: "Kowalczyk", Misheard: forms("koval chick", "cobalt chick")}}},
		{name: "made the user's own since", had: terms{mistyped}, texts: []string{"Ask Kowalczik about it."}, since: func(s *dictation.Store) error {
			return s.EditTerm("Kowalczyk", term{}, true)
		}, want: terms{{Spell: "Kowalczyk", Misheard: forms("koval chick")}}},
		{name: "renamed since", had: terms{mistyped}, texts: []string{"Ask Kowalczik about it."}, since: func(s *dictation.Store) error {
			return s.EditTerm("Kowalczyk", term{Spell: "Kowalska"}, true)
		}, want: terms{{Spell: "Kowalska", Misheard: forms("koval chick")}}},
		{name: "removed since", had: terms{mistyped, tmux}, texts: []string{"Ask Kowalczik about it."}, since: func(s *dictation.Store) error { return s.RemoveTerm("Kowalczyk") }, want: terms{tmux}},
		{name: "its old spelling is another entry since", had: terms{mistyped}, texts: []string{"Ask Kowalczik about it."}, since: func(s *dictation.Store) error {
			return s.AddTerm(term{Spell: "Kowalczik"})
		}, want: terms{{Spell: "Kowalczyk", Misheard: forms("koval chick"), Learned: true}, {Spell: "Kowalczik"}}},
	} {
		t.Run(tt.name, func(t *testing.T) {
			var log bytes.Buffer
			h := learnHarness(t, tt.had, &log)
			var learned []dictation.Learned
			for _, written := range tt.texts {
				learned = append(learned, h.store.Learn(written, edited)...)
			}
			if len(learned) != len(tt.texts) {
				t.Fatalf("learned %+v", learned)
			}
			if tt.since != nil {
				if err := tt.since(h.store); err != nil {
					t.Fatal(err)
				}
			}
			if n, err := h.store.Unlearn(learned); n != tt.n || err != nil {
				t.Errorf("took back %d (%v), want %d", n, err, tt.n)
			}
			if got := h.store.Vocabulary(); len(got)+len(tt.want) > 0 && !reflect.DeepEqual(terms(got), tt.want) {
				t.Errorf("the list is %+v, want %+v", got, tt.want)
			}
			// Neither the same edit nor a second Undo changes it again.
			if tt.n > 0 {
				if again := h.store.Learn(tt.texts[0], edited); again != nil {
					t.Errorf("learned again: %+v", again)
				}
			}
			if n, err := h.store.Unlearn(learned); n != 0 || err != nil {
				t.Errorf("a second time took back %d (%v)", n, err)
			}
			if said := strings.ToLower(log.String()); strings.Contains(said, "kowal") || strings.Contains(said, "koval") {
				t.Errorf("the log has a term: %s", said)
			}
		})
	}
}
