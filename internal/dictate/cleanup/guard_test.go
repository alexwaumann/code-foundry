package cleanup

import (
	"slices"
	"strings"
	"testing"
)

// TestGuard reads each text's deletions from the marks before its words: -f, -r and -c a
// filler, a restart and a correction the model named, -p a correction with its cue. Want is
// what stays.
func TestGuard(t *testing.T) {
	terms := []string{"kubectl", "ServiceMesh", "should", "Grace Hopper"}
	for name, tc := range map[string]struct {
		text, want string
		terms      []string
	}{
		"a negation is no filler":             {"estimates -fwithout -fit, with it", "estimates without it, with it", nil},
		"nor a restart":                       {"estimates -rWithout, -rit, with it", "estimates Without, it, with it", nil},
		"nor an unpaired correction":          {"estimates -cwithout -cit, with it", "estimates without it, with it", nil},
		"a run is kept whole":                 {"-rremove -rnot -rthis please", "remove not this please", nil},
		"like that quotes":                    {"she was -flike we should wait", "she was like we should wait", nil},
		"like that does not":                  {"it was -flike super flaky", "it was super flaky", nil},
		"a correction replaces a number":      {"-p15, -psorry, 50", "50", nil},
		"a filler run does not":               {"-f15, -fsorry, 50", "15, sorry, 50", nil},
		"with a number in words":              {"-p15, -pno -pwait, fifty", "fifty", nil},
		"not without another number":          {"Unexpected -p404s -poh -pno check the logs", "Unexpected 404s oh no check the logs", nil},
		"I mean after a subordinator":         {"When -fI -fmean best flight, -fI -fmean if we can", "When I mean best flight, if we can", nil},
		"only the I mean":                     {"what -fI -fmean -fuh is this", "what I mean is this", nil},
		"I mean after a comma":                {"when, -fI -fmean, we left", "when, we left", nil},
		"I mean after another word":           {"and that -fI -fmean was crazy", "and that was crazy", nil},
		"a false start":                       {"so -rI -rthink, I think we should go", "so I think we should go", nil},
		"another":                             {"then we went -rto -rthe, to the store", "then we went to the store", nil},
		"a repeated negation across a filler": {"-rcan't -rwe -fuh can't we ship", "can't we ship", nil},
		"a number in between":                 {"-rcan't -rwe -r15 can't we ship", "can't we 15 can't we ship", nil},
		"the sentence before a correction":    {"Item one of -psix. -pUh, -psorry. Next item", "Item one of six. Next item", nil},
		"a question's end":                    {"Wait for -rwhat? What are you doing?", "Wait for what? What are you doing?", nil},
		"said again across a question mark":   {"Let's -rcheck -rthis? check this today", "Let's check this today", nil},
		"a filler that ends the sentence":     {"Ship it, -fuh.", "Ship it,", nil},
		"a verdict is no cue":                 {"weekly -pdigest -pno, product -pnews. -pNo, archive all", "weekly digest no, product news. No, archive all", nil},
		"no wait is one":                      {"Send it -pTuesday, -pno -pwait, Wednesday.", "Send it Wednesday.", nil},
		"final actually":                      {"replace -pServiceMesh -pactually. So let's plan", "replace ServiceMesh actually. So let's plan", terms},
		"a term without a replacement":        {"run -pkubectl -pwait, why did it fail", "run kubectl wait, why did it fail", terms},
		"a name for a name":                   {"ask -pGrace, -psorry, Linus today", "ask Linus today", terms},
		"actually inside a clause":            {"meet -pTuesday, -pactually, Wednesday", "meet Wednesday", nil},
		"la la land":                          {"living in -rla la land", "living in la la land", nil},
		"uh oh":                               {"-fUh oh, that broke it", "Uh oh, that broke it", nil},
		"an uh before an oh":                  {"-fUh, oh, that broke it", "oh, that broke it", nil},
		"a filler before a repeated term":     {"-fLike, -rshould should we ship", "should we ship", terms},
		"a filler before a kept term":         {"-fLike, -rServiceMesh works", "ServiceMesh works", terms},
		"stacked stutters":                    {"but -rI, -rI -rdon't, I don't entirely know", "but I don't entirely know", nil},
		"sounds with a hyphen":                {"-fUh-huh, -fmm-hmm, -fuh-uh, ship now", "ship now", nil},
		"a word with one":                     {"send -ffollow-up notes", "send follow-up notes", nil},
		"nothing is left":                     {"-fUm -fuh.", "Um uh.", nil},
		"do like":                             {"I do -flike the layout", "I do like the layout", nil},
		"do like with a gerund":               {"I kind of do -flike being able to test", "I kind of do like being able to test", nil},
		"does like":                           {"she does -flike that option", "she does like that option", nil},
		"didn't like":                         {"we didn't -flike our draft", "we didn't like our draft", nil},
		"actually like it":                    {"the clip you actually -flike it starts fast", "the clip you actually like it starts fast", nil},
		"really like working":                 {"I really -flike working on this", "I really like working on this", nil},
		"don't like know":                     {"I don't -flike know yet", "I don't know yet", nil},
		"let's do like":                       {"let's do -flike a quick pass", "let's do a quick pass", nil},
		"it's actually like":                  {"it's actually -flike the same", "it's actually the same", nil},
		"was really like":                     {"it was really -flike a mess", "it was really a mess", nil},
		"that, that sounds":                   {"Archive all -rthat, that sounds good", "Archive all that, that sounds good", nil},
		"it, it really":                       {"Drop -rit, it really works well", "Drop it, it really works well", nil},
		"it, it at the start":                 {"-rIt, it really works well", "it really works well", nil},
		"because it, it":                      {"because -rit, it works well", "because it works well", nil},
		"a term that repeats itself":          {"play -rDuran Duran again", "play Duran Duran again", []string{"Duran Duran"}},
		"a term said twice":                   {"run -rkubectl kubectl now", "run kubectl now", []string{"kubectl"}},
		"a term like a filler":                {"ask -fEr about it", "ask Er about it", []string{"Er"}},
		"in that, that":                       {"In -rthat, that case we wait", "In that case we wait", nil},
		"that, that we":                       {"I think -rthat, that we should wait", "I think that we should wait", nil},
	} {
		t.Run(name, func(t *testing.T) {
			words := strings.Fields(tc.text)
			actions, paired := make([]action, len(words)), make([]bool, len(words))
			for i, w := range words {
				if len(w) < 2 || w[0] != '-' {
					continue
				}
				actions[i] = map[byte]action{'f': deleteFiller, 'r': deleteRestart, 'c': deleteCorrection, 'p': deleteCorrection}[w[1]]
				paired[i] = w[1] == 'p'
				words[i] = w[2:]
			}
			named := slices.Clone(actions)
			kept := enforce(words, actions, paired, NewTerms(tc.terms))
			var left []string
			for i, w := range words {
				if actions[i] == keep {
					left = append(left, w)
				}
				if named[i] != actions[i] {
					kept--
				}
			}
			if got := strings.Join(left, " "); got != tc.want {
				t.Errorf("left %q, want %q", got, tc.want)
			}
			if kept != 0 {
				t.Errorf("the count of kept words is off by %d", kept)
			}
		})
	}
}

func TestTerms(t *testing.T) {
	terms := NewTerms([]string{"Grace Hopper", "C", "$HOME", "Zoë", "100%"})
	for word, want := range map[string]bool{
		"grace": true, "(Hopper),": true, "c": false, "$home": true, "Zoe\u0308": true, "100%.": true, "home": false,
	} {
		if got := terms.has(word); got != want {
			t.Errorf("has(%q) = %v", word, got)
		}
	}
	if (Terms{}).has("grace") {
		t.Error("the zero value protects a word")
	}
}

func TestSurfaceLocked(t *testing.T) {
	for word, want := range map[string]bool{
		"--no-verify": true, "useState": true, "x@y.test": true, "https://x.test": true, "main.rs": true, "a_b": true,
		"3.14": true, "中": true, "v2": true, "1800,": false, "plain.": false, "etc.": false, "iPhone": true,
	} {
		if got := surfaceLocked(word); got != want {
			t.Errorf("surfaceLocked(%q) = %v", word, got)
		}
	}
}
