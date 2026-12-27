package dictate

import (
	"context"
	"testing"
)

// With every step on, a term that has a command's words in it is written as the user writes it, and
// the commands around it still work.
func TestPipelineKeepsTerms(t *testing.T) {
	v := NewVocabulary([]Term{
		{Spell: "Camel Case Studio", Misheard: []string{"misheard", "new line studio"}},
		{Spell: "Dash Dash Labs"}, {Spell: "Foo Colon Colon Bar"}, {Spell: "Question Mark"},
		{Spell: "New Line Cinema", Misheard: []string{"um cinema"}}, {Spell: "Close Quote Club"},
		{Spell: "The The"}, {Spell: "The One"}, {Spell: "Slash"}, {Spell: "Hash Sign Inc"}, {Spell: "Comma"},
		{Spell: "Src Slash Main Dot Go"}, {Spell: "camelCaseKit"}, {Spell: ".NET"}, {Spell: "Yahoo!"},
		{Spell: "GitHub"}, {Spell: "kubectl"}, {Spell: "Um Bongo"}, {Spell: "Foo"},
	})
	all := Pipeline{
		Spoken: Spoken{CleanUp: true, Formatting: true, Symbols: true}, Vocabulary: v,
		Model: func(_ context.Context, phrase string, _ []string) (string, bool) { return phrase, true },
	}
	for _, tt := range []struct{ name, said, want string }{
		{"a misheard form", "Try misheard today.", "Try Camel Case Studio today."},
		{"a case", "Try Camel Case Studio today.", "Try Camel Case Studio today."},
		{"a case, heard small", "Try camel case studio today.", "Try Camel Case Studio today."},
		{"a flag", "Ask Dash Dash Labs about it.", "Ask Dash Dash Labs about it."},
		{"a flag, heard small", "Ask dash dash labs about it.", "Ask Dash Dash Labs about it."},
		{"a scope", "Open Foo Colon Colon Bar now.", "Open Foo Colon Colon Bar now."},
		{"a mark", "Play Question Mark tonight.", "Play Question Mark tonight."},
		{"a mark at the end", "It is by Question Mark.", "It is by Question Mark."},
		{"a line break", "Watch New Line Cinema tonight.", "Watch New Line Cinema tonight."},
		{"a line break, heard small", "watch new line cinema tonight", "watch New Line Cinema tonight"},
		{"a line break in a misheard form", "Try new line studio.", "Try Camel Case Studio."},
		{"a filler in a misheard form", "Watch um cinema.", "Watch New Line Cinema."},
		{"a filler", "Drink um bongo.", "Drink Um Bongo."},
		{"a quote", "Join Close Quote Club.", "Join Close Quote Club."},
		{"a stutter", "I like The The a lot.", "I like The The a lot."},
		{"a symbol", "Slash plays, and Hash Sign Inc pays Comma.", "Slash plays, and Hash Sign Inc pays Comma."},
		{"a path", "Src Slash Main Dot Go is a band.", "Src Slash Main Dot Go is a band."},
		{"a case in one word", "Use camelCaseKit now.", "Use camelCaseKit now."},
		{"the possessive", "Dash Dash Labs' site, Camel Case Studio's too.", "Dash Dash Labs' site, Camel Case Studio's too."},

		{"every command around them", "um, tell Dash Dash Labs comma pass dash dash dry dash run new line is it Camel Case Studio question mark",
			"tell Dash Dash Labs, pass --dry-run\nis it Camel Case Studio?"},
		{"commands between two", "Dash Dash Labs new line Dash Dash Labs", "Dash Dash Labs\nDash Dash Labs"},
		{"the command beside the term", "Is it Question Mark question mark", "Is it Question Mark?"},
		{"the command, not the term", "Is it done question mark", "Is it done?"},
		{"the command at a start", "Question mark.", "?"},
		{"a filler and a stutter beside them", "um the the Dash Dash Labs uh site", "the Dash Dash Labs site"},
		{"no determiner", "Did you see The One question mark", "Did you see The One?"},
		{"quoted", "He said quote Close Quote Club unquote twice.", "He said \"Close Quote Club\" twice."},
		{"its own first mark", "Try it new line .NET comma .NET", "Try it\n.NET, .NET"},
		{"its own last mark", "Do you use Yahoo! question mark", "Do you use Yahoo!?"},

		{"in a cased name", "snake case GitHub token", "github_token"},
		{"all of one in a cased name", "snake case user Dash Dash Labs", "user_dash_dash_labs"},
		{"in a flag", "dash dash kubectl dash path", "--kubectl-path"},
		{"in a path", "src slash GitHub slash main dot rs", "src/GitHub/main.rs"},
		{"in a scope", "Foo colon colon new", "Foo::new"},
		{"in a scope, a sentence's capital", "Kubectl colon colon run", "kubectl::run"},
		{"a scope of several words", "Dash Dash Labs colon colon new", "Dash Dash Labs::new"},
		{"no flag of several words", "pass dash dash Dash Dash Labs", "pass dash dash Dash Dash Labs"},
		{"beside a symbol", "GitHub slash Slash", "GitHub/Slash"},
	} {
		t.Run(tt.name, func(t *testing.T) {
			if got := all.Apply(context.Background(), tt.said, ""); got != tt.want {
				t.Errorf("%q became %q, want %q", tt.said, got, tt.want)
			}
		})
	}
}

// A term found is a stretch of the text, in order and apart, whatever the text is.
func TestClaims(t *testing.T) {
	v := NewVocabulary([]Term{{Spell: "Zoë Dash"}, {Spell: "Dash Dash"}, {Spell: "C++"}, {Spell: "Ten", Misheard: []string{"tan"}}})
	text := []rune("é Zoë Dash Dash, c++ C++ in ten tan's \xff Ten's")
	var got []string
	last := 0
	for _, c := range v.claims(text) {
		if c.start < last || c.end <= c.start {
			t.Fatalf("%+v after %d", c, last)
		}
		last = c.end
		got = append(got, string(text[c.start:c.end])+"|"+c.written)
	}
	want := []string{"Zoë Dash Dash|Zoë Dash Dash", "C++|C++", "tan's|tan's", "Ten's|Ten's"}
	if len(got) != len(want) {
		t.Fatalf("got %q, want %q", got, want)
	}
	for i := range want {
		if got[i] != want[i] {
			t.Errorf("got %q, want %q", got, want)
			break
		}
	}
	if (*Vocabulary)(nil).claims(text) != nil {
		t.Error("no list has claims")
	}
}
