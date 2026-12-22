package dictation_test

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/alexwaumann/code-foundry/internal/bus"
	"github.com/alexwaumann/code-foundry/internal/dictate"
	"github.com/alexwaumann/code-foundry/internal/store/dictation"
	"github.com/alexwaumann/code-foundry/internal/store/dictation/dictationtest"
)

type (
	term  = dictate.Term
	terms = []dictate.Term
)

func forms(m ...string) []string { return m }

func TestVocabularyChanges(t *testing.T) {
	add := func(x term) func(*dictation.Store) error {
		return func(s *dictation.Store) error { return s.AddTerm(x) }
	}
	edit := func(spell string, x term) func(*dictation.Store) error {
		return func(s *dictation.Store) error { return s.EditTerm(spell, x, false) }
	}
	remove := func(spell string) func(*dictation.Store) error {
		return func(s *dictation.Store) error { return s.RemoveTerm(spell) }
	}
	had := terms{
		{Spell: "kubectl", Misheard: forms("cube control")},
		{Spell: "Wails", Misheard: forms("whales"), Learned: true},
	}
	long := strings.Repeat("x", dictation.MaxTermLen)
	many := func(n int) (out []string) {
		for i := range n {
			out = append(out, fmt.Sprintf("form %d", i))
		}
		return out
	}
	for _, tt := range []struct {
		name string
		do   func(*dictation.Store) error
		want terms // nil: as it was
		err  error
	}{
		{"add", add(term{Spell: "tmux"}), append(slices.Clone(had), term{Spell: "tmux"}), nil},
		{"add tidies", add(term{Spell: "  Kim\tNguyen ", Misheard: forms("kim  win", "Kim Win", "", "Kim Nguyen", "kim-win")}),
			append(slices.Clone(had), term{Spell: "Kim Nguyen", Misheard: forms("kim win")}), nil},
		{"a form may be the term in other capitals", add(term{Spell: "Rust", Misheard: forms("rust")}),
			append(slices.Clone(had), term{Spell: "Rust", Misheard: forms("rust")}), nil},
		{"add to a term", add(term{Spell: "KubeCtl", Misheard: forms("cube cuddle", "Cube Control")}),
			terms{{Spell: "KubeCtl", Misheard: forms("cube control", "cube cuddle")}, had[1]}, nil},
		{"learn a form of the user's own term", add(term{Spell: "Kubectl", Misheard: forms("cube cuddle"), Learned: true}),
			terms{{Spell: "kubectl", Misheard: forms("cube control", "cube cuddle")}, had[1]}, nil},
		{"learn a form of a learned one", add(term{Spell: "Wails", Misheard: forms("wales"), Learned: true}),
			terms{had[0], {Spell: "Wails", Misheard: forms("whales", "wales"), Learned: true}}, nil},
		{"adding a learned one makes it the user's", add(term{Spell: "Wails"}),
			terms{had[0], {Spell: "Wails", Misheard: forms("whales")}}, nil},
		{"a form of another", add(term{Spell: "Cuddle", Misheard: forms("cube-control")}), nil, dictation.ErrTermTaken},
		{"a form that is another", add(term{Spell: "tmux", Misheard: forms("wails")}), nil, dictation.ErrTermTaken},
		{"a term that is another's form", add(term{Spell: "Whales"}), nil, dictation.ErrTermTaken},
		{"no letter", add(term{Spell: "++"}), nil, dictation.ErrTermInvalid},
		{"nothing", add(term{Spell: " "}), nil, dictation.ErrTermInvalid},
		{"as long as can be", add(term{Spell: long}), append(slices.Clone(had), term{Spell: long}), nil},
		{"too long", add(term{Spell: long + "x"}), nil, dictation.ErrTermInvalid},
		{"a control character", add(term{Spell: "a\x00b"}), nil, dictation.ErrTermInvalid},
		{"text that is none", add(term{Spell: "a\xffb"}), nil, dictation.ErrTermInvalid},
		{"a form of one letter", add(term{Spell: "tmux", Misheard: forms("t")}), nil, dictation.ErrTermInvalid},
		{"too many forms", add(term{Spell: "tmux", Misheard: many(dictation.MaxMisheard + 1)}), nil, dictation.ErrVocabularyFull},
		{"edit", edit("Kubectl", term{Spell: "kubectl", Misheard: forms("cube cuttle")}),
			terms{{Spell: "kubectl", Misheard: forms("cube cuttle")}, had[1]}, nil},
		{"rename", edit("wails", term{Spell: "Wails v3"}), terms{had[0], {Spell: "Wails v3"}}, nil},
		{"rename only", func(s *dictation.Store) error { return s.EditTerm("kubectl", term{Spell: "KubeCtl"}, true) },
			terms{{Spell: "KubeCtl", Misheard: forms("cube control")}, had[1]}, nil},
		{"edit only the forms", edit("kubectl", term{}), terms{{Spell: "kubectl"}, had[1]}, nil},
		{"edit to nothing written", edit("wails", term{Spell: "++"}), nil, dictation.ErrTermInvalid},
		{"rename to another", edit("wails", term{Spell: "Kubectl"}), nil, dictation.ErrTermTaken},
		{"edit to another's form", edit("wails", term{Spell: "Wails", Misheard: forms("cube control")}), nil, dictation.ErrTermTaken},
		{"edit none", edit("tmux", term{Spell: "tmux"}), nil, dictation.ErrTermUnknown},
		{"remove", remove(" WAILS "), had[:1], nil},
		{"remove none", remove("tmux"), nil, dictation.ErrTermUnknown},
	} {
		t.Run(tt.name, func(t *testing.T) {
			file := filepath.Join(t.TempDir(), "dictation", "vocabulary.json")
			var log bytes.Buffer
			open := func() *harness {
				return newHarness(t, setup{opts: func(o *dictation.Options) {
					o.Vocabulary, o.Log = file, slog.New(slog.NewTextHandler(&log, &slog.HandlerOptions{Level: slog.LevelDebug}))
				}})
			}
			h := open()
			for _, x := range had {
				if err := h.store.AddTerm(x); err != nil {
					t.Fatal(err)
				}
			}
			changes := bus.Subscribe[dictation.VocabularyChanged](h.bus, 16)
			err := tt.do(h.store)
			if !errors.Is(err, tt.err) {
				t.Fatalf("error %v, want %v", err, tt.err)
			}
			want := tt.want
			if want == nil {
				want = had
			}
			if got := h.store.Vocabulary(); !reflect.DeepEqual(got, want) {
				t.Errorf("the list is %+v, want %+v", got, want)
			}
			if n := len(changes.C()); (n == 1) != (tt.err == nil) {
				t.Errorf("%d events", n)
			}
			h.store.Close()
			if got := open().store.Vocabulary(); !reflect.DeepEqual(got, want) {
				t.Errorf("read again: %+v, want %+v", got, want)
			}
			if fi, err := os.Stat(file); err != nil || fi.Mode().Perm() != 0o600 {
				t.Errorf("the file: %v, %v", fi.Mode(), err)
			}
			said := strings.ToLower(log.String() + fmt.Sprint(err))
			for _, word := range []string{"kubectl", "cube", "wails", "whales", "tmux", "nguyen"} {
				if strings.Contains(said, word) {
					t.Errorf("the log or the error has %q: %s", word, said)
				}
			}
		})
	}
}

