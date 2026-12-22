package dictate

import (
	"slices"
	"strings"
	"testing"
)

func TestCandidateNames(t *testing.T) {
	got := CandidateNames(NameSources{
		Titles:   []string{"Zustand store for Anna Kowalczyk", "Fix #812 at 4f0c91ab"},
		Branches: []string{"feat/xtermTheme-fixes", "fix/zustand"},
		Files: []string{
			"a/ripgrep.go", "a/ripgrep_test.go", "b/RipgrepEngine.ts",
			"tmux/one.go", "tmux/two.go", "tmux/three.go", "x/minimap.go", "x/minimap.go",
		},
	})
	if want := []string{"Zustand", "store", "Anna", "Kowalczyk", "feat", "xterm", "Theme", "fixes", "ripgrep"}; !equalFoldAll(got, want) {
		t.Errorf("got %q, want %q", got, want)
	}
	if got[0] != "Zustand" || slices.Contains(got, "Theme") {
		t.Errorf("a title keeps its case and a branch loses it: %q", got)
	}
}

func equalFoldAll(a, b []string) bool { return slices.EqualFunc(a, b, strings.EqualFold) }

func TestPickNames(t *testing.T) {
	set := func(words string) func(string) bool {
		m := wordSet(words)
		return func(w string) bool { return m[w] }
	}
	lex := lexicon{
		english: set("composer dictation side bar contract lint wail git task pin login worry daemon test vit"),
		known:   set("side bar contract git plugin vit est"),
	}
	for _, tt := range []struct {
		name  string
		words string
		want  string
	}{
		{"names", "Zustand xterm Kowalczyk", "Zustand xterm Kowalczyk"},
		{"words of English", "Composer dictation wails pinned worries", ""},
		{"words Whisper knows", "plugin plugins", ""},
		{"words of every project", "github json yaml", ""},
		{"two words in one", "sidebar contractlint daemontest prtask gitops", ""},
		{"two of Whisper's tokens are no two words", "vitest", "vitest"},
		{"too short and too long", "zod abcdefghijklmnopqrstuvwxyz", ""},
	} {
		t.Run(tt.name, func(t *testing.T) {
			if got := strings.Join(pickNames(strings.Fields(tt.words), lex), " "); got != tt.want {
				t.Errorf("picked %q, want %q", got, tt.want)
			}
		})
	}
	var many []string
	for i := range 40 {
		many = append(many, "zq"+strings.Repeat("x", i%20)+string(rune('a'+i%26))+"q")
	}
	if got := pickNames(many, lex); len(got) != maxNames || got[0] != many[0] {
		t.Errorf("picked %d, want the first %d", len(got), maxNames)
	}
}

func TestWordList(t *testing.T) {
	l := wordList("A\na\nAaron\nbox\nCab\ncabbage\nzebra")
	for word, want := range map[string]bool{
		"a": true, "aaron": true, "box": true, "cab": true, "cabbage": true, "zebra": true,
		"": false, "aa": false, "cabb": false, "zebras": false, "0": false, "zzz": false,
	} {
		if got := l.has(word); got != want {
			t.Errorf("has(%q) = %v", word, got)
		}
	}
	if wordList(nil).has("a") || readWordList("/nowhere") != nil {
		t.Error("a list that is not there has words")
	}
	// The real one is in the order the search needs.
	if real := readWordList(wordListFile); real != nil {
		for _, w := range []string{"aardvark", "composer", "daemon", "worktable", "zebra"} {
			if !real.has(w) {
				t.Errorf("the Mac's list lacks %q", w)
			}
		}
	}
}
