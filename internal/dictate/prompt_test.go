package dictate

import (
	"bytes"
	"fmt"
	"log/slog"
	"slices"
	"strings"
	"testing"
)

func TestPrimerPrompt(t *testing.T) {
	many := make([]Term, 100)
	for i := range many {
		many[i].Spell = fmt.Sprintf("term%02d", i)
	}
	for _, tt := range []struct {
		name  string
		terms []Term
		names []string
		heard string
		want  string
	}{
		{"nothing", nil, nil, "", ""},
		{"only the tail", nil, nil, "Said before.", "Said before."},
		{"one term is said four times", []Term{{Spell: "kubectl"}}, nil, "", "kubectl, kubectl, kubectl, kubectl."},
		{"three, three times", []Term{{Spell: "a1"}, {Spell: "b2"}, {Spell: "c3"}}, nil, "", "a1, b2, c3, a1, b2, c3, a1, b2, c3."},
		{"names alone are said once, the best last", nil, []string{"xterm", "tmux"}, "", "tmux, xterm."},
		{"names, terms, tail", []Term{{Spell: "kubectl"}, {Spell: "Wails"}}, []string{"xterm", "wails"}, "Go on.",
			"xterm, kubectl, Wails, kubectl, Wails, kubectl, Wails, kubectl, Wails. Go on."},
		{"the tail is spelled right", []Term{{Spell: "Wails", Misheard: []string{"whales"}}}, nil, "The whales app.",
			"Wails, Wails, Wails, Wails. The Wails app."},
	} {
		t.Run(tt.name, func(t *testing.T) {
			p := newPrimer(tt.terms)
			p.setNames(tt.names)
			if tt.heard != "" {
				p.heard(tt.heard)
			}
			if got := p.prompt(); got != tt.want {
				t.Errorf("prompt %q, want %q", got, tt.want)
			}
		})
	}
	p := newPrimer(many)
	p.setNames([]string{"xterm"})
	if len(p.list) > promptWords || !strings.HasSuffix(p.list, "term98, term99.") || strings.Contains(p.list, "xterm") {
		t.Errorf("a long list keeps its newest terms and no names, got %d bytes: %q", len(p.list), p.list)
	}
	if n := strings.Count(p.list, "term99"); n != 1 {
		t.Errorf("a long list has a term %d times", n)
	}
}

func TestEchoes(t *testing.T) {
	p := newPrimer([]Term{{Spell: "kubectl"}, {Spell: "Kim Nguyen"}})
	p.heard("We need to fix the layout of the release.")
	for raw, want := range map[string]bool{
		"":                              false,
		"Kubectl.":                      true,
		"Kim Nguyen, kubectl":           true,
		"Ask Kim Nguyen.":               false,
		"The layout of the release.":    true,
		"the release":                   false,
		"The release has a new layout.": false,
		"No, no, no, no, no, no, no.":   true,
	} {
		if got := p.echoes(raw, CleanPhrase(raw)); got != want {
			t.Errorf("echoes(%q) = %v", raw, got)
		}
	}
	if newPrimer(nil).echoes("no no no no no", "no") {
		t.Error("an echo of no prompt")
	}
}

// What may be the prompt given back is transcribed again without one.
func TestPhraseThatEchoes(t *testing.T) {
	for _, tt := range []struct {
		name          string
		primed, plain string
		want          string // "" for no phrase
	}{
		{"said", "Kubectl.", "Cube cuddle.", "Kubectl."},
		{"silence", "Kubectl.", "Thank you.", ""},
		{"nothing without it", "Kubectl, kubectl.", "", ""},
		{"something else was said", "Kubectl, kubectl, kubectl.", "Okay.", "Okay."},
	} {
		t.Run(tt.name, func(t *testing.T) {
			f := &fakeBackend{texts: []string{tt.primed, tt.plain}}
			withTerm := req(2, MethodBegin, BeginParams{Session: "s", Vocabulary: []Term{{Spell: "kubectl"}}})
			lines := runSteps(t, f, steps(load, withTerm, speech, endF))
			if want := []string{"kubectl, kubectl, kubectl, kubectl.", ""}; !slices.Equal(f.prompts, want) {
				t.Errorf("prompts %q, want %q", f.prompts, want)
			}
			phrases := slices.DeleteFunc(lines, func(l string) bool { return !strings.Contains(l, `"event":"phrase"`) })
			switch {
			case tt.want == "" && len(phrases) > 0:
				t.Errorf("wrote %s", phrases)
			case tt.want != "" && (len(phrases) != 1 || !strings.Contains(phrases[0], `"text":"`+tt.want+`"`)):
				t.Errorf("wrote %s, want %q", phrases, tt.want)
			}
		})
	}
}

func TestNamesPrimeTheirSession(t *testing.T) {
	var out bytes.Buffer
	f := &fakeBackend{texts: []string{"One thing.", "Two."}}
	s := NewServer(f, &out, slog.New(slog.DiscardHandler))
	s.english = wordList("side\nthe\nwalk\n")
	names := func(session string, names ...string) step {
		return step{line: strings.Replace(req(0, MethodNames, NamesParams{Session: session, Names: names}).line, `"id":0,`, "", 1)}
	}
	for _, st := range steps(load, names("s", "xterm"), begin, names("other", "xterm"), names("s", "tmux", "sidewalk", "plugins", "zod"),
		speech, silence, names("s", "xterm"), speech, silence) {
		m, err := DecodeMessage([]byte(st.line))
		if err != nil {
			t.Fatal(err)
		}
		s.handle(m)
	}
	if want := []string{"tmux.", "xterm. One thing."}; !slices.Equal(f.prompts, want) {
		t.Errorf("prompts %q, want %q", f.prompts, want)
	}
	if strings.Contains(out.String(), `"error"`) {
		t.Errorf("errors: %s", out.String())
	}
}