func TestVocabularyIsBounded(t *testing.T) {
	list := vocabularyOf(dictation.MaxTerms)
	file := writeVocabulary(t, list)
	h := newHarness(t, setup{opts: func(o *dictation.Options) { o.Vocabulary = file }})
	if err := h.store.AddTerm(term{Spell: "one more"}); !errors.Is(err, dictation.ErrVocabularyFull) {
		t.Errorf("error %v", err)
	}
	if err := h.store.AddTerm(term{Spell: list[0].Spell, Misheard: forms("another form")}); err != nil {
		t.Errorf("a form of a term it has: %v", err)
	}
}

func vocabularyOf(n int) terms {
	out := make(terms, n)
	for i := range out {
		out[i].Spell = fmt.Sprintf("term %d", i)
	}
	return out
}

func writeVocabulary(t *testing.T, list terms) string {
	t.Helper()
	b, err := json.Marshal(map[string]any{"terms": list})
	if err != nil {
		t.Fatal(err)
	}
	file := filepath.Join(t.TempDir(), "vocabulary.json")
	if err := os.WriteFile(file, b, 0o600); err != nil {
		t.Fatal(err)
	}
	return file
}

// What the file has and could not be added is left out, and a file that is none is left alone.
func TestVocabularyFile(t *testing.T) {
	file := writeVocabulary(t, terms{{Spell: "tmux"}, {Spell: ""}, {Spell: "TMUX"}, {Spell: "x", Misheard: forms("tmux")}, {Spell: "Wails"}})
	h := newHarness(t, setup{opts: func(o *dictation.Options) { o.Vocabulary = file }})
	if got, want := h.store.Vocabulary(), (terms{{Spell: "tmux"}, {Spell: "Wails"}}); !reflect.DeepEqual(got, want) {
		t.Errorf("read %+v, want %+v", got, want)
	}

	const broken = `{"terms": [{"spell": "tmux"`
	if err := os.WriteFile(file, []byte(broken), 0o600); err != nil {
		t.Fatal(err)
	}
	h = newHarness(t, setup{opts: func(o *dictation.Options) { o.Vocabulary = file }})
	if err := h.store.AddTerm(term{Spell: "Wails"}); err == nil || strings.Contains(err.Error(), "tmux") {
		t.Errorf("error %v", err)
	}
	if b, _ := os.ReadFile(file); string(b) != broken {
		t.Errorf("the file became %q", b)
	}
}

