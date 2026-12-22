package dictate

import (
	"context"
	"slices"
	"testing"
)

func testVocabulary() *Vocabulary {
	return NewVocabulary([]Term{
		{Spell: "kubectl", Misheard: []string{"cube control", "cube cuttle", "kube cuddle"}},
		{Spell: "Wails", Misheard: []string{"whales"}},
		{Spell: "worktree", Misheard: []string{"work tree"}},
		{Spell: "GitHub"},
		{Spell: "Anika Kowalczyk", Misheard: []string{"Anika Kovalchuk", "Annika Walchick"}},
		{Spell: "O'Brien", Misheard: []string{"oh brian"}},
		{Spell: "C++", Misheard: []string{"C plus plus"}},
		{Spell: "code-foundry", Misheard: []string{"code foundry"}},
		{Spell: "US"},
		{Spell: "Zoë", Misheard: []string{"Zoe"}},
		{Spell: "cuddle club"},
		{Spell: "k9s", Misheard: []string{"canines"}},
	})
}

func TestVocabularyApply(t *testing.T) {
	v := testVocabulary()
	for _, tt := range []struct{ name, said, want string }{
		{"two words", "Run cube control get pods.", "Run kubectl get pods."},
		{"any case", "Cube Control, or CUBE CONTROL?", "kubectl, or kubectl?"},
		{"a hyphen for the space", "Run cube-control now", "Run kubectl now"},
		{"more spaces", "cube   control", "kubectl"},
		{"across a comma", "a cube, control it", "a cube, control it"},
		{"across a line", "a cube\ncontrol it", "a cube\ncontrol it"},
		{"part of a word", "cubes control and cube controller", "cubes control and cube controller"},
		{"one word", "The whales app", "The Wails app"},
		{"the possessive sounds the same", "the whale's config", "the Wails config"},
		{"possessive", "cube control's flags and cube cuttle’s", "kubectl's flags and kubectl’s"},
		{"plural", "two work trees are open", "two worktrees are open"},
		{"plural of a plural", "whaless", "whaless"},
		{"plural possessive", "the work trees' names", "the worktrees' names"},
		{"singular is another word", "a whale swims", "a whale swims"},
		{"a name of two words", "Ask Anika Kovalchuk.", "Ask Anika Kowalczyk."},
		{"a mark in the term", "write C plus plus code", "write C++ code"},
		{"its letter alone", "plan c is c", "plan c is c"},
		{"an apostrophe in the term", "ask obrien", "ask O'Brien"},
		{"own case", "github and Github's API", "GitHub and GitHub's API"},
		{"own case, small", "The Kubectl flag", "The kubectl flag"},
		{"own case, a sentence's capital", "Worktree setup. Worktree names.", "Worktree setup. Worktree names."},
		{"own case, shouted", "KUBECTL and WAILS", "kubectl and Wails"},
		{"maybe the ordinary word", "he wails and tells us", "he wails and tells us"},
		{"own words of a name", "anika kowalczyk", "Anika Kowalczyk"},
		{"accents", "zoe and zoë", "Zoë and zoë"},
		{"composed", "Zoe\u0308 is here", "Zoë is here"},
		{"the longest wins", "the cube cuddle club", "the cube cuddle club"},
		{"digits", "open canines", "open k9s"},
		{"inside a path", "src/whales/main.go and ./whales", "src/whales/main.go and ./whales"},
		{"inside a link", "https://whales.io/whales", "https://whales.io/whales"},
		{"inside an address", "me@whales.io, whales@example.com", "me@whales.io, whales@example.com"},
		{"inside an identifier", "whales_app and $whales", "whales_app and $whales"},
		{"a flag", "git --work-tree=x", "git --work-tree=x"},
		{"in a compound", "a whales-based app", "a Wails-based app"},
		{"before a mark", "whales: whales. (whales) \"whales\" ...whales", "Wails: Wails. (Wails) \"Wails\" ...Wails"},
		{"replaced once", "code foundry", "code-foundry"},
		{"a character cut in two", "whales \xe2\x80 whales\xff", "Wails \xe2\x80 Wails\xff"},
		{"nothing", "", ""},
		{"no term", "Nothing to see here.", "Nothing to see here."},
	} {
		t.Run(tt.name, func(t *testing.T) {
			got := v.Apply(tt.said)
			if got != tt.want {
				t.Errorf("%q became %q, want %q", tt.said, got, tt.want)
			}
			if again := v.Apply(got); again != got {
				t.Errorf("a second time: %q became %q", got, again)
			}
		})
	}
	if got := (*Vocabulary)(nil).Apply("cube control"); got != "cube control" {
		t.Errorf("no list: %q", got)
	}
}

func TestVocabularyIn(t *testing.T) {
	v := NewVocabulary([]Term{{Spell: "Ten"}, {Spell: "kubectl"}, {Spell: "Duran Duran"}, {Spell: "C++"}})
	for said, want := range map[string][]string{
		"often, in ten minutes":       nil,
		"Ask Ten.":                    {"Ten"},
		"Kubectl's flags":             {"kubectl"},
		"Duran Duran and C++, please": {"Duran Duran", "C++"},
		"Tension":                     nil,
	} {
		if got := v.In(said); !slices.Equal(got, want) {
			t.Errorf("In(%q) = %q, want %q", said, got, want)
		}
	}
}

func TestTermKey(t *testing.T) {
	for text, want := range map[string]string{
		"Cube  Control": "cube control", "cube-control": "cube control", "O'Brien": "obrien", "C++": "c", " ++ ": "",
	} {
		if got := TermKey(text); got != want {
			t.Errorf("TermKey(%q) = %q, want %q", text, got, want)
		}
	}
}

// The vocabulary comes after the fillers and before the code and the model, which gets the terms.
func TestPipelineVocabulary(t *testing.T) {
	v := NewVocabulary([]Term{{Spell: "kubectl", Misheard: []string{"cube control"}}, {Spell: "Erm"}})
	var asked string
	var kept []string
	p := Pipeline{
		Spoken: Spoken{CleanUp: true, Formatting: true, Symbols: true}, Vocabulary: v,
		Model: func(_ context.Context, phrase string, terms []string) (string, bool) {
			asked, kept = phrase, terms
			return phrase, true
		},
	}
	got := p.Apply(context.Background(), "Run cube, um, control. Run cube um control dash dash force for Erm, erm, now.", "")
	if want := "Run cube, control. Run kubectl --force for Erm, now."; got != want || asked != want {
		t.Errorf("wrote %q and asked %q, want %q", got, asked, want)
	}
	if !slices.Equal(kept, []string{"kubectl", "Erm"}) {
		t.Errorf("the model was told of %q", kept)
	}
	// With every switch off it still applies.
	p = Pipeline{Vocabulary: v}
	if got := p.Apply(context.Background(), "cube control", ""); got != "kubectl" {
		t.Errorf("alone: %q", got)
	}
}