// A session is primed with the list, its phrases are written with it, and the clean-up model is told
// to keep what it wrote.
func TestSessionUsesTheVocabulary(t *testing.T) {
	h := withCleanUp(t, goodZip(t), &dictationtest.Gh{Asset: mirror, Body: goodZip(t)}, func(e *dictationtest.Engine) {
		e.SetCleanUp(func(_ context.Context, text string) (string, error) { return text, nil })
	})
	h.told()
	h.waitState(dictation.Ready)
	list := terms{{Spell: "kubectl", Misheard: forms("cube control")}, {Spell: "Wails"}}
	for _, x := range list {
		if err := h.store.AddTerm(x); err != nil {
			t.Fatal(err)
		}
	}
	id, err := h.store.Start(context.Background(), "c1", dictation.Place{})
	if err != nil {
		t.Fatal(err)
	}
	eng := h.launcher.Last()
	if got := eng.Begun().Vocabulary; !reflect.DeepEqual(got, list) {
		t.Errorf("the engine was given %+v", got)
	}
	eng.Speak("Run cube control.")
	if err := h.store.Stop(context.Background(), id, true); err != nil {
		t.Fatal(err)
	}
	if got, want := phrasesAndEnd(h.sessionEvents(id)), []string{"Run kubectl.", "ended:stopped"}; !slices.Equal(got, want) {
		t.Errorf("events %q, want %q", got, want)
	}
	if got := eng.Kept(); !slices.Equal(got, []string{"kubectl"}) {
		t.Errorf("the model was told to keep %q", got)
	}
}

func TestSessionNames(t *testing.T) {
	release := make(chan struct{})
	asked := make(chan dictation.Place, 4)
	on := true
	h := newHarness(t, setup{enabled: true, model: true, opts: func(o *dictation.Options) {
		o.Prefs = func() dictation.Prefs { return dictation.Prefs{ProjectNames: on} }
		o.Names = func(_ context.Context, at dictation.Place) []string {
			asked <- at
			<-release
			return []string{"xterm"}
		}
	}})
	h.waitState(dictation.Ready)
	at := dictation.Place{ThreadID: "t1", ProjectID: "p1"}
	id, err := h.store.Start(context.Background(), "c1", at) // while the names are looked up
	if err != nil {
		t.Fatal(err)
	}
	if got := <-asked; got != at {
		t.Errorf("names were asked for %+v", got)
	}
	eng := h.launcher.Last()
	if n := eng.Names(); len(n) > 0 {
		t.Errorf("names before there were any: %+v", n)
	}
	close(release)
	want := []dictate.NamesParams{{Session: id, Names: []string{"xterm"}}}
	for deadline := time.Now().Add(3 * time.Second); !reflect.DeepEqual(eng.Names(), want); time.Sleep(2 * time.Millisecond) {
		if time.Now().After(deadline) {
			t.Fatalf("names %+v, want %+v", eng.Names(), want)
		}
	}
	if err := h.store.Stop(context.Background(), id, false); err != nil {
		t.Fatal(err)
	}

	on = false
	h.store.ConfigChanged()
	if _, err := h.store.Start(context.Background(), "c1", at); err != nil {
		t.Fatal(err)
	}
	if len(asked) > 0 {
		t.Error("names were asked for with the setting off")
	}
}
